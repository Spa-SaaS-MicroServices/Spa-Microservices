import 'reflect-metadata';
import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Module,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Worker } from 'bullmq';
import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { EmailDispatcher } from '../application/dispatcher';
import { LogService } from '../application/log-service';
import { NotificationConsumer } from '../application/notification-consumer';
import type { AccessPort, Clock, MailSender } from '../application/ports';
import { NotificationError } from '../domain/errors';
import { HttpIdentityAccess } from '../infrastructure/access';
import { databaseOptions } from '../infrastructure/database/config';
import { PgNotificationStore } from '../infrastructure/database/notification-store';
import { startEventWorker } from '../infrastructure/event-worker';
import { mailSenderFromEnv } from '../infrastructure/mail-sender';
import { NotificationController } from './controller';
import { PlatformNotices } from '../infrastructure/platform-notices';
import { PlatformController } from './platform-controller';

const DEFAULT_IDENTITY_URL = 'http://identity-service:3101';
const DEFAULT_REDIS_PORT = 6379;
const DEFAULT_DISPATCH_INTERVAL_MS = 5000;
const DISPATCH_BATCH_SIZE = 20;
// Longer than worst-case SMTP time (10s connect + 10s greeting + 20s idle per command).
const SEND_LEASE_MS = 300_000;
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
    if (error instanceof NotificationError) {
      status = error.status;
      code = error.code;
      message = error.message;
    } else if (error instanceof HttpException) {
      status = error.getStatus();
      code = status === 404 ? 'NOT_FOUND' : 'VALIDATION_ERROR';
      message = status === 404 ? 'Không tìm thấy đường dẫn' : 'Dữ liệu yêu cầu không hợp lệ';
    }
    res.status(status).json({ code, message, requestId: req.requestId ?? randomUUID() });
  }
}

export interface NotificationAppOptions {
  readonly access?: AccessPort;
  readonly mail?: MailSender;
  readonly clock?: Clock;
  /** Start the BullMQ consumer of spa.notification.events.v1 (default true). */
  readonly worker?: boolean;
  /** Start the periodic DB dispatcher (default true). */
  readonly dispatcher?: boolean;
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
    if (source.migrations.some((m) => !applied.some((row) => row.name === m.constructor.name)))
      throw new Error('Notification có migration chưa áp dụng');
    return source;
  } catch (error) {
    await source.destroy();
    throw error;
  }
}

export async function createNotificationApp(options: NotificationAppOptions = {}) {
  const access =
    options.access ??
    new HttpIdentityAccess({
      secret: process.env.JWT_SECRET ?? '',
      internalToken: process.env.INTERNAL_TOKEN ?? '',
      identityUrl: process.env.IDENTITY_URL ?? DEFAULT_IDENTITY_URL,
    });
  const mail = options.mail ?? mailSenderFromEnv();
  const clock = options.clock ?? { now: () => new Date() };
  const source = await openDatabase();
  const store = new PgNotificationStore(source);
  const platformMail =
    options.mail ??
    mailSenderFromEnv({
      ...process.env,
      MAIL_MODE: process.env.PLATFORM_MAIL_MODE ?? process.env.MAIL_MODE,
    });
  const platformNotices = new PlatformNotices(source, platformMail, access);
  platformNotices.start(options.worker !== false, options.dispatcher !== false);
  let worker: Worker | null = null;
  if (options.worker !== false) {
    worker = startEventWorker(new NotificationConsumer(store, clock), {
      host: process.env.REDIS_HOST ?? 'localhost',
      port: Number(process.env.REDIS_PORT ?? DEFAULT_REDIS_PORT),
    });
  }
  const dispatcher = new EmailDispatcher(store, mail, clock, {
    batchSize: DISPATCH_BATCH_SIZE,
    leaseMs: SEND_LEASE_MS,
    messageIdDomain: process.env.MAIL_MESSAGE_ID_DOMAIN || 'spa-saas.local',
  });
  if (options.dispatcher !== false)
    dispatcher.start(
      Number(process.env.NOTIFICATION_DISPATCH_INTERVAL_MS ?? DEFAULT_DISPATCH_INTERVAL_MS),
    );
  const resources = {
    async onApplicationShutdown() {
      await dispatcher.stop();
      await platformNotices.stop();
      if (worker) await worker.close();
      if (source.isInitialized) await source.destroy();
    },
  };
  @Module({
    controllers: [NotificationController, PlatformController],
    providers: [
      { provide: LogService, useValue: new LogService(store, access) },
      { provide: PlatformNotices, useValue: platformNotices },
      { provide: 'NOTIFICATION_RESOURCES', useValue: resources },
    ],
  })
  class AppModule {}
  try {
    return configure(await NestFactory.create(AppModule, { logger: false }));
  } catch (error) {
    // Do not leave the worker, dispatcher or DB pool keeping a half-started process alive.
    await resources.onApplicationShutdown();
    throw error;
  }
}

function configure(app: INestApplication): INestApplication {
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
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
  app.useGlobalFilters(new Errors());
  app.enableShutdownHooks();
  return app;
}
