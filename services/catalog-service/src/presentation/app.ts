import 'reflect-metadata';
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Module,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { DataSource } from 'typeorm';
import { CatalogService } from '../application/catalog-service';
import { PlanningService } from '../application/planning-service';
import type { AccessPort, Clock, IdentityPort } from '../application/ports';
import { CatalogError } from '../domain/catalog';
import { JwtAccess } from '../infrastructure/access';
import { TypeormCatalogStore } from '../infrastructure/database/catalog-store';
import { databaseOptions } from '../infrastructure/database/config';
import { HttpIdentity, IdentityClient } from '../infrastructure/http/identity';
import { CatalogController } from './controller';
import { PlanningController } from './planning-controller';

type Environment = Record<string, string | undefined>;
const REQUEST_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const DEFAULT_IDENTITY_URL = 'http://identity-service:3101';

export interface CatalogAppOptions {
  /** Test injection; default HTTP identity adapter (IDENTITY_URL + INTERNAL_TOKEN). */
  identity?: IdentityPort;
  access?: AccessPort;
  clock?: Clock;
  env?: Environment;
}

export function toErrorDto(error: CatalogError, requestId: string) {
  return {
    code: error.code,
    message: error.message,
    requestId,
    ...(error.details?.length ? { details: error.details } : {}),
  };
}

@Catch()
class ErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<{ requestId?: string }>();
    const res = http.getResponse<{ status(code: number): { json(body: unknown): void } }>();
    const requestId = req.requestId ?? randomUUID();
    let failure: CatalogError;
    const type = error instanceof Error && 'type' in error ? error.type : null;
    if (error instanceof CatalogError) failure = error;
    else if (error instanceof HttpException && error.getStatus() === 404)
      failure = new CatalogError(404, 'NOT_FOUND', 'Không tìm thấy đường dẫn');
    else if (
      type === 'entity.too.large' ||
      (error instanceof HttpException && error.getStatus() === 413)
    )
      failure = new CatalogError(413, 'PAYLOAD_TOO_LARGE', 'Dữ liệu yêu cầu quá lớn');
    else if (
      type === 'entity.parse.failed' ||
      (error instanceof HttpException && error.getStatus() < 500)
    )
      failure = new CatalogError(400, 'VALIDATION_ERROR', 'Dữ liệu yêu cầu không hợp lệ');
    else {
      // Không trả SQL/stack; log tối thiểu theo requestId (không token/PII).
      const code = error instanceof Error && 'code' in error ? String(error.code) : '-';
      console.error(
        `catalog request ${requestId} failed: ${(error as Error)?.name ?? 'Error'} ${code}`,
      );
      failure = new CatalogError(503, 'DEPENDENCY_UNAVAILABLE', 'Dịch vụ tạm thời không khả dụng');
    }
    res.status(failure.status).json(toErrorDto(failure, requestId));
  }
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
    if (pending) throw new Error('Catalog có migration chưa áp dụng');
    return source;
  } catch (error) {
    await source.destroy();
    throw error;
  }
}

export function identityFromEnv(env: Environment): IdentityPort {
  const token = env.INTERNAL_TOKEN ?? '';
  if (token === env.JWT_SECRET) throw new Error('INTERNAL_TOKEN phải khác JWT_SECRET');
  return new HttpIdentity(new IdentityClient(env.IDENTITY_URL ?? DEFAULT_IDENTITY_URL, token));
}

/** Constant-time X-Internal-Token check (hash both sides so lengths never leak). */
export function internalTokenVerifier(expected: string) {
  if (expected.length < 32) throw new Error('INTERNAL_TOKEN phải dài ít nhất 32 ký tự');
  const want = createHash('sha256').update(expected).digest();
  return (token: string | undefined) =>
    typeof token === 'string' && timingSafeEqual(createHash('sha256').update(token).digest(), want);
}

export async function createCatalogApp(options: CatalogAppOptions = {}) {
  const env = options.env ?? process.env;
  const identity = options.identity ?? identityFromEnv(env);
  const access = options.access ?? new JwtAccess({ secret: env.JWT_SECRET ?? '' }, identity);
  const clock = options.clock ?? { now: () => new Date() };
  const source = await openDatabase(env);
  const resources = {
    async onApplicationShutdown() {
      if (source.isInitialized) await source.destroy();
    },
  };
  try {
    const store = new TypeormCatalogStore(source);
    const catalog = new CatalogService({ store, access, clock });
    const planning = new PlanningService({
      store,
      access,
      identity,
      clock,
      verifyInternalToken: internalTokenVerifier(env.INTERNAL_TOKEN ?? ''),
    });
    @Module({
      controllers: [CatalogController, PlanningController],
      providers: [
        { provide: CatalogService, useValue: catalog },
        { provide: PlanningService, useValue: planning },
        { provide: 'CATALOG_RESOURCES', useValue: resources },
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
    app.useGlobalFilters(new ErrorFilter());
    app.enableShutdownHooks();
    return app;
  } catch (error) {
    await resources.onApplicationShutdown();
    throw error;
  }
}
