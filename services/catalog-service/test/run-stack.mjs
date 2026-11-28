// T-M2-D6 (#13): real identity + catalog + workforce + booking on disposable PostgreSQL/Redis.
// Uses each service's own build, migrations and seeds; never touches the demo volume.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const suffix = randomBytes(5).toString('hex');
const pgName = `spa-stack-pg-${suffix}`;
const redisName = `spa-stack-redis-${suffix}`;
const adminPassword = randomBytes(24).toString('hex');
const SERVICES = ['identity', 'catalog', 'workforce', 'booking'];
const TEST_TIMEOUT_MS = 10 * 60_000;
const children = [];
// One instant for seed and tests, so both compute the same business day D (Asia/Ho_Chi_Minh).
const NOW = new Date().toISOString();

function docker(args, input) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    input,
    env: { ...process.env, POSTGRES_PASSWORD: adminPassword },
  });
  if (result.status !== 0) throw new Error(result.stderr || `docker ${args[0]} failed`);
  return result.stdout.trim();
}
const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function run(service, args, env) {
  const result = spawnSync(process.execPath, args, {
    cwd: `${root}/services/${service}-service`,
    env,
    encoding: 'utf8',
    timeout: 120_000,
  });
  if (result.status !== 0)
    throw new Error(`${service} ${args.join(' ')} failed:\n${result.stdout}\n${result.stderr}`);
}

let cleaned = false;
async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  const alive = children.filter((child) => child.exitCode === null && child.signalCode === null);
  for (const child of alive) child.kill('SIGTERM');
  await Promise.race([
    Promise.all(alive.map((child) => new Promise((resolve) => child.once('exit', resolve)))),
    wait(5000),
  ]);
  for (const child of alive) if (child.exitCode === null) child.kill('SIGKILL');
  spawnSync('docker', ['rm', '-f', pgName, redisName], { stdio: 'ignore' });
}
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    void cleanup().finally(() => process.exit(130));
  });

async function catalogChecksum(pgPort) {
  const client = new pg.Client({
    host: '127.0.0.1',
    port: Number(pgPort),
    user: 'postgres',
    password: adminPassword,
    database: 'catalog_db',
  });
  await client.connect();
  try {
    const tables = [
      'branch',
      'service_category',
      'service',
      'service_price',
      'resource_type',
      'resource',
      'service_resource_requirement',
      'catalog_planning_day',
    ];
    const parts = [];
    for (const table of tables)
      parts.push(
        (
          await client.query(
            `SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) AS m FROM ${table} t`,
          )
        ).rows[0].m,
      );
    return parts.join(':');
  } finally {
    await client.end();
  }
}

