const test = require('node:test');
const assert = require('node:assert/strict');
const { databaseOptions } = require('../dist/infrastructure/database/config');

const env = {
  DB_HOST: 'localhost',
  DB_PORT: '55432',
  DB_NAME: 'catalog_config_test',
  DB_USER: 'catalog_app',
  DB_PASSWORD: 'test-runtime',
  DB_MIGRATION_USER: 'catalog_migrator',
  DB_MIGRATION_PASSWORD: 'test-migration',
};

test('runtime and migration use separate credentials without automatic DDL', () => {
  const runtime = databaseOptions('runtime', env);
  const migration = databaseOptions('migration', env);
  assert.equal(runtime.username, 'catalog_app');
  assert.equal(runtime.password, 'test-runtime');
  assert.equal(migration.username, 'catalog_migrator');
  assert.equal(migration.password, 'test-migration');
  for (const options of [runtime, migration]) {
    assert.equal(options.synchronize, false);
    assert.equal(options.migrationsRun, false);
    assert.equal(options.migrationsTransactionMode, 'each');
    assert.equal(options.logging, false);
  }
});

test('missing migration credentials never fall back to runtime', () => {
  assert.throws(
    () => databaseOptions('migration', { ...env, DB_MIGRATION_USER: undefined }),
    /DB_MIGRATION_USER/,
  );
  assert.throws(
    () => databaseOptions('migration', { ...env, DB_MIGRATION_PASSWORD: undefined }),
    /DB_MIGRATION_PASSWORD/,
  );
  assert.throws(
    () => databaseOptions('migration', { ...env, DB_MIGRATION_USER: 'catalog_app' }),
    /credential riêng/,
  );
  assert.throws(() => databaseOptions('runtime', { ...env, DB_USER: 'spa_admin' }), /catalog_app/);
});

test('reject other service databases and invalid ports before connecting', () => {
  for (const database of ['booking_db', 'postgres', 'catalog_db_other', 'catalog_test']) {
    assert.throws(() => databaseOptions('migration', { ...env, DB_NAME: database }), /Catalog chỉ/);
  }
  assert.equal(
    databaseOptions('runtime', { ...env, DB_NAME: 'catalog_db' }).database,
    'catalog_db',
  );
  for (const port of ['0', '65536', '1.5', 'invalid', '']) {
    assert.throws(() => databaseOptions('runtime', { ...env, DB_PORT: port }), /DB_PORT/);
  }
});
