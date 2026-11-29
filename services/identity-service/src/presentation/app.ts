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
import { DataSource } from 'typeorm';
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { IdentityService } from '../application/identity-service';
import { IdentityError } from '../domain/identity';
import { databaseOptions } from '../infrastructure/database/config';
import { TypeormIdentityStore } from '../infrastructure/database/identity-store';
import { JwtTokens, passwords, RedisLoginThrottle } from '../infrastructure/security';
import { IdentityController } from './controller';
import { PlatformAdminController } from './platform-admin-controller';
import { PlatformAdminService } from '../application/platform-admin-service';
import { PgAdminStore } from '../infrastructure/database/platform-admin-store';
import { PrivateDocuments } from '../infrastructure/private-documents';
import { AdminCatalogClient } from '../infrastructure/http-admin-catalog';
import { PlatformNoticePublisher } from '../infrastructure/platform-notice-publisher';

@Catch()
class Errors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest();
    const res = http.getResponse();
    let status = 503,
      code = 'DEPENDENCY_UNAVAILABLE',
      message = 'Dịch vụ tạm thời không khả dụng';
    if (error instanceof IdentityError) {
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
export async function createIdentityApp() {
  const internal = process.env.INTERNAL_TOKEN;
  if (!internal || internal.length < 32 || internal === process.env.JWT_SECRET)
    throw new Error('INTERNAL_TOKEN phải riêng biệt và dài ít nhất 32 ký tự');
  const tokens = new JwtTokens(process.env.JWT_SECRET ?? '');
  const source = new DataSource(databaseOptions('runtime'));
  const redis = new Redis({
    host: process.env.REDIS_HOST ?? 'localhost',
    port: Number(process.env.REDIS_PORT ?? 6379),
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
    commandTimeout: 3000,
    retryStrategy: (attempt: number) => Math.min(500 * attempt, 3000),
  });
  redis.on('error', () => {});
  try {
    await source.initialize();
    const [role] = await source.query(
      'SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user',
    );
    if (role.rolsuper || role.rolbypassrls)
      throw new Error('Runtime database role có quyền không hợp lệ');
    const applied: { name: string }[] = await source.query('SELECT name FROM typeorm_migrations');
    if (
      source.migrations.some(
        (migration) => !applied.some((row) => row.name === migration.constructor.name),
      )
    )
      throw new Error('Identity có migration chưa áp dụng');
    await redis.connect();
  } catch (error) {
    if (source.isInitialized) await source.destroy();
    redis.disconnect();
    throw error;
  }
  const identity = new IdentityService(
    new TypeormIdentityStore(source),
    passwords,
    tokens,
    new RedisLoginThrottle(redis),
  );
  const adminStore = new PgAdminStore(source);
  const publisher = new PlatformNoticePublisher(source);
  publisher.start();
  const platformAdmin = new PlatformAdminService(
    adminStore,
    tokens,
    passwords,
    new PrivateDocuments(),
    new AdminCatalogClient(),
  );
  let expiring: Promise<unknown> | undefined;
  const expiryTimer = setInterval(() => {
    if (!expiring)
      expiring = adminStore
        .expireSubscriptions()
        .catch(() => console.error('identity-service: chưa kiểm tra được kỳ hạn'))
        .finally(() => {
          expiring = undefined;
        });
  }, 60000);
  expiryTimer.unref();
  const resources = {
    async onApplicationShutdown() {
      clearInterval(expiryTimer);
      await publisher.stop();
      await expiring;
      redis.disconnect();
      if (source.isInitialized) await source.destroy();
    },
  };
  @Module({
    controllers: [IdentityController, PlatformAdminController],
    providers: [
      { provide: IdentityService, useValue: identity },
      { provide: PlatformAdminService, useValue: platformAdmin },
      { provide: 'IDENTITY_RESOURCES', useValue: resources },
    ],
  })
  class AppModule {}
  const app = await NestFactory.create(AppModule, { logger: false });
  app.use(
    (
      req: { headers: Record<string, string>; requestId: string },
      res: { setHeader: (k: string, v: string) => void },
      next: () => void,
    ) => {
      const supplied = req.headers['x-request-id'];
      req.requestId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
        supplied ?? '',
      )
        ? supplied
        : randomUUID();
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
