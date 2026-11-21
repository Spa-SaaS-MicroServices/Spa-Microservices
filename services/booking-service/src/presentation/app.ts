import 'reflect-metadata';
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Module,
  ValidationPipe,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { BookingService } from '../application/booking-service';
import { BookingLifecycleService } from '../application/lifecycle-service';
import { CustomerSearchService } from '../application/customer-search';
import type {
  AccessPort,
  CatalogPlanningPort,
  Clock,
  IdentityPort,
  WorkforcePlanningPort,
} from '../application/ports';
import { BookingError } from '../domain/errors';
import { JwtAccess } from '../infrastructure/access';
import { TypeormBookingStore } from '../infrastructure/database/booking-store';
import { databaseOptions } from '../infrastructure/database/config';
import {
  HttpCatalogPlanning,
  HttpIdentity,
  HttpWorkforcePlanning,
  InternalServiceClient,
} from '../infrastructure/http/dependencies';
import { createMockDependencies } from '../infrastructure/mock/dependencies';
import { OutboxDispatcher, type EventPublisher } from '../infrastructure/outbox/dispatcher';
import { PostgresOutboxStore } from '../infrastructure/outbox/postgres-store';
import { BullmqEventPublisher } from '../infrastructure/outbox/bullmq-publisher';
import { BookingController } from './controller';
import { toErrorDto } from './dtos';
import { validationError } from './requests';

type Environment = Record<string, string | undefined>;
const REQUEST_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
/** URL Docker nội bộ (docs/02 "Tra cứu nội bộ"); dev trên host đặt *_URL theo port 310x. */
const DEFAULT_URLS = {
  identity: 'http://identity-service:3101',
  catalog: 'http://catalog-service:3102',
  workforce: 'http://workforce-service:3103',
};

export interface BookingDependencyPorts {
  readonly catalog: CatalogPlanningPort;
  readonly workforce: WorkforcePlanningPort;
  readonly identity: IdentityPort;
}

export interface BookingAppOptions {
  /** Inject fake phụ thuộc trong test; mặc định HTTP thật (hoặc fake khi MOCK_DEPENDENCIES=true). */
  readonly dependencies?: BookingDependencyPorts;
  readonly access?: AccessPort;
  readonly clock?: Clock;
  readonly env?: Environment;
  /** Test-only injection; false keeps deterministic outbox inspection without Redis. */
  readonly eventPublisher?: EventPublisher | false;
}

const systemClock: Clock = { now: () => new Date() };

@Catch()
class ErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<{ requestId?: string }>();
    const res = http.getResponse<{ status(code: number): { json(body: unknown): void } }>();
    const requestId = req.requestId ?? randomUUID();
    let failure: BookingError;
    if (error instanceof BookingError) failure = error;
    else if (error instanceof HttpException && error.getStatus() === 404)
      failure = new BookingError(404, 'NOT_FOUND', 'Không tìm thấy đường dẫn');
    else if (error instanceof HttpException && error.getStatus() === 413)
      failure = new BookingError(413, 'PAYLOAD_TOO_LARGE', 'Dữ liệu yêu cầu quá lớn');
    else if (error instanceof HttpException && error.getStatus() < 500)
      failure = new BookingError(400, 'VALIDATION_ERROR', 'Dữ liệu yêu cầu không hợp lệ');
    else if (error instanceof Error && 'type' in error && error.type === 'entity.parse.failed')
      failure = new BookingError(400, 'VALIDATION_ERROR', 'JSON không hợp lệ');
    else if (error instanceof Error && 'type' in error && error.type === 'entity.too.large')
      failure = new BookingError(413, 'PAYLOAD_TOO_LARGE', 'Dữ liệu yêu cầu quá lớn');
    else {
      // Không trả SQL/stack; log tối thiểu để truy vết theo requestId (không token/PII).
      const code = error instanceof Error && 'code' in error ? String(error.code) : '-';
      console.error(
        `booking request ${requestId} failed: ${(error as Error)?.name ?? 'Error'} ${code}`,
      );
      failure = new BookingError(503, 'DEPENDENCY_UNAVAILABLE', 'Dịch vụ tạm thời không khả dụng');
    }
    res.status(failure.status).json(toErrorDto(failure, requestId));
  }
}

