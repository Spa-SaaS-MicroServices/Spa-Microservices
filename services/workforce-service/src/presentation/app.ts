import 'reflect-metadata';
import {
  Catch,
  HttpException,
  Module,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { CommissionService } from '../application/commission-service';
import { SchedulingService } from '../application/scheduling-service';
import type { CatalogPort, IdentityPort } from '../application/scheduling-ports';
import { WorkforceError, uuidV4Pattern } from '../domain/scheduling';
import { WorkforceAccess } from '../infrastructure/access';
import { databaseOptions } from '../infrastructure/database/config';
import { PostgresItemCompletionLedger } from '../infrastructure/database/item-completion-ledger';
import { PostgresSchedulingStore } from '../infrastructure/database/scheduling-store';
import { startWorkforceWorker } from '../infrastructure/event-worker';
import { HttpCatalog, HttpIdentity } from '../infrastructure/http/dependencies';
import { WorkforceController } from './controller';
import type { RequestContext } from './requests';

type Env = Record<string, string | undefined>;

interface WorkforceOptions {
  env?: Env;
  dependencies?: { identity: IdentityPort; catalog: CatalogPort };
}

async function openDatabase(env: Env) {
  const source = await new DataSource(databaseOptions('runtime', env)).initialize();
  try {
    const [role]: { rolsuper: boolean; rolbypassrls: boolean }[] = await source.query(
      'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
    );
    if (!role || role.rolsuper || role.rolbypassrls) {
      throw new Error('Runtime Workforce phải dùng role không có quyền BYPASSRLS');
    }
    const [{ ready }]: { ready: boolean }[] = await source.query(
      "SELECT to_regclass('public.typeorm_migrations') IS NOT NULL AS ready",
    );
    if (!ready) throw new Error('Workforce chưa được migrate');
    const rows: { name: string }[] = await source.query('SELECT name FROM typeorm_migrations');
    const names = new Set(rows.map((row) => row.name));
    if (source.migrations.some((migration) => !names.has(migration.constructor.name))) {
      throw new Error('Workforce có migration chưa áp dụng');
    }
    return source;
  } catch (error) {
    await source.destroy();
    throw error;
  }
}

@Catch()
class WorkforceErrors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const { requestId } = http.getRequest<RequestContext>();
    const response = http.getResponse<{ status(code: number): { json(body: unknown): void } }>();
    const failure = this.responseError(error);
    response
      .status(failure.status)
      .json({ code: failure.code, message: failure.message, requestId });
  }

  private responseError(error: unknown) {
    if (error instanceof WorkforceError) return error;
    const status = error instanceof HttpException ? error.getStatus() : 500;
    if (status === 404) return new WorkforceError(404, 'NOT_FOUND', 'Không tìm thấy đường dẫn');
    if (status === 413)
      return new WorkforceError(413, 'PAYLOAD_TOO_LARGE', 'Dữ liệu yêu cầu quá lớn');
    if (status < 500)
      return new WorkforceError(400, 'VALIDATION_ERROR', 'Dữ liệu yêu cầu không hợp lệ');
    return new WorkforceError(500, 'INTERNAL_ERROR', 'Đã xảy ra lỗi hệ thống');
  }
}

export async function createWorkforceApp(options: WorkforceOptions = {}) {
  const env = options.env ?? process.env;
  const token = env.INTERNAL_TOKEN ?? '';
  const { identity, catalog } = options.dependencies ?? {
    identity: new HttpIdentity(env.IDENTITY_URL ?? 'http://identity-service:3101', token),
    catalog: new HttpCatalog(env.CATALOG_URL ?? 'http://catalog-service:3102', token),
  };
  const access = new WorkforceAccess(identity, env.JWT_SECRET ?? '', token);
  const redis = { host: env.REDIS_HOST ?? '127.0.0.1', port: Number(env.REDIS_PORT ?? 6379) };
  if (!redis.host.trim() || !Number.isInteger(redis.port) || redis.port < 1 || redis.port > 65535) {
    throw new Error('Cấu hình Redis Workforce không hợp lệ');
  }
  const source = await openDatabase(env);
  const store = new PostgresSchedulingStore(source);
  let worker: ReturnType<typeof startWorkforceWorker> | undefined;
  const resources = {
    async onApplicationShutdown() {
      try {
        await worker?.close();
      } finally {
        if (source.isInitialized) await source.destroy();
      }
    },
  };
  try {
    @Module({
      controllers: [WorkforceController],
      providers: [
        {
          provide: SchedulingService,
          useValue: new SchedulingService(store, identity, catalog),
        },
        { provide: CommissionService, useValue: new CommissionService(store, catalog) },
        { provide: WorkforceAccess, useValue: access },
        { provide: 'WORKFORCE_RESOURCES', useValue: resources },
      ],
    })
    class WorkforceModule {}

    const app = await NestFactory.create(WorkforceModule, { logger: false, abortOnError: false });
    app.use(
      (
        request: RequestContext,
        response: { setHeader(name: string, value: string): void },
        next: () => void,
      ) => {
        const supplied = request.headers['x-request-id'];
        request.requestId =
          typeof supplied === 'string' && uuidV4Pattern.test(supplied) ? supplied : randomUUID();
        response.setHeader('x-request-id', request.requestId);
        next();
      },
    );
    app.useGlobalFilters(new WorkforceErrors());
    app.enableShutdownHooks();
    worker = startWorkforceWorker(new PostgresItemCompletionLedger(source), redis);
    return app;
  } catch (error) {
    await resources.onApplicationShutdown();
    throw error;
  }
}
