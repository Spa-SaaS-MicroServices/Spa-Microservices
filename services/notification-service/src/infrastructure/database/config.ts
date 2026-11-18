import { join } from 'node:path';
import type { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';

type Environment = Record<string, string | undefined>;

const RUNTIME_ROLE = 'notification_app';
const PRODUCTION_DATABASE = 'notification_db';
const TEST_DATABASE = /^notification_[a-z0-9_]+_test$/;
const CONNECT_TIMEOUT_MS = 3000;
const POOL_MAX = 10;

function required(env: Environment, key: string): string {
  const value = env[key];
  if (!value?.trim()) throw new Error(`Thiếu cấu hình ${key}`);
  return value;
}

export function databaseOptions(
  mode: 'runtime' | 'migration',
  env: Environment = process.env,
): PostgresConnectionOptions {
  const port = Number(required(env, 'DB_PORT'));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('DB_PORT phải là số nguyên từ 1 đến 65535');
  }
  const database = required(env, 'DB_NAME');
  if (database !== PRODUCTION_DATABASE && !TEST_DATABASE.test(database)) {
    throw new Error('Notification chỉ được kết nối notification_db hoặc notification_*_test');
  }
  const username = required(env, mode === 'migration' ? 'DB_MIGRATION_USER' : 'DB_USER');
  if (mode === 'runtime' && username !== RUNTIME_ROLE) {
    throw new Error(`Runtime notification phải dùng role ${RUNTIME_ROLE}`);
  }
  if (mode === 'migration' && username === RUNTIME_ROLE) {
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
    connectTimeoutMS: CONNECT_TIMEOUT_MS,
    extra: { max: POOL_MAX, application_name: `notification-${mode}` },
  };
}
