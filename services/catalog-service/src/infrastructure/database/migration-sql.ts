import type { QueryRunner } from 'typeorm';
import { InitialCatalog1794873600000 } from './migrations/1794873600000-InitialCatalog';
// Offline preview of this initial migration. No connection or credentials needed.
const preview = new Proxy(
  {},
  {
    get(_target, key) {
      if (key === 'query')
        return async (sql: string) => {
          console.log(`${sql.trim()};`);
          return [];
        };
      throw new Error(`SQL preview chưa hỗ trợ QueryRunner.${String(key)}`);
    },
  },
) as QueryRunner;
void new InitialCatalog1794873600000().up(preview).catch(() => {
  console.error('Không thể tạo SQL preview');
  process.exitCode = 1;
});
