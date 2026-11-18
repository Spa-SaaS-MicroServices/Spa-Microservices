// Disposable PostgreSQL 16 + Redis 7 for the payment integration suite. Mirrors
// scripts/test-identity-integration.mjs but lives in the payment package (no root change).
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const here = fileURLToPath(new URL('.', import.meta.url));
const suffix = randomBytes(5).toString('hex');
const postgres = `spa-payment-pg-${suffix}`;
const redis = `spa-payment-redis-${suffix}`;
const password = randomBytes(24).toString('hex');
const READY_ATTEMPTS = 120;
const READY_DELAY_MS = 500;

function docker(args) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    env: { ...process.env, POSTGRES_PASSWORD: password },
  });
  if (result.status !== 0) throw new Error(result.stderr || 'Docker command failed');
  return result.stdout.trim();
}
const hostPort = (name, port) => docker(['port', name, port]).split('\n')[0].split(':').at(-1);

try {
  docker([
    'run',
    '-d',
    '--rm',
    '--name',
    postgres,
    '-e',
    'POSTGRES_PASSWORD',
    '-e',
    'POSTGRES_DB=payment_integration_test',
    '-p',
    '127.0.0.1::5432',
    'postgres:16-alpine',
  ]);
  docker(['run', '-d', '--rm', '--name', redis, '-p', '127.0.0.1::6379', 'redis:7-alpine']);
  let ready = false;
  for (let i = 0; i < READY_ATTEMPTS && !ready; i++) {
    // TCP query only succeeds after the image's init restart has finished.
    const probe = spawnSync(
      'docker',
      [
        'exec',
        postgres,
        'psql',
        '-h',
        '127.0.0.1',
        '-U',
        'postgres',
        '-d',
        'payment_integration_test',
        '-c',
        'SELECT 1',
      ],
      { encoding: 'utf8', env: { ...process.env, PGPASSWORD: password } },
    );
    ready = probe.status === 0;
    if (!ready) await new Promise((resolve) => setTimeout(resolve, READY_DELAY_MS));
  }
  if (!ready) throw new Error('PostgreSQL test startup timeout');
  const env = {
    ...process.env,
    DB_HOST: '127.0.0.1',
    DB_PORT: hostPort(postgres, '5432/tcp'),
    DB_NAME: 'payment_integration_test',
    DB_USER: 'payment_app',
    DB_PASSWORD: password,
    DB_MIGRATION_USER: 'postgres',
    DB_MIGRATION_PASSWORD: password,
    REDIS_HOST: '127.0.0.1',
    REDIS_PORT: hostPort(redis, '6379/tcp'),
    JWT_SECRET: randomBytes(32).toString('hex'),
    INTERNAL_TOKEN: randomBytes(32).toString('hex'),
  };
  const result = spawnSync(process.execPath, ['--test', join(here, 'integration.test.cjs')], {
    stdio: 'inherit',
    env,
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  // Names are unique to this invocation; only these disposable containers are removed.
  for (const name of [redis, postgres])
    spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
}
