// T-M2-D6 (#13): real identity + catalog + workforce + booking on disposable PostgreSQL/Redis.
// Uses each service's own build, migrations and seeds; never touches the demo volume.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const suffix = randomBytes(5).toString('hex');
const pg = `spa-stack-pg-${suffix}`;
const redis = `spa-stack-redis-${suffix}`;
const adminPassword = randomBytes(24).toString('hex');
const children = [];
const SERVICES = ['identity', 'catalog', 'workforce', 'booking'];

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
  });
  if (result.status !== 0)
    throw new Error(`${service} ${args.join(' ')} failed:\n${result.stdout}\n${result.stderr}`);
}

try {
  docker([
    'run',
    '-d',
    '--rm',
    '--name',
    pg,
    '-e',
    'POSTGRES_PASSWORD',
    '-p',
    '127.0.0.1::5432',
    'postgres:16-alpine',
  ]);
  docker(['run', '-d', '--rm', '--name', redis, '-p', '127.0.0.1::6379', 'redis:7-alpine']);
  for (let i = 0; ; i++) {
    if (spawnSync('docker', ['exec', pg, 'pg_isready', '-U', 'postgres']).status === 0) {
      const probe = spawnSync(
        'docker',
        ['exec', '-i', pg, 'psql', '-U', 'postgres', '-c', 'SELECT 1'],
        { encoding: 'utf8' },
      );
      if (probe.status === 0) break;
    }
    if (i > 80) throw new Error('PostgreSQL startup timeout');
    await wait(500);
  }
  // Real provisioning (docker/postgres-init.sh): six DBs, *_app runtime roles, REVOKE PUBLIC.
  docker(
    ['exec', '-i', pg, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'],
    'CREATE ROLE spa_admin NOLOGIN;',
  );
  docker(
    ['exec', '-i', '-e', 'POSTGRES_USER=postgres', '-e', 'POSTGRES_DB=postgres', pg, 'sh'],
    readFileSync(`${root}/docker/postgres-init.sh`, 'utf8'),
  );
  const pgPort = docker(['port', pg, '5432/tcp']).split(':').at(-1);
  const redisPort = docker(['port', redis, '6379/tcp']).split(':').at(-1);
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
  run('catalog', ['dist/infrastructure/database/seed.js'], {
    ...envOf('catalog'),
    ALLOW_DEMO_SEED: 'true',
  });
  for (const s of SERVICES) {
    const child = spawn(process.execPath, ['dist/main.js'], {
      cwd: `${root}/services/${s}-service`,
      env: envOf(s),
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    children.push(child);
  }
  for (const s of SERVICES)
    for (let i = 0; ; i++) {
      const ok = await fetch(`${url(s)}/health`).then(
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
    env: {
      ...process.env,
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
  process.exitCode = result.status ?? 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  for (const child of children) child.kill('SIGTERM');
  await wait(500);
  spawnSync('docker', ['rm', '-f', pg, redis], { stdio: 'ignore' });
}
