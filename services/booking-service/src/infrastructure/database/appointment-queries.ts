import type { EntityManager } from 'typeorm';
import type { AppointmentLookup, DbContext, Page, Pagination } from '../../application/ports';
import type { AppointmentSnapshot } from '../../domain/model';

/** Ownership is resolved from the immutable workforce snapshot of the item's current day. */
export const STAFF_OWNERSHIP = `EXISTS (
  SELECT 1 FROM planning_snapshot ps, jsonb_array_elements(ps.workforce_data->'staff') s
  WHERE ps.tenant_id = i.tenant_id AND ps.branch_id = a.branch_id
    AND ps.local_date = (i.start_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
    AND s->>'id' = i.staff_id::text AND s->>'userId' = $USER::text
)`;

export const APPOINTMENT_SELECT = `SELECT a.*, (
  SELECT COALESCE(jsonb_agg(to_jsonb(i) || jsonb_build_object('resource_ids', (
    SELECT COALESCE(jsonb_agg(r.resource_id ORDER BY r.resource_id), '[]'::jsonb)
    FROM appointment_item_resource r WHERE r.tenant_id = i.tenant_id AND r.appointment_item_id = i.id
  )) ORDER BY i.start_at, i.id), '[]'::jsonb)
  FROM appointment_item i WHERE i.tenant_id = a.tenant_id AND i.appointment_id = a.id
) AS items FROM appointment a`;

// Raw pg numeric and JSON date values are converted explicitly; no persistence record escapes.
export function toAppointment(row: Record<string, any>): AppointmentSnapshot {
  return {
    id: row.id,
    code: row.code,
    tenantId: row.tenant_id,
    branchId: row.branch_id,
    customerId: row.customer_id,
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    customerEmail: row.customer_email,
    startAt: new Date(row.start_at),
    endAt: new Date(row.end_at),
    status: row.status,
    depositMode: 'NONE',
    depositAmount: 0,
    taxRate: Number(row.tax_rate),
    note: row.note,
    bookedBy: row.booked_by,
    version: row.version,
    cancellation: row.cancellation_cause
      ? { cause: row.cancellation_cause, reason: row.cancel_reason, cancelledBy: row.cancelled_by }
      : null,
    items: row.items.map((i: Record<string, any>) => ({
      id: i.id,
      serviceId: i.service_id,
      serviceName: i.service_name,
      staffId: i.staff_id,
      staffName: i.staff_name,
      unitPrice: Number(i.unit_price),
      serviceCommissionRate:
        i.service_commission_rate === null ? null : Number(i.service_commission_rate),
      staffCommissionRate:
        i.staff_commission_rate === null ? null : Number(i.staff_commission_rate),
      startAt: new Date(i.start_at),
      endAt: new Date(i.end_at),
      status: i.status,
      version: i.version,
      resourceIds: i.resource_ids,
    })),
  };
}

export function scopeFilter(context: DbContext, args: unknown[]): string[] {
  const bind = (value: unknown) => {
    args.push(value);
    return `$${args.length}`;
  };
  const filters = [context.tenantId ? `a.tenant_id = ${bind(context.tenantId)}` : 'TRUE'];
  if (context.role === 'CUSTOMER') filters.push(`a.customer_id = ${bind(context.customerId)}`);
  return filters;
}

export async function loadAppointment(
  manager: EntityManager,
  context: DbContext,
  lookup: AppointmentLookup,
  lock = false,
): Promise<AppointmentSnapshot | null> {
  const args: unknown[] = [];
  const filters = scopeFilter(context, args);
  const bind = (value: unknown) => {
    args.push(value);
    return `$${args.length}`;
  };
  if (lookup.appointmentId) filters.push(`a.id = ${bind(lookup.appointmentId)}`);
  if (lookup.branchId) filters.push(`a.branch_id = ${bind(lookup.branchId)}`);
  if (lookup.itemId || lookup.staffUserId) {
    const item = lookup.itemId ? `i.id = ${bind(lookup.itemId)}` : 'TRUE';
    const owner = lookup.staffUserId
      ? STAFF_OWNERSHIP.replace('$USER', bind(lookup.staffUserId))
      : 'TRUE';
    filters.push(
      `EXISTS (SELECT 1 FROM appointment_item i WHERE i.tenant_id = a.tenant_id AND i.appointment_id = a.id AND ${item} AND ${owner})`,
    );
  }
  const [row] = await manager.query(
    `${APPOINTMENT_SELECT} WHERE ${filters.join(' AND ')}${lock ? ' FOR UPDATE OF a' : ''}`,
    args,
  );
  return row ? toAppointment(row) : null;
}

/** One statement gives a stable total even when the requested page has no rows. */
export async function queryPage<T>(
  manager: EntityManager,
  sql: string,
  args: unknown[],
  page: Pagination,
  order: string,
  map: (row: any) => T,
): Promise<Page<T>> {
  const limit = args.length + 1;
  const [row] = await manager.query(
    `WITH filtered AS (${sql}), paged AS (
    SELECT * FROM filtered ORDER BY ${order} LIMIT $${limit} OFFSET $${limit + 1}
  ) SELECT (SELECT count(*)::int FROM filtered) AS total,
    COALESCE((SELECT jsonb_agg(to_jsonb(paged) ORDER BY ${order}) FROM paged), '[]'::jsonb) AS items`,
    [...args, page.pageSize, (page.page - 1) * page.pageSize],
  );
  return { page: page.page, pageSize: page.pageSize, total: row.total, items: row.items.map(map) };
}
