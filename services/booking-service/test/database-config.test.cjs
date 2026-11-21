const test = require('node:test');
const assert = require('node:assert/strict');
const { readdirSync } = require('node:fs');
const { join } = require('node:path');
const { databaseOptions } = require('../dist/infrastructure/database/config');

const env = {
  DB_HOST: 'localhost',
  DB_PORT: '55432',
  DB_NAME: 'booking_config_test',
  DB_USER: 'booking_app',
  DB_PASSWORD: 'test-runtime',
  DB_MIGRATION_USER: 'booking_migrator',
  DB_MIGRATION_PASSWORD: 'test-migration',
};

test('runtime and migration use separate credentials without automatic DDL (ADR13)', () => {
  const runtime = databaseOptions('runtime', env);
  const migration = databaseOptions('migration', env);
  assert.equal(runtime.username, 'booking_app');
  assert.equal(runtime.password, 'test-runtime');
  assert.equal(migration.username, 'booking_migrator');
  assert.equal(migration.password, 'test-migration');
  for (const options of [runtime, migration]) {
    assert.equal(options.synchronize, false);
    assert.equal(options.migrationsRun, false);
    assert.equal(options.migrationsTransactionMode, 'each');
    assert.equal(options.migrationsTableName, 'typeorm_migrations');
    assert.equal(options.logging, false);
    assert.equal(options.connectTimeoutMS, 3000);
    // Glob chỉ trỏ migration/record đã build của chính booking, không nạp đồng thời .ts và .js.
    assert.match(
      String(options.migrations[0]),
      /booking-service[\\/]dist[\\/].*migrations[\\/]\*\.js$/,
    );
    assert.match(
      String(options.entities[0]),
      /booking-service[\\/]dist[\\/].*entities[\\/]\*\.js$/,
    );
  }
});

test('missing migration credentials never fall back to runtime', () => {
  assert.throws(
    () => databaseOptions('migration', { ...env, DB_MIGRATION_USER: undefined }),
    /DB_MIGRATION_USER/,
  );
  assert.throws(
    () => databaseOptions('migration', { ...env, DB_MIGRATION_PASSWORD: ' ' }),
    /DB_MIGRATION_PASSWORD/,
  );
  assert.throws(
    () => databaseOptions('migration', { ...env, DB_MIGRATION_USER: 'booking_app' }),
    /credential riêng/,
  );
  assert.throws(() => databaseOptions('runtime', { ...env, DB_USER: 'spa_admin' }), /booking_app/);
});

test('reject other service databases and invalid ports before connecting', () => {
  for (const database of [
    'identity_db',
    'postgres',
    'booking_db_other',
    'booking_test',
    'catalog_x_test',
  ])
    assert.throws(() => databaseOptions('migration', { ...env, DB_NAME: database }), /Booking chỉ/);
  assert.equal(
    databaseOptions('runtime', { ...env, DB_NAME: 'booking_db' }).database,
    'booking_db',
  );
  for (const port of ['0', '65536', '1.5', 'invalid', ''])
    assert.throws(() => databaseOptions('runtime', { ...env, DB_PORT: port }), /DB_PORT/);
});

test('migration file name and class use the same unique 13-digit epoch-ms timestamp', () => {
  const dir = join(__dirname, '..', 'src', 'infrastructure', 'database', 'migrations');
  const files = readdirSync(dir).filter((name) => name.endsWith('.ts'));
  assert.ok(files.length >= 1);
  const stamps = new Set();
  for (const file of files) {
    const match = /^(\d{13})-([A-Za-z]+)\.ts$/.exec(file);
    assert.ok(match, `${file} phải có dạng <epochMs13>-Description.ts`);
    assert.ok(!stamps.has(match[1]), `timestamp trùng: ${match[1]}`);
    stamps.add(match[1]);
    const compiled = require(
      join(
        __dirname,
        '..',
        'dist',
        'infrastructure',
        'database',
        'migrations',
        file.replace(/\.ts$/, '.js'),
      ),
    );
    assert.deepEqual(Object.keys(compiled), [`${match[2]}${match[1]}`]);
  }
});
