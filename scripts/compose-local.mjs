import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url));
const services = ['identity', 'catalog', 'workforce', 'booking', 'payment', 'notification'];
const local = process.argv.includes('--local');
const project = local ? 'spa-local' : `spa-verify-${randomBytes(4).toString('hex')}`;
const directory = local ? join(root, '.local-stack') : mkdtempSync(join(tmpdir(), 'spa-compose-'));
if (local) {
  if (existsSync(directory)) {
    console.error(
      'Thiết lập local đã tồn tại. Dùng pnpm start để bật lại; pnpm logs để kiểm tra lỗi. Không tự chạy lại migration hoặc seed trên dữ liệu cũ.',
    );
    process.exit(1);
  }
  mkdirSync(directory);
}
const envFile = join(directory, 'stack.env');
const override = join(directory, 'runtime.yaml');
const password = randomBytes(24).toString('hex');
const jwt = randomBytes(32).toString('hex'),
  internal = randomBytes(32).toString('hex');
writeFileSync(
  envFile,
  `POSTGRES_PASSWORD=${password}\nJWT_SECRET=${jwt}\nINTERNAL_TOKEN=${internal}\nMAIL_MODE=log\n`,
);
writeFileSync(
  override,
  `services:\n${services.map((s) => `  ${s}-service:\n    image: spa-integration-runtime:local\n    environment:\n      SERVICE: ${s}\n`).join('')}`,
);
const base = [
  'compose',
  '--project-name',
  project,
  '--env-file',
  envFile,
  '-f',
  'docker-compose.yml',
  '-f',
  override,
];
function run(command, args, extra = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ...extra },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args[0]} failed (${result.status})`);
}
function compose(args, env = {}) {
  run('docker', [...base, ...args], env);
}
// Fresh project and volumes only. Never migrate or reset an existing demo project.
if (local) {
  const existing = spawnSync(
    'docker',
    ['volume', 'ls', '--filter', `label=com.docker.compose.project=${project}`, '-q'],
    { encoding: 'utf8' },
  );
  if (existing.status !== 0 || existing.stdout.trim()) {
    throw new Error(
      'Không thể xác nhận project local trống. Giữ nguyên dữ liệu; kiểm tra Docker và volume spa-local trước khi thiết lập.',
    );
  }
}
console.log(`Disposable integration project: ${project}`);
console.log(`Management configuration: ${directory}`);
run('docker', [
  'build',
  '-f',
  'docker/service.Dockerfile',
  '--build-arg',
  'SERVICE=identity',
  '-t',
  'spa-integration-runtime:local',
  '.',
]);
compose(['build', 'api-gateway', 'web-admin', 'web-client']);
compose(['up', '-d', '--wait', 'postgres', 'redis']);
for (const s of services) {
  compose([
    'run',
    '--rm',
    '--no-deps',
    `${s}-service`,
    'node',
    `services/${s}-service/dist/infrastructure/database/migration-sql.js`,
  ]);
  compose(
    [
      'run',
      '--rm',
      '--no-deps',
      '-e',
      'DB_MIGRATION_USER=spa_admin',
      '-e',
      'DB_MIGRATION_PASSWORD',
      `${s}-service`,
      'node',
      `services/${s}-service/node_modules/typeorm/cli.js`,
      'migration:run',
      '-d',
      `services/${s}-service/dist/infrastructure/database/data-source.js`,
      '--transaction',
      'each',
    ],
    { DB_MIGRATION_PASSWORD: password },
  );
}
const now = new Date().toISOString();
for (const s of ['identity', 'catalog'])
  compose(
    [
      'run',
      '--rm',
      '--no-deps',
      '-e',
      'DB_MIGRATION_USER=spa_admin',
      '-e',
      'DB_MIGRATION_PASSWORD',
      '-e',
      'ALLOW_DEMO_SEED=true',
      '-e',
      `SEED_NOW=${now}`,
      `${s}-service`,
      'node',
      `services/${s}-service/dist/infrastructure/database/seed.js`,
    ],
    { DB_MIGRATION_PASSWORD: password },
  );
compose(['up', '-d', '--no-build', '--wait']);
const redis = spawnSync('docker', [...base, 'ps', '-q', 'redis'], {
  cwd: root,
  encoding: 'utf8',
}).stdout.trim();
run(process.execPath, ['--test', 'scripts/stack-acceptance.test.mjs'], {
  STACK_GATEWAY: 'http://127.0.0.1:3000',
  STACK_NOW: now,
  STACK_REDIS_CONTAINER: redis,
  DB_HOST: '127.0.0.1',
  DB_PORT: '55432',
  DB_INSPECT_USER: 'spa_admin',
  DB_INSPECT_PASSWORD: password,
  REDIS_HOST: '127.0.0.1',
  REDIS_PORT: '56379',
});
writeFileSync(
  join(directory, 'commands.txt'),
  `docker ${base.map((x) => (x.includes(' ') ? JSON.stringify(x) : x)).join(' ')} ps\n`,
);
if (local) writeFileSync(join(directory, 'ready'), 'spa-local\n');
console.log(
  `COMPOSE_READY admin http://localhost:5173 / client http://localhost:5174\nProject: ${project}\nLocal management command: ${join(directory, 'commands.txt')}`,
);
