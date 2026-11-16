import { spawnSync } from 'node:child_process';
const pnpm = process.env.npm_execpath;
function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
run(process.execPath, [
  '--test',
  'scripts/scaffold.test.mjs',
  'scripts/web-session.test.mjs',
  'scripts/boundaries.test.mjs',
]);
if (!pnpm) throw new Error('Chạy qua pnpm test để gọi test từng package');
run(process.execPath, [pnpm, '-r', '--if-present', 'test']);
