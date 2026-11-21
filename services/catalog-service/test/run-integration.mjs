// Disposable PostgreSQL 16 for catalog migration/seed/RLS tests. Never touches the demo volume.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const suffix = randomBytes(5).toString('hex');
const container = `spa-catalog-pg-${suffix}`;
const adminPassword = randomBytes(24).toString('hex');
const appPassword = randomBytes(24).toString('hex');
const migratorPassword = randomBytes(24).toString('hex');
const database = 'catalog_integration_test';
function docker(args, input) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    input,
    env: { ...process.env, POSTGRES_PASSWORD: adminPassword },
  });
  if (result.status !== 0) throw new Error(result.stderr || 'Docker command failed');
  return result.stdout.trim();
}
try {
  docker([
    'run',
    '-d',
    '--rm',
    '--name',
    container,
    '-e',
    'POSTGRES_PASSWORD',
    '-e',
    `POSTGRES_DB=${database}`,
    '-p',
    '127.0.0.1::5432',
    'postgres:16-alpine',
  ]);
  let ready = false;
  for (let i = 0; i < 60 && !ready; i++) {
    const probe = spawnSync('docker', [
      'exec',
      container,
      'pg_isready',
      '-U',
      'postgres',
      '-d',
      database,
    ]);
    ready = probe.status === 0;
    if (!ready) await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (!ready) throw new Error('PostgreSQL test startup timeout');
  // Mirrors docker/postgres-init.sh for one service, including its broad default grants.
  const init = `
    CREATE ROLE catalog_app LOGIN PASSWORD '${appPassword}' NOSUPERUSER NOBYPASSRLS;
    REVOKE CONNECT ON DATABASE ${database} FROM PUBLIC;
    GRANT CONNECT ON DATABASE ${database} TO catalog_app;
    CREATE EXTENSION IF NOT EXISTS btree_gist;
    GRANT USAGE ON SCHEMA public TO catalog_app;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
      GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO catalog_app;
    -- Least-privilege migration owner (ADR13): FORCE RLS applies to it, unlike a superuser.
    CREATE ROLE catalog_migrator LOGIN PASSWORD '${migratorPassword}' NOSUPERUSER NOBYPASSRLS;
    GRANT CONNECT ON DATABASE ${database} TO catalog_migrator;
    GRANT USAGE, CREATE ON SCHEMA public TO catalog_migrator;
    ALTER DEFAULT PRIVILEGES FOR ROLE catalog_migrator IN SCHEMA public
      GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO catalog_app;
    -- Another service's database (IT10): catalog_app must not be able to connect.
    CREATE DATABASE booking_isolation_db;
    REVOKE CONNECT ON DATABASE booking_isolation_db FROM PUBLIC;`;
  for (let i = 0; i < 20; i++) {
    const r = spawnSync(
      'docker',
      ['exec', '-i', container, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', database],
      { input: init, encoding: 'utf8' },
    );
    if (r.status === 0) break;
    if (i === 19) throw new Error(r.stderr);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const port = docker(['port', container, '5432/tcp']).split(':').at(-1);
  const env = {
    ...process.env,
    DB_HOST: '127.0.0.1',
    DB_PORT: port,
    DB_NAME: database,
    DB_USER: 'catalog_app',
    DB_PASSWORD: appPassword,
    DB_MIGRATION_USER: 'catalog_migrator',
    DB_MIGRATION_PASSWORD: migratorPassword,
    // Superuser only for cross-tenant assertions in tests; never used to migrate/seed.
    DB_INSPECT_USER: 'postgres',
    DB_INSPECT_PASSWORD: adminPassword,
  };
  // Order matters: schema suite (migrate/revert on empty DB) first, then HTTP on seeded data.
  process.exitCode = 0;
  for (const file of [
    'test/integration.test.cjs',
    'test/http.test.cjs',
    'test/planning.test.cjs',
    'test/contract.test.cjs',
  ]) {
    const result = spawnSync(process.execPath, ['--test', file], { stdio: 'inherit', env });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exitCode = result.status ?? 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
}
