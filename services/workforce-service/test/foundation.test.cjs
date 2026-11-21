const assert = require('node:assert/strict');
const test = require('node:test');
const { databaseOptions } = require('../dist/infrastructure/database/config');

const env = {
  DB_HOST: 'localhost',
  DB_PORT: '55432',
  DB_NAME: 'workforce_foundation_test',
  DB_USER: 'workforce_app',
  DB_PASSWORD: 'fixture-runtime',
  DB_MIGRATION_USER: 'fixture_migration',
  DB_MIGRATION_PASSWORD: 'fixture-migration',
};

test('runtime and CLI keep separate credentials and disable automatic schema changes', () => {
  const runtime = databaseOptions('runtime', env);
  const migration = databaseOptions('migration', env);
  assert.equal(runtime.username, env.DB_USER);
  assert.equal(migration.username, env.DB_MIGRATION_USER);
  assert.notEqual(migration.password, runtime.password);
  for (const options of [runtime, migration]) {
    assert.equal(options.synchronize, false);
    assert.equal(options.migrationsRun, false);
    assert.equal(options.migrationsTransactionMode, 'each');
    assert.equal(options.migrationsTableName, 'typeorm_migrations');
  }
});

test('DB config fails closed for a different service DB or the wrong role', () => {
  assert.throws(
    () => databaseOptions('runtime', { ...env, DB_NAME: 'booking_db' }),
    /workforce_db/,
  );
  assert.throws(() => databaseOptions('runtime', { ...env, DB_USER: 'postgres' }), /workforce_app/);
  assert.throws(
    () => databaseOptions('migration', { ...env, DB_MIGRATION_USER: env.DB_USER }),
    /riêng/,
  );
  assert.throws(
    () => databaseOptions('migration', { ...env, DB_MIGRATION_PASSWORD: '' }),
    /DB_MIGRATION_PASSWORD/,
  );
  assert.throws(() => databaseOptions('migration', { ...env, DB_PORT: '65536' }), /DB_PORT/);
});