function dependenciesFromEnv(env: Environment): BookingDependencyPorts {
  if (env.MOCK_DEPENDENCIES === 'true') {
    // Chỉ dev/test độc lập (docs/04): fake theo contract, không phải route mock của runtime.
    const mock = createMockDependencies();
    return { catalog: mock.catalog, workforce: mock.workforce, identity: mock.identity };
  }
  const internalToken = env.INTERNAL_TOKEN ?? '';
  if (internalToken === env.JWT_SECRET) throw new Error('INTERNAL_TOKEN phải khác JWT_SECRET');
  const client = (service: string, url: string) =>
    new InternalServiceClient(service, url, { internalToken });
  return {
    identity: new HttpIdentity(
      client('identity-service', env.IDENTITY_URL ?? DEFAULT_URLS.identity),
    ),
    catalog: new HttpCatalogPlanning(
      client('catalog-service', env.CATALOG_URL ?? DEFAULT_URLS.catalog),
    ),
    workforce: new HttpWorkforcePlanning(
      client('workforce-service', env.WORKFORCE_URL ?? DEFAULT_URLS.workforce),
    ),
  };
}

/** Runtime role không superuser/bypass RLS và mọi migration đã apply; API không tự migrate. */
async function openDatabase(env: Environment): Promise<DataSource> {
  const source = new DataSource(databaseOptions('runtime', env));
  await source.initialize();
  try {
    const [role] = await source.query(
      'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
    );
    if (!role || role.rolsuper || role.rolbypassrls)
      throw new Error('Runtime database role có quyền không hợp lệ');
    const applied: { name: string }[] = await source.query('SELECT name FROM typeorm_migrations');
    const pending = source.migrations.some(
      (migration) => !applied.some((row) => row.name === migration.constructor.name),
    );
    if (pending) throw new Error('Booking có migration chưa áp dụng');
    return source;
  } catch (error) {
    await source.destroy();
    throw error;
  }
}

export async function createBookingApp(options: BookingAppOptions = {}) {
  const env = options.env ?? process.env;
  const dependencies = options.dependencies ?? dependenciesFromEnv(env);
  const access =
    options.access ?? new JwtAccess({ secret: env.JWT_SECRET ?? '' }, dependencies.identity);
  const source = await openDatabase(env);
  let dispatcher: OutboxDispatcher | null = null;
  const resources = {
    async onApplicationShutdown() {
      try {
        await dispatcher?.stop();
      } finally {
        if (source.isInitialized) await source.destroy();
      }
    },
  };
  try {
    const deps = {
      store: new TypeormBookingStore(source),
      ...dependencies,
      access,
      clock: options.clock ?? systemClock,
    };
    const booking = new BookingService(deps);
    const lifecycle = new BookingLifecycleService(deps);
    const customers = new CustomerSearchService(deps);
    dispatcher =
      options.eventPublisher === false
        ? null
        : new OutboxDispatcher(
            new PostgresOutboxStore(source),
            options.eventPublisher ??
              new BullmqEventPublisher({
                host: env.REDIS_HOST ?? 'localhost',
                port: Number(env.REDIS_PORT ?? 6379),
              }),
          );
    @Module({
      controllers: [BookingController],
      providers: [
        { provide: BookingService, useValue: booking },
        { provide: BookingLifecycleService, useValue: lifecycle },
        { provide: CustomerSearchService, useValue: customers },
        { provide: 'BOOKING_RESOURCES', useValue: resources },
      ],
    })
    class AppModule {}
    const app = await NestFactory.create(AppModule, { logger: false });
    app.use(
      (
        req: { headers: Record<string, string | undefined>; requestId: string },
        res: { setHeader(name: string, value: string): void },
        next: () => void,
      ) => {
        const supplied = req.headers['x-request-id'];
        req.requestId = supplied && REQUEST_ID.test(supplied) ? supplied : randomUUID();
        res.setHeader('x-request-id', req.requestId);
        next();
      },
    );
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        exceptionFactory: validationError,
      }),
    );
    app.useGlobalFilters(new ErrorFilter());
    app.enableShutdownHooks();
    dispatcher?.start();
    return app;
  } catch (error) {
    await resources.onApplicationShutdown();
    throw error;
  }
}
