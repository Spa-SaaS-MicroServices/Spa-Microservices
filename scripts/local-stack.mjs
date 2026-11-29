// Full local integration: six real services, gateway and two web apps on disposable infrastructure.
// Uses each service's own build, migrations and seeds; never touches the demo volume.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../services/catalog-service/package.json', import.meta.url));
const pg = require('pg');

const root = fileURLToPath(new URL('..', import.meta.url));
const suffix = randomBytes(5).toString('hex');
const pgName = `spa-stack-pg-${suffix}`;
const redisName = `spa-stack-redis-${suffix}`;
const adminPassword = randomBytes(24).toString('hex');
const SERVICES = ['identity', 'catalog', 'workforce', 'booking', 'payment', 'notification'];
const serve = process.argv.includes('--serve');
const servePorts = [
  Number(process.env.STACK_GATEWAY_PORT ?? 13000),
  Number(process.env.STACK_ADMIN_PORT ?? 13173),
  Number(process.env.STACK_CLIENT_PORT ?? 13174),
];
if (
  servePorts.some((p) => !Number.isInteger(p) || p < 1024 || p > 65535) ||
  new Set(servePorts).size !== 3
)
  throw new Error('Cổng stack phải là ba số nguyên khác nhau trong khoảng 1024–65535.');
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
  // Refuse to run acceptance against another process accidentally answering on these ports.
  if (serve) {
    for (const port of servePorts) {
      await new Promise((resolve, reject) => {
        const probe = createServer();
        probe.once('error', () =>
          reject(
            new Error(
              `Cổng ${port} đang được sử dụng. Dùng stack đang chạy hoặc dừng đúng runner trước khi khởi động lại.`,
            ),
          ),
        );
        probe.listen(port, '0.0.0.0', () => probe.close(resolve));
      });
    }
  }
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
  // Migrations use the separate NOSUPERUSER/NOBYPASSRLS spa_admin role.
  docker(
    ['exec', '-i', pgName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'],
    `CREATE ROLE spa_admin LOGIN PASSWORD '${adminPassword}' NOSUPERUSER NOBYPASSRLS;`,
  );
  docker(
    ['exec', '-i', '-e', 'POSTGRES_USER=postgres', '-e', 'POSTGRES_DB=postgres', pgName, 'sh'],
    readFileSync(`${root}/docker/postgres-init.sh`, 'utf8'),
  );
  for (const service of SERVICES) {
    docker(
      ['exec', '-i', pgName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'],
      `GRANT CONNECT, CREATE ON DATABASE ${service}_db TO spa_admin;`,
    );
    docker(
      [
        'exec',
        '-i',
        pgName,
        'psql',
        '-v',
        'ON_ERROR_STOP=1',
        '-U',
        'postgres',
        '-d',
        `${service}_db`,
      ],
      'GRANT USAGE, CREATE ON SCHEMA public TO spa_admin;',
    );
  }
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
    DB_MIGRATION_USER: 'spa_admin',
    DB_MIGRATION_PASSWORD: adminPassword,
    REDIS_HOST: '127.0.0.1',
    REDIS_PORT: redisPort,
    JWT_SECRET: randomBytes(32).toString('hex'),
    INTERNAL_TOKEN: randomBytes(32).toString('hex'),
    IDENTITY_URL: url('identity'),
    CATALOG_URL: url('catalog'),
    WORKFORCE_URL: url('workforce'),
    MOCK_DEPENDENCIES: 'false',
    MAIL_MODE: 'log',
    NOTIFICATION_DISPATCH_INTERVAL_MS: '200',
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
  const gatewayPort = serve ? servePorts[0] : await freePort();
  const webPorts = serve ? servePorts.slice(1) : [await freePort(), await freePort()];
  const gateway = `http://127.0.0.1:${gatewayPort}`;
  const gatewayChild = spawn(process.execPath, ['apps/api-gateway/src/main.mjs'], {
    cwd: root,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      ...shared,
      PORT: String(gatewayPort),
      ...Object.fromEntries(SERVICES.map((s) => [`${s.toUpperCase()}_URL`, url(s)])),
      CORS_ORIGINS: webPorts.map((p) => `http://localhost:${p}`).join(','),
    },
  });
  children.push(gatewayChild);
  for (const [i, web] of ['web-admin', 'web-client'].entries()) {
    children.push(
      spawn(
        process.execPath,
        [
          `apps/${web}/node_modules/vite/bin/vite.js`,
          `apps/${web}`,
          '--host',
          '127.0.0.1',
          '--port',
          String(webPorts[i]),
          '--strictPort',
        ],
        {
          cwd: root,
          stdio: ['ignore', 'inherit', 'inherit'],
          env: {
            ...process.env,
            VITE_API_BASE_URL: `${gateway}/api`,
            VITE_ADMIN_PORTAL_URL: `http://localhost:${webPorts[0]}`,
          },
        },
      ),
    );
  }
  for (const endpoint of [`${gateway}/health`, ...webPorts.map((p) => `http://127.0.0.1:${p}`)]) {
    for (let i = 0; ; i++) {
      if (
        await fetch(endpoint, { signal: AbortSignal.timeout(1000) }).then(
          (r) => r.ok,
          () => false,
        )
      )
        break;
      if (i > 120) throw new Error(`Startup timeout: ${endpoint}`);
      await wait(500);
    }
  }
  const result = spawnSync(process.execPath, ['--test', 'scripts/stack-acceptance.test.mjs'], {
    cwd: root,
    stdio: 'inherit',
    timeout: TEST_TIMEOUT_MS,
    env: {
      ...shared,
      STACK_GATEWAY: gateway,
      STACK_NOW: NOW,
      STACK_REDIS_CONTAINER: redisName,
      DB_INSPECT_PASSWORD: adminPassword,
      ...Object.fromEntries(SERVICES.map((s) => [`${s.toUpperCase()}_URL`, url(s)])),
    },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
  if (result.status === 0 && serve) {
    console.log(
      `STACK_READY admin http://localhost:${webPorts[0]} / client http://localhost:${webPorts[1]} / gateway ${gateway}`,
    );
    await new Promise((resolve) => {
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
    });
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await cleanup();
}
