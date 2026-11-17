import { join } from 'node:path';
import type { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';

type Environment = Record<string, string | undefined>;

function required(env: Environment, key: string): string {
  const value = env[key];
  if (!value?.trim()) throw new Error(`Thiếu cấu hình ${key}`);
  return value;
}

/**
 * ADR13: runtime chỉ dùng role booking_app; migration dùng DB_MIGRATION_* riêng, thiếu thì fail
 * rõ (không fallback sang runtime). Không synchronize, không tự chạy migration khi khởi động;
 * mode `each` khớp CLI. Chỉ được trỏ booking_db hoặc DB test booking_*_test dùng bỏ được.
 */
export function databaseOptions(
  mode: 'runtime' | 'migration',
  env: Environment = process.env,
): PostgresConnectionOptions {
  const port = Number(required(env, 'DB_PORT'));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('DB_PORT phải là số nguyên từ 1 đến 65535');
  }
  const database = required(env, 'DB_NAME');
  if (database !== 'booking_db' && !/^booking_[a-z0-9_]+_test$/.test(database)) {
    throw new Error('Booking chỉ được kết nối booking_db hoặc booking_*_test');
  }
  const username = required(env, mode === 'migration' ? 'DB_MIGRATION_USER' : 'DB_USER');
  if (mode === 'runtime' && username !== 'booking_app') {
    throw new Error('Runtime booking phải dùng role booking_app');
  }
  if (mode === 'migration' && username === 'booking_app') {
    throw new Error('Migration phải dùng credential riêng với runtime');
  }
  return {
    type: 'postgres',
    host: required(env, 'DB_HOST'),
    port,
    database,
    username,
    password: required(env, mode === 'migration' ? 'DB_MIGRATION_PASSWORD' : 'DB_PASSWORD'),
    synchronize: false,
    migrationsRun: false,
    migrationsTransactionMode: 'each',
    migrationsTableName: 'typeorm_migrations',
    migrations: [join(__dirname, 'migrations', '*.js')],
    entities: [join(__dirname, 'entities', '*.js')],
    logging: false,
    connectTimeoutMS: 3000,
    extra: { max: 10, application_name: `booking-${mode}` },
  };
}
