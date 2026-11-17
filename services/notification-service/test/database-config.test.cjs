const test = require('node:test');
const assert = require('node:assert/strict');
const { databaseOptions } = require('../dist/infrastructure/database/config');

const env = {
  DB_HOST: 'localhost',
  DB_PORT: '55432',
  DB_NAME: 'notification_config_test',
  DB_USER: 'notification_app',
  DB_PASSWORD: 'test-runtime',
  DB_MIGRATION_USER: 'notification_migrator',
  DB_MIGRATION_PASSWORD: 'test-migration',
};

test('runtime and migration use separate credentials without automatic DDL', () => {
  const runtime = databaseOptions('runtime', env);
  const migration = databaseOptions('migration', env);
  assert.equal(runtime.username, 'notification_app');
  assert.equal(runtime.password, 'test-runtime');
  assert.equal(migration.username, 'notification_migrator');
  assert.equal(migration.password, 'test-migration');
  for (const options of [runtime, migration]) {
    assert.equal(options.synchronize, false);
    assert.equal(options.migrationsRun, false);
    assert.equal(options.migrationsTransactionMode, 'each');
    assert.equal(options.migrationsTableName, 'typeorm_migrations');
    assert.equal(options.logging, false);
  }
});

test('missing migration credentials never fall back to runtime', () => {
  assert.throws(
    () => databaseOptions('migration', { ...env, DB_MIGRATION_USER: undefined }),
    /DB_MIGRATION_USER/,
  );
  assert.throws(
    () => databaseOptions('migration', { ...env, DB_MIGRATION_PASSWORD: '' }),
    /DB_MIGRATION_PASSWORD/,
  );
  assert.throws(
    () => databaseOptions('migration', { ...env, DB_MIGRATION_USER: 'notification_app' }),
    /credential riêng/,
  );
  assert.throws(
    () => databaseOptions('runtime', { ...env, DB_USER: 'spa_admin' }),
    /notification_app/,
  );
});

test('reject other service databases and invalid ports before connecting', () => {
  for (const database of ['payment_db', 'postgres', 'notification_db_other', 'notification_test']) {
    assert.throws(
      () => databaseOptions('migration', { ...env, DB_NAME: database }),
      /Notification chỉ/,
    );
  }
  assert.equal(
    databaseOptions('runtime', { ...env, DB_NAME: 'notification_db' }).database,
    'notification_db',
  );
  for (const port of ['0', '65536', '1.5', 'invalid', '']) {
    assert.throws(() => databaseOptions('runtime', { ...env, DB_PORT: port }), /DB_PORT/);
  }
});
