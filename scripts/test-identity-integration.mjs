import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const suffix = randomBytes(5).toString('hex');
const postgres = `spa-identity-pg-${suffix}`,
  redis = `spa-identity-redis-${suffix}`;
const password = randomBytes(24).toString('hex');
const children = [];
const network = `spa-identity-test-${suffix}`;
const imageIndex = process.argv.indexOf('--image');
const image = imageIndex >= 0 ? process.argv[imageIndex + 1] : null;
function docker(args, options = {}) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    env: { ...process.env, POSTGRES_PASSWORD: password },
    ...options,
  });
  if (result.status !== 0) throw new Error(result.stderr || 'Docker command failed');
  return result.stdout.trim();
}
try {
  docker(['network', 'create', network]);
  docker([
    'run',
    '-d',
    '--rm',
    '--network',
    network,
    '--network-alias',
    'pg',
    '--name',
    postgres,
    '-e',
    'POSTGRES_PASSWORD',
    '-e',
    'POSTGRES_DB=identity_integration_test',
    '-p',
    '127.0.0.1::5432',
    'postgres:16-alpine',
  ]);
  docker([
    'run',
    '-d',
    '--rm',
    '--network',
    network,
    '--network-alias',
    'redis',
    '--name',
    redis,
    '-p',
    '127.0.0.1::6379',
    'redis:7-alpine',
  ]);
  const pgPort = docker(['port', postgres, '5432/tcp']).split(':').at(-1);
  const redisPort = docker(['port', redis, '6379/tcp']).split(':').at(-1);
  let ready = false;
  for (let i = 0; i < 60; i++) {
    const probe = spawnSync('docker', ['exec', postgres, 'pg_isready', '-U', 'postgres'], {
      encoding: 'utf8',
    });
    if (probe.status === 0) {
      ready = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (!ready) throw new Error('PostgreSQL test startup timeout');
  const env = {
    ...process.env,
    DB_HOST: '127.0.0.1',
    DB_PORT: pgPort,
    DB_NAME: 'identity_integration_test',
    DB_USER: 'identity_app',
    DB_PASSWORD: password,
    DB_MIGRATION_USER: 'postgres',
    DB_MIGRATION_PASSWORD: password,
    REDIS_HOST: '127.0.0.1',
    REDIS_PORT: redisPort,
    JWT_SECRET: randomBytes(32).toString('hex'),
    INTERNAL_TOKEN: randomBytes(32).toString('hex'),
  };
  const command = image ? 'docker' : process.execPath;
  const testEnv = image
    ? { ...env, DB_HOST: 'pg', DB_PORT: '5432', REDIS_HOST: 'redis', REDIS_PORT: '6379' }
    : env;
  const environmentKeys = [
    'DB_HOST',
    'DB_PORT',
    'DB_NAME',
    'DB_USER',
    'DB_PASSWORD',
    'DB_MIGRATION_USER',
    'DB_MIGRATION_PASSWORD',
    'REDIS_HOST',
    'REDIS_PORT',
    'JWT_SECRET',
    'INTERNAL_TOKEN',
  ];
  const testArgs = image
    ? [
        'run',
        '--rm',
        '--network',
        network,
        ...environmentKeys.flatMap((key) => ['-e', key]),
        image,
        'node',
        '--test',
        'services/identity-service/test/integration.test.cjs',
      ]
    : ['--test', 'services/identity-service/test/integration.test.cjs'];
  const result = spawnSync(command, testArgs, { stdio: 'inherit', env: testEnv });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
  if (result.status === 0 && process.argv.includes('--serve')) {
    const start = (args, extra = {}) => {
      const child = spawn(process.execPath, args, { stdio: 'inherit', env: { ...env, ...extra } });
      children.push(child);
    };
    start(['services/identity-service/dist/main.js'], { PORT: '13101' });
    start(['apps/api-gateway/src/main.mjs'], {
      PORT: '13000',
      IDENTITY_URL: 'http://localhost:13101',
      CORS_ORIGINS: 'http://localhost:13173,http://localhost:13174',
    });
    for (const [web, port] of [
      ['web-admin', '13173'],
      ['web-client', '13174'],
    ])
      start(
        [
          `apps/${web}/node_modules/vite/bin/vite.js`,
          `apps/${web}`,
          '--host',
          '127.0.0.1',
          '--port',
          port,
        ],
        { VITE_API_BASE_URL: 'http://localhost:13000/api' },
      );
    console.log(
      'Disposable UI verification: admin http://localhost:13173 / client http://localhost:13174',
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
  for (const child of children) child.kill();
  // Names are unique to this invocation; only disposable test containers are removed.
  for (const name of [redis, postgres])
    spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
  spawnSync('docker', ['network', 'rm', network], { stdio: 'ignore' });
}
