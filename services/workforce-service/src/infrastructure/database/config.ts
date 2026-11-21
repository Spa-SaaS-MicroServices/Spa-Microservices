import { join } from 'node:path';
import type { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';

type Environment = Record<string, string | undefined>;
const RUNTIME_ROLE = 'workforce_app';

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
  if (database !== 'workforce_db' && !/^workforce_[a-z0-9_]+_test$/.test(database)) {
    throw new Error('Workforce chỉ được kết nối workforce_db hoặc workforce_*_test');
  }
  const username = required(env, mode === 'migration' ? 'DB_MIGRATION_USER' : 'DB_USER');
  if (mode === 'runtime' && username !== RUNTIME_ROLE) {
    throw new Error(`Runtime Workforce phải dùng role ${RUNTIME_ROLE}`);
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
    migrations: [join(__dirname, 'migrations', '*.js')],
    migrationsTableName: 'typeorm_migrations',
    migrationsTransactionMode: 'each',
    synchronize: false,
    migrationsRun: false,
    logging: false,
    connectTimeoutMS: 3000,
    extra: { max: 10, application_name: `workforce-${mode}` },
  };
}