try {
  docker([
    'run',
    '-d',
    '--rm',
    '--name',
    pgName,
    '-e',
    'POSTGRES_PASSWORD',
    '-p',
    '127.0.0.1::5432',
    'postgres:16-alpine',
  ]);
  docker(['run', '-d', '--rm', '--name', redisName, '-p', '127.0.0.1::6379', 'redis:7-alpine']);
  // Probe over TCP: the image's first-init server listens on the socket only, then restarts.
  for (let i = 0; ; i++) {
    const probe = spawnSync(
      'docker',
      ['exec', pgName, 'psql', '-h', '127.0.0.1', '-U', 'postgres', '-c', 'SELECT 1'],
      {
        encoding: 'utf8',
        env: { ...process.env, PGPASSWORD: adminPassword },
      },
    );
    if (probe.status === 0) break;
    if (i > 120) throw new Error('PostgreSQL startup timeout');
    await wait(500);
  }
  // Provision with docker/postgres-init.sh (six DBs, *_app runtime roles, REVOKE PUBLIC CONNECT).
  // Migrations then run as the container superuser; spa_admin only exists so the script applies.
  docker(
    ['exec', '-i', pgName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'],
    'CREATE ROLE spa_admin NOLOGIN;',
  );
  docker(
    ['exec', '-i', '-e', 'POSTGRES_USER=postgres', '-e', 'POSTGRES_DB=postgres', pgName, 'sh'],
    readFileSync(`${root}/docker/postgres-init.sh`, 'utf8'),
  );
  const pgPort = docker(['port', pgName, '5432/tcp']).split(':').at(-1);
  const redisPort = docker(['port', redisName, '6379/tcp']).split(':').at(-1);
  const ports = Object.fromEntries(
    await Promise.all(SERVICES.map(async (s) => [s, await freePort()])),
  );
  const url = (s) => `http://127.0.0.1:${ports[s]}`;
  const shared = {
    ...process.env,
    DB_HOST: '127.0.0.1',
    DB_PORT: pgPort,
    DB_MIGRATION_USER: 'postgres',
    DB_MIGRATION_PASSWORD: adminPassword,
    REDIS_HOST: '127.0.0.1',
    REDIS_PORT: redisPort,
    JWT_SECRET: randomBytes(32).toString('hex'),
    INTERNAL_TOKEN: randomBytes(32).toString('hex'),
    IDENTITY_URL: url('identity'),
    CATALOG_URL: url('catalog'),
    WORKFORCE_URL: url('workforce'),
    MOCK_DEPENDENCIES: 'false',
  };
  const envOf = (s) => ({
    ...shared,
    DB_NAME: `${s}_db`,
    DB_USER: `${s}_app`,
    DB_PASSWORD: `${s}_local`,
    PORT: String(ports[s]),
  });
  const typeorm = `${root}/services/catalog-service/node_modules/typeorm/cli.js`;
  for (const s of SERVICES)
    run(
      s,
      [
        typeorm,
        'migration:run',
        '-d',
        'dist/infrastructure/database/data-source.js',
        '--transaction',
        'each',
      ],
      envOf(s),
    );
  run('identity', ['dist/infrastructure/database/seed.js'], {
    ...envOf('identity'),
    ALLOW_DEMO_SEED: 'true',
  });
  const seedEnv = { ...envOf('catalog'), ALLOW_DEMO_SEED: 'true', SEED_NOW: NOW };
  run('catalog', ['dist/infrastructure/database/seed.js'], seedEnv);
  const firstSeed = await catalogChecksum(pgPort);
  run('catalog', ['dist/infrastructure/database/seed.js'], seedEnv);
  if ((await catalogChecksum(pgPort)) !== firstSeed)
    throw new Error('Seed catalog không idempotent: dữ liệu đổi sau lần chạy thứ hai');
  console.log('catalog seed deterministic: second run left every catalog table unchanged');

  let crashed = null;
  for (const s of SERVICES) {
    const child = spawn(process.execPath, ['dist/main.js'], {
      cwd: `${root}/services/${s}-service`,
      env: envOf(s),
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    child.once('exit', (code) => {
      if (!cleaned) crashed ??= `${s} exited with code ${code}`;
    });
    children.push(child);
  }
  for (const s of SERVICES)
    for (let i = 0; ; i++) {
      if (crashed) throw new Error(crashed);
      const ok = await fetch(`${url(s)}/health`, { signal: AbortSignal.timeout(2000) }).then(
        (r) => r.ok,
        () => false,
      );
      if (ok) break;
      if (i > 120) throw new Error(`${s} did not become healthy`);
      await wait(500);
    }
  const result = spawnSync(process.execPath, ['--test', 'test/stack.test.cjs'], {
    cwd: `${root}/services/catalog-service`,
    stdio: 'inherit',
    timeout: TEST_TIMEOUT_MS,
    env: {
      ...process.env,
      STACK_NOW: NOW,
      IDENTITY_URL: url('identity'),
      CATALOG_URL: url('catalog'),
      WORKFORCE_URL: url('workforce'),
      BOOKING_URL: url('booking'),
      INTERNAL_TOKEN: shared.INTERNAL_TOKEN,
      DB_HOST: '127.0.0.1',
      DB_PORT: pgPort,
      DB_INSPECT_PASSWORD: adminPassword,
    },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await cleanup();
}
