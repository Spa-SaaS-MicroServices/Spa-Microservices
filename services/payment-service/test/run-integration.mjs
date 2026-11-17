// Disposable PostgreSQL 16 + Redis 7 for the payment suites. Mirrors
// scripts/test-identity-integration.mjs but lives in the payment package (no root change).
// Each suite gets its own fresh containers: the recovery suite migrates an empty DB and
// pauses Redis, so it must not share state with the acceptance suite.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const here = fileURLToPath(new URL('.', import.meta.url));
const READY_ATTEMPTS = 120;
const READY_DELAY_MS = 500;
const SUITES = [
  { file: 'integration.test.cjs', db: 'payment_integration_test' },
  { file: 'recovery.test.cjs', db: 'payment_recovery_test' },
];

function docker(args, password) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    env: { ...process.env, POSTGRES_PASSWORD: password },
  });
  if (result.status !== 0) throw new Error(result.stderr || 'Docker command failed');
  return result.stdout.trim();
}
const hostPort = (name, port) => docker(['port', name, port]).split('\n')[0].split(':').at(-1);

async function waitForPostgres(container, db, password) {
  for (let i = 0; i < READY_ATTEMPTS; i++) {
    // TCP query only succeeds after the image's init restart has finished.
    const probe = spawnSync(
      'docker',
      ['exec', container, 'psql', '-h', '127.0.0.1', '-U', 'postgres', '-d', db, '-c', 'SELECT 1'],
      { encoding: 'utf8', env: { ...process.env, PGPASSWORD: password } },
    );
    if (probe.status === 0) return;
    await new Promise((resolve) => setTimeout(resolve, READY_DELAY_MS));
  }
  throw new Error('PostgreSQL test startup timeout');
}

async function runSuite({ file, db }) {
  const suffix = randomBytes(5).toString('hex');
  const postgres = `spa-payment-pg-${suffix}`;
  const redis = `spa-payment-redis-${suffix}`;
  const password = randomBytes(24).toString('hex');
  try {
    docker(
      [
        'run',
        '-d',
        '--rm',
        '--name',
        postgres,
        '-e',
        'POSTGRES_PASSWORD',
        '-e',
        `POSTGRES_DB=${db}`,
        '-p',
        '127.0.0.1::5432',
        'postgres:16-alpine',
      ],
      password,
    );
    docker(['run', '-d', '--rm', '--name', redis, '-p', '127.0.0.1::6379', 'redis:7-alpine']);
    await waitForPostgres(postgres, db, password);
    const env = {
      ...process.env,
      DB_HOST: '127.0.0.1',
      DB_PORT: hostPort(postgres, '5432/tcp'),
      DB_NAME: db,
      DB_USER: 'payment_app',
      DB_PASSWORD: password,
      DB_MIGRATION_USER: 'postgres',
      DB_MIGRATION_PASSWORD: password,
      REDIS_HOST: '127.0.0.1',
      REDIS_PORT: hostPort(redis, '6379/tcp'),
      REDIS_CONTAINER: redis,
      JWT_SECRET: randomBytes(32).toString('hex'),
      INTERNAL_TOKEN: randomBytes(32).toString('hex'),
    };
    const result = spawnSync(process.execPath, ['--test', join(here, file)], {
      stdio: 'inherit',
      env,
    });
    if (result.error) throw result.error;
    return result.status ?? 1;
  } finally {
    // Names are unique to this invocation; only these disposable containers are removed.
    for (const name of [redis, postgres]) {
      spawnSync('docker', ['unpause', name], { stdio: 'ignore' });
      spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
    }
  }
}

try {
  let failed = false;
  for (const suite of SUITES) failed = (await runSuite(suite)) !== 0 || failed;
  process.exitCode = failed ? 1 : 0;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
