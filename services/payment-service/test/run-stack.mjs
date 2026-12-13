// T-M5-D6 (#34): booking → payment/notification on the real stack (6 services from their own
// build, migrations and seeds) over disposable PostgreSQL/Redis and a scripted local SMTP server.
// Mirrors services/catalog-service/test/run-stack.mjs; never touches the demo volume.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const { fakeSmtp } = createRequire(import.meta.url)(
  `${root}/services/notification-service/test/support.cjs`,
);
const suffix = randomBytes(5).toString('hex');
const pgName = `spa-checkout-pg-${suffix}`;
const redisName = `spa-checkout-redis-${suffix}`;
const adminPassword = randomBytes(24).toString('hex');
const SERVICES = ['identity', 'catalog', 'workforce', 'booking', 'payment', 'notification'];
const TEST_TIMEOUT_MS = 15 * 60_000;
const HEALTH_ATTEMPTS = 120;
const POLL_MS = 500;
// Fast email ticks keep the test short; production default is 5 s.
const DISPATCH_INTERVAL_MS = 500;
const children = [];
// One instant for seed and tests, so both compute the same business day (Asia/Ho_Chi_Minh).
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

/**
 * The test runs in a child process; it drives the SMTP outage through this loopback control API.
 * The harness therefore must not block its event loop (the test is spawned asynchronously).
 */
function smtpControl(smtp) {
  const actions = {
    'POST /stop': () => smtp.stop(),
    'POST /start': () => smtp.start(),
    'POST /accept': () => (smtp.state.behaviour = 'accept'),
    'POST /hang': () => (smtp.state.behaviour = 'hang-after-data'),
    // Message-ID is <email_request.id@domain>: tests match their own emails, not a global count.
    'GET /received': () =>
      smtp.state.received.map((raw) => /^message-id:\s*<([^@>]+)@/im.exec(raw)?.[1] ?? null),
  };
  return createHttpServer(async (req, res) => {
    const action = actions[`${req.method} ${req.url}`];
    if (!action) return res.writeHead(404).end();
    try {
      const value = await action();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ value: value ?? null }));
    } catch (error) {
      res.writeHead(500).end(error.message);
    }
  });
}

let smtp = null;
let control = null;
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
  // A paused Redis cannot be removed cleanly on every engine: unpause first, ignore errors.
  spawnSync('docker', ['unpause', redisName], { stdio: 'ignore' });
  spawnSync('docker', ['rm', '-f', pgName, redisName], { stdio: 'ignore' });
  control?.close();
  await smtp?.close();
}
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    void cleanup().finally(() => process.exit(130));
  });

async function startInfrastructure() {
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
      { encoding: 'utf8', env: { ...process.env, PGPASSWORD: adminPassword } },
    );
    if (probe.status === 0) break;
    if (i > HEALTH_ATTEMPTS) throw new Error('PostgreSQL startup timeout');
    await wait(POLL_MS);
  }
  // Provision with docker/postgres-init.sh (six DBs, *_app runtime roles, REVOKE PUBLIC CONNECT).
  docker(
    ['exec', '-i', pgName, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'],
    'CREATE ROLE spa_admin NOLOGIN;',
  );
  docker(
    ['exec', '-i', '-e', 'POSTGRES_USER=postgres', '-e', 'POSTGRES_DB=postgres', pgName, 'sh'],
    readFileSync(`${root}/docker/postgres-init.sh`, 'utf8'),
  );
  return {
    pgPort: docker(['port', pgName, '5432/tcp']).split(':').at(-1),
    redisPort: docker(['port', redisName, '6379/tcp']).split(':').at(-1),
  };
}

function migrateAndSeed(envOf) {
  const typeorm = `${root}/services/payment-service/node_modules/typeorm/cli.js`;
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
    SEED_NOW: NOW,
  });
}

async function startServices(envOf, url) {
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
      const healthy = await fetch(`${url(s)}/health`, { signal: AbortSignal.timeout(2000) }).then(
        (r) => r.ok,
        () => false,
      );
      if (healthy) break;
      if (i > HEALTH_ATTEMPTS) throw new Error(`${s} did not become healthy`);
      await wait(POLL_MS);
    }
}

function runTests(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--test', 'test/stack.test.cjs'], {
      cwd: `${root}/services/payment-service`,
      stdio: 'inherit',
      env,
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), TEST_TIMEOUT_MS);
    child.once('error', reject);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code ?? 1);
    });
  });
}

try {
  smtp = await fakeSmtp();
  const controlPort = await freePort();
  control = smtpControl(smtp);
  await new Promise((resolve) => control.listen(controlPort, '127.0.0.1', resolve));
  const { pgPort, redisPort } = await startInfrastructure();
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
    MAIL_MODE: 'smtp',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(smtp.port),
    SMTP_SECURE: 'false',
    MAIL_FROM_ADDRESS: 'no-reply@spa.test',
    NOTIFICATION_DISPATCH_INTERVAL_MS: String(DISPATCH_INTERVAL_MS),
  };
  const envOf = (s) => ({
    ...shared,
    DB_NAME: `${s}_db`,
    DB_USER: `${s}_app`,
    DB_PASSWORD: `${s}_local`,
    PORT: String(ports[s]),
  });
  migrateAndSeed(envOf);
  await startServices(envOf, url);
  process.exitCode = await runTests({
    ...process.env,
    STACK_NOW: NOW,
    IDENTITY_URL: url('identity'),
    CATALOG_URL: url('catalog'),
    WORKFORCE_URL: url('workforce'),
    BOOKING_URL: url('booking'),
    PAYMENT_URL: url('payment'),
    NOTIFICATION_URL: url('notification'),
    SMTP_CONTROL_URL: `http://127.0.0.1:${controlPort}`,
    REDIS_CONTAINER: redisName,
    DB_HOST: '127.0.0.1',
    DB_PORT: pgPort,
    DB_INSPECT_PASSWORD: adminPassword,
  });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await cleanup();
}
