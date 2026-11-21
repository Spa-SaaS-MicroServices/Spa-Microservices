import { initialWorkforceSql } from './migrations/1795233616353-InitialWorkforce';

console.log(['BEGIN;', ...initialWorkforceSql.map((sql) => sql.trim()), 'COMMIT;'].join('\n\n'));
