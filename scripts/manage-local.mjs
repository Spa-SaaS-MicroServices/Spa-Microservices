import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const directory = join(root, '.local-stack');
const action = process.argv[2];
const actions = {
  start: ['up', '-d', '--no-build', '--wait'],
  stop: ['stop'],
  logs: ['logs', '-f', '--tail', '100'],
};
if (!actions[action]) throw new Error('Lệnh không hợp lệ: start, stop hoặc logs.');
if (!existsSync(join(directory, 'stack.env')) || !existsSync(join(directory, 'runtime.yaml'))) {
  console.error(
    'Máy này chưa được thiết lập. Mở Docker Desktop rồi chạy pnpm local:setup một lần.',
  );
  process.exit(1);
}
if (action === 'start' && !existsSync(join(directory, 'ready'))) {
  console.error(
    'Thiết lập chưa hoàn tất. Dùng pnpm logs kiểm tra; không tự chạy lại migration hoặc xóa dữ liệu.',
  );
  process.exit(1);
}
const result = spawnSync(
  'docker',
  [
    'compose',
    '--project-name',
    'spa-local',
    '--env-file',
    join(directory, 'stack.env'),
    '-f',
    'docker-compose.yml',
    '-f',
    join(directory, 'runtime.yaml'),
    ...actions[action],
  ],
  { cwd: root, stdio: 'inherit' },
);
if (result.error)
  console.error('Không gọi được Docker. Kiểm tra Docker Desktop đã cài và đang chạy.');
if (result.status !== 0) process.exit(result.status ?? 1);
if (action === 'start') console.log('Admin: http://localhost:5173\nKhách: http://localhost:5174');
