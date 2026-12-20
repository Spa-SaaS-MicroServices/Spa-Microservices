import type { QueryRunner } from 'typeorm';
import { InitialCatalog1794873600000 } from './migrations/1794873600000-InitialCatalog';
import { UniqueCatalogNames1797760327266 } from './migrations/1797760327266-UniqueCatalogNames';
// Offline preview of every catalog migration in order. No connection or credentials needed.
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
const migrations = [new InitialCatalog1794873600000(), new UniqueCatalogNames1797760327266()];
void (async () => {
  for (const migration of migrations) {
    console.log(`-- ${migration.constructor.name}`);
    await migration.up(preview);
  }
})().catch(() => {
  console.error('Không thể tạo SQL preview');
  process.exitCode = 1;
});
