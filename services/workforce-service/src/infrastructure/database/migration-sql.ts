import { initialWorkforceSql } from './migrations/1795233616353-InitialWorkforce';
import { workforceIdempotencyExpirySql } from './migrations/1795236294859-WorkforceIdempotencyExpiry';
import { workforceCompletionInboxSql } from './migrations/1795237295486-WorkforceCompletionInbox';

for (const migration of [
  initialWorkforceSql,
  workforceIdempotencyExpirySql,
  workforceCompletionInboxSql,
]) {
  console.log(['BEGIN;', ...migration.map((sql) => sql.trim()), 'COMMIT;'].join('\n\n'));
}
