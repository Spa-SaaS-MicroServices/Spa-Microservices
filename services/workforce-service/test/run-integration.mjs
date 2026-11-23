import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const suffix = randomBytes(5).toString('hex');
const container = `spa-workforce-pg-${suffix}`;
const redis = `spa-workforce-redis-${suffix}`;
const name = 'workforce_foundation_test';
const migrationPassword = randomBytes(24).toString('hex');
const runtimePassword = randomBytes(24).toString('hex');

function docker(args) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    env: { ...process.env, POSTGRES_PASSWORD: migrationPassword },
  });
  if (result.status !== 0) throw new Error(result.error?.message || result.stderr.trim());
  return result.stdout.trim();
}

const started = [];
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
    `POSTGRES_DB=${name}`,
    '-p',
    '127.0.0.1::5432',
    'postgres:16-alpine',
  ]);
  started.push(container);
  docker(['run', '-d', '--rm', '--name', redis, '-p', '127.0.0.1::6379', 'redis:7-alpine']);
  started.push(redis);
  let ready = false;
  for (let attempt = 0; attempt < 60 && !ready; attempt++) {
    // The TCP listener only starts after the image completes its bootstrap.
    ready =
      spawnSync('docker', [
        'exec',
        container,
        'pg_isready',
        '-h',
        '127.0.0.1',
        '-U',
        'postgres',
        '-d',
        name,
      ]).status === 0;
    if (!ready) await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (!ready) throw new Error('PostgreSQL Workforce chưa sẵn sàng');
  let redisReady = false;
  for (let attempt = 0; attempt < 60 && !redisReady; attempt++) {
    const probe = spawnSync('docker', ['exec', redis, 'redis-cli', 'ping'], { encoding: 'utf8' });
    redisReady = probe.status === 0 && probe.stdout.trim() === 'PONG';
    if (!redisReady) await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (!redisReady) throw new Error('Redis Workforce chưa sẵn sàng');

  const port = docker(['port', container, '5432/tcp']).split('\n')[0].split(':').at(-1);
  const redisPort = docker(['port', redis, '6379/tcp']).split('\n')[0].split(':').at(-1);
  const env = {
    ...process.env,
    DB_HOST: '127.0.0.1',
    DB_PORT: port,
    DB_NAME: name,
    DB_USER: 'workforce_app',
    DB_PASSWORD: runtimePassword,
    DB_MIGRATION_USER: 'postgres',
    DB_MIGRATION_PASSWORD: migrationPassword,
    REDIS_HOST: '127.0.0.1',
    REDIS_PORT: redisPort,
    JWT_SECRET: randomBytes(32).toString('hex'),
    INTERNAL_TOKEN: randomBytes(32).toString('hex'),
  };
  // Exercise the migration sequence before the API writes to the disposable DB.
  for (const test of ['migration-integration.test.cjs', 'scheduling-integration.test.cjs']) {
    const file = fileURLToPath(new URL(test, import.meta.url));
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
  for (const disposable of started.reverse()) {
    try {
      docker(['rm', '-f', disposable]);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
