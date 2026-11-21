import type { DataSource, EntityManager } from 'typeorm';
import type { AuditEntry, Page, PageInput } from '../../application/scheduling-ports';

interface DatabaseScope {
  tenantId: string | null;
  role: string;
  userId?: string;
}

export function scopedTransaction<T>(
  source: DataSource,
  scope: DatabaseScope,
  work: (db: EntityManager) => Promise<T>,
) {
  return source.transaction('READ COMMITTED', async (db) => {
    await db.query(
      `SELECT set_config('app.tenant_id', $1, true), set_config('app.role', $2, true),
        set_config('app.user_id', $3, true)`,
      [scope.tenantId ?? '', scope.role, scope.userId ?? ''],
    );
    return work(db);
  });
}

export async function insertAudit(db: EntityManager, scope: DatabaseScope, entry: AuditEntry) {
  await db.query(
    `INSERT INTO audit_log (tenant_id, actor_id, action, entity_type, entity_id, request_id, before_data, after_data, reason)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      scope.tenantId,
      scope.userId,
      entry.action,
      entry.entity,
      entry.entityId,
      entry.requestId,
      entry.before === null ? null : JSON.stringify(entry.before),
      JSON.stringify(entry.after),
      entry.reason ?? null,
    ],
  );
}

export async function queryPage<R, T>(
  db: EntityManager,
  // Only repositories supply a static fragment. All filters and window bounds are parameters.
  query: string,
  params: unknown[],
  input: PageInput,
  map: (row: R) => T,
): Promise<Page<T>> {
  const [row]: { items: R[]; total: number }[] = await db.query(
    `WITH matching AS (${query})
      SELECT (SELECT count(*)::integer FROM matching) AS total,
        COALESCE((SELECT jsonb_agg(paged ORDER BY paged.created_at, paged.id)
          FROM (SELECT * FROM matching ORDER BY created_at, id
            LIMIT $${params.length + 1} OFFSET $${params.length + 2}) paged), '[]') AS items`,
    [...params, input.pageSize, (input.page - 1) * input.pageSize],
  );
  return {
    page: input.page,
    pageSize: input.pageSize,
    total: row.total,
    items: row.items.map(map),
  };
}
