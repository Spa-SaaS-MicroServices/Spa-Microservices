import { initialWorkforceSql } from './migrations/1795233616353-InitialWorkforce';
import { workforceIdempotencyExpirySql } from './migrations/1795236294859-WorkforceIdempotencyExpiry';

for (const migration of [initialWorkforceSql, workforceIdempotencyExpirySql]) {
  console.log(['BEGIN;', ...migration.map((sql) => sql.trim()), 'COMMIT;'].join('\n\n'));
}
