import type { QueryRunner } from 'typeorm';
import { InitialIdentity1794787200000 } from './migrations/1794787200000-InitialIdentity';
import { PlatformAdministration1795948800000 } from './migrations/1795948800000-PlatformAdministration';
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
void (async () => {
  await new InitialIdentity1794787200000().up(preview);
  await new PlatformAdministration1795948800000().up(preview);
})().catch(() => {
  console.error('Không thể tạo SQL preview');
  process.exitCode = 1;
});
