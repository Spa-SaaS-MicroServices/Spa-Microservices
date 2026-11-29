import type { QueryRunner } from 'typeorm';
import { InitialNotification1794896533968 } from './migrations/1794896533968-InitialNotification';
import { PlatformNotices1795948800001 } from './migrations/1795948800001-PlatformNotices';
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
  await new InitialNotification1794896533968().up(preview);
  await new PlatformNotices1795948800001().up(preview);
})().catch(() => {
  console.error('Không thể tạo SQL preview');
  process.exitCode = 1;
});
