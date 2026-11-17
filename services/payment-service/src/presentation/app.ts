import 'reflect-metadata';
import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Module,
  ValidationPipe,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Worker } from 'bullmq';
import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { InvoiceConsumer } from '../application/invoice-consumer';
import { PaymentService } from '../application/payment-service';
import type { AccessPort } from '../application/ports';
import { PaymentError } from '../domain/errors';
import { HttpIdentityAccess } from '../infrastructure/access';
import { databaseOptions } from '../infrastructure/database/config';
import { PgPaymentStore } from '../infrastructure/database/payment-store';
import { startInvoiceWorker } from '../infrastructure/event-worker';
import { PaymentController } from './controller';

const DEFAULT_IDENTITY_URL = 'http://identity-service:3101';
const DEFAULT_REDIS_PORT = 6379;
const REQUEST_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

@Catch()
class Errors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest();
    const res = http.getResponse();
    let status = 503;
    let code = 'DEPENDENCY_UNAVAILABLE';
    let message = 'Dịch vụ tạm thời không khả dụng';
    if (error instanceof PaymentError) {
      status = error.status;
      code = error.code;
      message = error.message;
    } else if (error instanceof HttpException) {
      status = error.getStatus();
      code =
        status === 404 ? 'NOT_FOUND' : status === 413 ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR';
      message = status === 404 ? 'Không tìm thấy đường dẫn' : 'Dữ liệu yêu cầu không hợp lệ';
    } else if (error instanceof Error && 'type' in error && error.type === 'entity.parse.failed') {
      status = 400;
      code = 'VALIDATION_ERROR';
      message = 'JSON không hợp lệ';
    } else if (error instanceof Error && 'type' in error && error.type === 'entity.too.large') {
      status = 413;
      code = 'PAYLOAD_TOO_LARGE';
      message = 'Dữ liệu yêu cầu quá lớn';
    }
    res.status(status).json({ code, message, requestId: req.requestId ?? randomUUID() });
  }
}

export interface PaymentAppOptions {
  /** Inject a fake identity in tests; default calls identity over HTTP. */
  readonly access?: AccessPort;
  /** Start the BullMQ consumer of spa.payment.events.v1 (default true). */
  readonly worker?: boolean;
}

async function openDatabase(): Promise<DataSource> {
  const source = new DataSource(databaseOptions('runtime'));
  await source.initialize();
  try {
    const [role] = await source.query(
      'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
    );
    if (role.rolsuper || role.rolbypassrls)
      throw new Error('Runtime database role có quyền không hợp lệ');
    const applied: { name: string }[] = await source.query('SELECT name FROM typeorm_migrations');
    const pending = source.migrations.some(
      (migration) => !applied.some((row) => row.name === migration.constructor.name),
    );
    if (pending) throw new Error('Payment có migration chưa áp dụng');
    return source;
  } catch (error) {
    await source.destroy();
    throw error;
  }
}

export async function createPaymentApp(options: PaymentAppOptions = {}) {
  const access =
    options.access ??
    new HttpIdentityAccess({
      secret: process.env.JWT_SECRET ?? '',
      internalToken: process.env.INTERNAL_TOKEN ?? '',
      identityUrl: process.env.IDENTITY_URL ?? DEFAULT_IDENTITY_URL,
    });
  const source = await openDatabase();
  const store = new PgPaymentStore(source);
  let worker: Worker | null = null;
  if (options.worker !== false) {
    worker = startInvoiceWorker(new InvoiceConsumer(store), {
      host: process.env.REDIS_HOST ?? 'localhost',
      port: Number(process.env.REDIS_PORT ?? DEFAULT_REDIS_PORT),
    });
  }
  const payments = new PaymentService(store, access);
  const resources = {
    async onApplicationShutdown() {
      if (worker) await worker.close();
      if (source.isInitialized) await source.destroy();
    },
  };
  @Module({
    controllers: [PaymentController],
    providers: [
      { provide: PaymentService, useValue: payments },
      { provide: 'PAYMENT_RESOURCES', useValue: resources },
    ],
  })
  class AppModule {}
  try {
    return await configure(await NestFactory.create(AppModule, { logger: false }));
  } catch (error) {
    // Do not leave the Redis worker or DB pool keeping a half-started process alive.
    await resources.onApplicationShutdown();
    throw error;
  }
}

function configure(app: Awaited<ReturnType<typeof NestFactory.create>>) {
  app.use(
    (
      req: { headers: Record<string, string>; requestId: string },
      res: { setHeader: (k: string, v: string) => void },
      next: () => void,
    ) => {
      const supplied = req.headers['x-request-id'];
      req.requestId = REQUEST_ID.test(supplied ?? '') ? supplied : randomUUID();
      res.setHeader('x-request-id', req.requestId);
      next();
    },
  );
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  app.useGlobalFilters(new Errors());
  app.enableShutdownHooks();
  return app;
}
