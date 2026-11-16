import { join } from 'node:path';
import type { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';

type Environment = Record<string, string | undefined>;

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
  if (database !== 'identity_db' && !/^identity_[a-z0-9_]+_test$/.test(database)) {
    throw new Error('Identity chỉ được kết nối identity_db hoặc identity_*_test');
  }
  const username = required(env, mode === 'migration' ? 'DB_MIGRATION_USER' : 'DB_USER');
  if (mode === 'runtime' && username !== 'identity_app') {
    throw new Error('Runtime identity phải dùng role identity_app');
  }
  if (mode === 'migration' && username === 'identity_app') {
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
    extra: { max: 10, application_name: `identity-${mode}` },
  };
}
