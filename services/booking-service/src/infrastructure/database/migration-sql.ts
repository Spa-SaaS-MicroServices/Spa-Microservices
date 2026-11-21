import type { QueryRunner } from 'typeorm';
import { InitialBooking1794933404773 } from './migrations/1794933404773-InitialBooking';

// Xem trước SQL của migration khởi tạo, không cần kết nối hay credential (pnpm db:sql).
// Kiểm tra btree_gist trả về "installed" để preview đi tiếp; khi apply thật, migration tự kiểm.
const preview = new Proxy(
  {},
  {
    get(_target, key) {
      if (key === 'query')
        return async (sql: string) => {
          console.log(`${sql.trim()};`);
          return [{ installed: true }];
        };
      throw new Error(`SQL preview chưa hỗ trợ QueryRunner.${String(key)}`);
    },
  },
) as QueryRunner;
void new InitialBooking1794933404773().up(preview).catch(() => {
  console.error('Không thể tạo SQL preview');
  process.exitCode = 1;
});
