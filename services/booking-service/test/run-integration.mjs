// PostgreSQL 16 dùng một lần cho migration/RLS/grant/occupancy race của booking.
// Không chạm volume demo: container + DB tên ngẫu nhiên, luôn xóa ở finally.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const suffix = randomBytes(5).toString('hex');
const container = `spa-booking-pg-${suffix}`;
const redisContainer = `spa-booking-redis-${suffix}`;
const adminPassword = randomBytes(24).toString('hex');
const appPassword = randomBytes(24).toString('hex');
const migratorPassword = randomBytes(24).toString('hex');
const database = 'booking_integration_test';
function docker(args) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    env: { ...process.env, POSTGRES_PASSWORD: adminPassword },
    timeout: 120_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || 'Docker command failed');
  return result.stdout.trim();
}
try {
  // Fail promptly if Desktop is open but the engine is unreachable, before creating fixtures.
  const engine = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], {
    encoding: 'utf8',
    timeout: 15_000,
  });
  if (engine.error || engine.status !== 0)
    throw new Error('Docker engine chưa sẵn sàng; hãy kiểm tra Docker Desktop rồi chạy lại');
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
  docker([
    'run',
    '-d',
    '--rm',
    '--name',
    redisContainer,
    '-p',
    '127.0.0.1::6379',
    'redis:7-alpine',
  ]);
  // Mô phỏng docker/postgres-init.sh cho một service, gồm cả default grants rộng của init để
  // kiểm migration tự REVOKE; migrator là role riêng least-privilege (ADR13), không superuser.
  const init = `
    CREATE ROLE booking_app LOGIN PASSWORD '${appPassword}' NOSUPERUSER NOBYPASSRLS;
    REVOKE CONNECT ON DATABASE ${database} FROM PUBLIC;
    GRANT CONNECT ON DATABASE ${database} TO booking_app;
    CREATE EXTENSION IF NOT EXISTS btree_gist;
    GRANT USAGE ON SCHEMA public TO booking_app;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
      GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO booking_app;
    CREATE ROLE booking_migrator LOGIN PASSWORD '${migratorPassword}' NOSUPERUSER NOBYPASSRLS;
    GRANT CONNECT ON DATABASE ${database} TO booking_migrator;
    GRANT USAGE, CREATE ON SCHEMA public TO booking_migrator;
    ALTER DEFAULT PRIVILEGES FOR ROLE booking_migrator IN SCHEMA public
      GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO booking_app;`;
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
  let redisReady = false;
  for (let i = 0; i < 60 && !redisReady; i++) {
    const probe = spawnSync('docker', ['exec', redisContainer, 'redis-cli', 'ping']);
    redisReady = probe.status === 0 && probe.stdout.toString().trim() === 'PONG';
    if (!redisReady) await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (!redisReady) throw new Error('Redis test startup timeout');
  for (let i = 0; i < 20; i++) {
    const result = spawnSync(
      'docker',
      ['exec', '-i', container, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', database],
      { input: init, encoding: 'utf8' },
    );
    if (result.status === 0) break;
    if (i === 19) throw new Error(result.stderr);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const port = docker(['port', container, '5432/tcp']).split(':').at(-1);
  const redisPort = docker(['port', redisContainer, '6379/tcp']).split(':').at(-1);
  const env = {
    ...process.env,
    DB_HOST: '127.0.0.1',
    DB_PORT: port,
    DB_NAME: database,
    DB_USER: 'booking_app',
    DB_PASSWORD: appPassword,
    DB_MIGRATION_USER: 'booking_migrator',
    DB_MIGRATION_PASSWORD: migratorPassword,
    REDIS_HOST: '127.0.0.1',
    REDIS_PORT: redisPort,
    // Superuser chỉ để đọc kiểm chéo tenant/schema trong test; không dùng migrate/ghi nghiệp vụ.
    DB_INSPECT_USER: 'postgres',
    DB_INSPECT_PASSWORD: adminPassword,
  };
  // Tuần tự: integration.test.cjs (D1) chạy migrate → revert → migrate khi DB còn rỗng, rồi mới
  // tới luồng nghiệp vụ D2 (booking-flow) ghi dữ liệu trên cùng DB dùng một lần.
  for (const file of [
    'test/integration.test.cjs',
    'test/booking-flow.test.cjs',
    'test/lifecycle.test.cjs',
    'test/outbox-integration.test.cjs',
    'test/d5-contention.test.cjs',
    'test/d5-clock.test.cjs',
    'test/d5-migrations.test.cjs',
  ]) {
    const result = spawnSync(process.execPath, ['--test', file], { stdio: 'inherit', env });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      process.exitCode = result.status ?? 1;
      break;
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore', timeout: 10_000 });
  spawnSync('docker', ['rm', '-f', redisContainer], { stdio: 'ignore', timeout: 10_000 });
}
