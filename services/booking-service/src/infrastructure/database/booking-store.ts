import type { DataSource, EntityManager } from 'typeorm';
import type {
  AuditEntry,
  AppointmentList,
  AppointmentLookup,
  AssignedItem,
  BookingStore,
  BookingTransaction,
  CustomerSnapshot,
  DbContext,
  HistoryDraft,
  IdempotencyRequest,
  LockedHold,
  Outcome,
  OutboxEvent,
  Page,
  Pagination,
} from '../../application/ports';
import type { CustomerQuery } from '../../domain/customer';
import { fail } from '../../domain/errors';
import { HOLD_TTL_MINUTES } from '../../domain/hold';
import type { AppointmentSnapshot, HistoryEntry, HoldItem, HoldSnapshot } from '../../domain/model';
import type { PlanningDay } from '../../domain/planning';
import { toIsoUtc, vnDateOf, type Interval, type LocalDate } from '../../domain/time';
import {
  catalogPlanningToContract,
  staffPlanningToContract,
} from '../dependencies/contract-mappers';
import { PgOccupancyTransaction, setDbContext } from './occupancy-store';
import {
  APPOINTMENT_SELECT,
  STAFF_OWNERSHIP,
  loadAppointment,
  queryPage,
  scopeFilter,
  toAppointment,
} from './appointment-queries';

/** contracts README: retention 24h cho idempotency_record. */
const IDEMPOTENCY_TTL = '24 hours';
const HOLD_COLUMNS = `id, tenant_id, customer_id, branch_id, local_date::text AS local_date, start_at,
  end_at, expires_at, consumed_at, planned_items, catalog_revision, workforce_revision, tax_rate`;

interface RawHoldItem {
  id: string;
  serviceId: string;
  serviceName: string;
  staffId: string;
  staffName: string;
  resourceIds: string[];
  unitPrice: number;
  serviceCommissionRate: number | null;
  staffCommissionRate: number | null;
  startAt: string;
  endAt: string;
}

interface RawHold {
  id: string;
  tenant_id: string;
  customer_id: string;
  branch_id: string;
  local_date: string;
  start_at: Date;
  end_at: Date;
  expires_at: Date;
  consumed_at: Date | null;
  planned_items: RawHoldItem[];
  catalog_revision: number;
  workforce_revision: number;
  tax_rate: string;
  holds_occupancy?: boolean;
}

/** planned_items: snapshot bất biến giá/rate/KTV/tài nguyên của từng item (architecture §3). */
const holdItemToJson = (item: HoldItem): RawHoldItem => ({
  id: item.id,
  serviceId: item.serviceId,
  serviceName: item.serviceName,
  staffId: item.staffId,
  staffName: item.staffName,
  resourceIds: [...item.resourceIds],
  unitPrice: item.unitPrice,
  serviceCommissionRate: item.serviceCommissionRate,
  staffCommissionRate: item.staffCommissionRate,
  startAt: toIsoUtc(item.startAt),
  endAt: toIsoUtc(item.endAt),
});

const toHold = (row: RawHold): HoldSnapshot => ({
  id: row.id,
  tenantId: row.tenant_id,
  customerId: row.customer_id,
  branchId: row.branch_id,
  date: row.local_date,
  startAt: new Date(row.start_at),
  endAt: new Date(row.end_at),
  expiresAt: new Date(row.expires_at),
  consumedAt: row.consumed_at ? new Date(row.consumed_at) : null,
  catalogRevision: row.catalog_revision,
  workforceRevision: row.workforce_revision,
  taxRate: Number(row.tax_rate),
  items: row.planned_items.map((item) => ({
    ...item,
    resourceIds: [...item.resourceIds],
    startAt: new Date(item.startAt),
    endAt: new Date(item.endAt),
  })),
});

/**
 * Giao dịch nghiệp vụ booking: kế thừa authority occupancy của D1 (khóa ngày, nhả hold hết
 * hạn, EXCLUDE → SLOT_TAKEN) và ghi các bảng còn lại trong CÙNG transaction. Mọi câu lệnh
 * đều có tenant_id tường minh dù RLS đã lọc (repository không dựa riêng vào RLS).
 */
class PgBookingTransaction extends PgOccupancyTransaction implements BookingTransaction {
  constructor(manager: EntityManager, tenantId: string) {
    super(manager, tenantId);
  }

  async idempotent<T>(
    request: IdempotencyRequest,
    work: () => Promise<Outcome<T>>,
  ): Promise<Outcome<T>> {
    const identity = [request.actorId, request.operation, request.key];
    // Khóa thử không chờ: hai request trùng key đồng thời → request sau nhận 409 ngay.
    const [lock] = await this.manager.query(
      'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired',
      [JSON.stringify(identity)],
    );
    if (!lock.acquired) fail(409, 'REQUEST_IN_PROGRESS', 'Yêu cầu đang được xử lý, vui lòng chờ');
    const [record] = await this.manager.query(
      `SELECT id, request_hash, state, response_status, response_body, expires_at > now() AS live
       FROM idempotency_record WHERE actor_id = $1 AND operation = $2 AND key = $3 FOR UPDATE`,
      identity,
    );
    if (record?.live) {
      if (record.request_hash !== request.hash)
        fail(409, 'IDEMPOTENCY_CONFLICT', 'Mã yêu cầu đã được dùng cho nội dung khác');
      if (record.state !== 'DONE') fail(409, 'REQUEST_IN_PROGRESS', 'Yêu cầu đang được xử lý');
      return { status: record.response_status, body: record.response_body as T };
    }
    if (record)
      await this.manager.query(
        `UPDATE idempotency_record SET request_hash = $2, state = 'PENDING', response_status = NULL,
           response_body = NULL, expires_at = now() + interval '${IDEMPOTENCY_TTL}' WHERE id = $1`,
        [record.id, request.hash],
      );
    else
      await this.manager.query(
        `INSERT INTO idempotency_record (actor_id, operation, key, request_hash, state, expires_at)
         VALUES ($1, $2, $3, $4, 'PENDING', now() + interval '${IDEMPOTENCY_TTL}')`,
        [...identity, request.hash],
      );
    const outcome = await work();
    await this.manager.query(
      `UPDATE idempotency_record SET state = 'DONE', response_status = $4, response_body = $5::jsonb
       WHERE actor_id = $1 AND operation = $2 AND key = $3`,
      [...identity, outcome.status, JSON.stringify(outcome.body ?? null)],
    );
    return outcome;
  }

  async savePlanningSnapshot(day: PlanningDay): Promise<void> {
    this.assertPrepared([day.date]);
    await this.manager.query(
      `INSERT INTO planning_snapshot (tenant_id, branch_id, local_date, catalog_revision,
         workforce_revision, catalog_data, workforce_data)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb) ON CONFLICT DO NOTHING`,
      [
        this.tenantId,
        day.branchId,
        day.date,
        day.catalog.revision,
        day.workforce.revision,
        JSON.stringify(catalogPlanningToContract(day.catalog)),
        JSON.stringify(staffPlanningToContract(day.workforce)),
      ],
    );
    const [stored] = await this.manager.query(
      `SELECT catalog_revision, workforce_revision FROM planning_snapshot
       WHERE tenant_id = $1 AND branch_id = $2 AND local_date = $3`,
      [this.tenantId, day.branchId, day.date],
    );
    // ADR04: ngày đã publish bất biến; revision khác bản đã dùng là lỗi phía phụ thuộc.
    if (
      !stored ||
      stored.catalog_revision !== day.catalog.revision ||
      stored.workforce_revision !== day.workforce.revision
    )
      fail(
        503,
        'DEPENDENCY_UNAVAILABLE',
        'Snapshot lập lịch đã công bố không còn khớp bản đã dùng',
      );
  }

  async insertHold(hold: HoldSnapshot): Promise<void> {
    this.assertPrepared([hold.date]);
    await this.manager.query(
      `INSERT INTO slot_hold (id, tenant_id, customer_id, branch_id, local_date, start_at, end_at,
         expires_at, planned_items, catalog_revision, workforce_revision, tax_rate, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $13)`,
      [
        hold.id,
        this.tenantId,
        hold.customerId,
        hold.branchId,
        hold.date,
        hold.startAt.toISOString(),
        hold.endAt.toISOString(),
        hold.expiresAt.toISOString(),
        JSON.stringify(hold.items.map(holdItemToJson)),
        hold.catalogRevision,
        hold.workforceRevision,
        hold.taxRate,
        // TTL begins after the day lock, rather than at the transaction's earlier start.
        new Date(hold.expiresAt.getTime() - HOLD_TTL_MINUTES * 60_000).toISOString(),
      ],
    );
  }

  async lockHold(holdId: string): Promise<LockedHold | null> {
    if (!this.prepared) throw new Error('Phải khóa ngày (prepareDays) trước khi khóa hold');
    const [row]: RawHold[] = await this.manager.query(
      `SELECT ${HOLD_COLUMNS}, EXISTS(
         SELECT 1 FROM occupancy o
         WHERE o.tenant_id = slot_hold.tenant_id AND o.hold_id = slot_hold.id AND o.released_at IS NULL
       ) AS holds_occupancy
       FROM slot_hold WHERE tenant_id = $1 AND id = $2 FOR UPDATE OF slot_hold`,
      [this.tenantId, holdId],
    );
    if (!row) return null;
    const hold = toHold(row);
    // Ngày của hold phải nằm trong các ngày đã khóa (thứ tự khóa ngày → hold cố định).
    this.assertPrepared([hold.date]);
    return { ...hold, holdsOccupancy: row.holds_occupancy === true };
  }

  async consumeHold(holdId: string): Promise<void> {
    const [rows] = (await this.manager.query(
      `UPDATE slot_hold SET consumed_at = statement_timestamp(), updated_at = statement_timestamp(), version = version + 1
       WHERE tenant_id = $1 AND id = $2 AND consumed_at IS NULL
         AND expires_at > statement_timestamp() RETURNING id`,
      [this.tenantId, holdId],
    )) as [{ id: string }[], number];
    if (rows.length !== 1)
      fail(
        409,
        'SLOT_HOLD_EXPIRED',
        'Giữ chỗ đã hết hạn hoặc đã được sử dụng, vui lòng chọn lại giờ',
      );
  }

  async nextAppointmentSequence(date: LocalDate): Promise<number> {
    this.assertPrepared([date]);
    const [row] = await this.manager.query(
      `SELECT COALESCE(MAX(substring(code FROM 14)::int), 0) + 1 AS next
       FROM appointment WHERE tenant_id = $1 AND code LIKE $2`,
      [this.tenantId, `APT-${date.replace(/-/g, '')}-%`],
    );
    return Number(row.next);
  }

  async branchCustomer(branchId: string, customerId: string): Promise<CustomerSnapshot | null> {
    const [row] = await this.manager.query(
      `SELECT customer_id, customer_name, customer_phone, customer_email FROM appointment
       WHERE tenant_id = $1 AND branch_id = $2 AND customer_id = $3
       ORDER BY created_at DESC, id DESC LIMIT 1`,
      [this.tenantId, branchId, customerId],
    );
    return row
      ? {
          id: row.customer_id,
          fullName: row.customer_name,
          phone: row.customer_phone,
          email: row.customer_email,
        }
      : null;
  }

  async insertAppointment(appointment: AppointmentSnapshot): Promise<void> {
    await this.manager.query(
      `INSERT INTO appointment (id, tenant_id, branch_id, customer_id, customer_name, customer_phone,
         customer_email, code, start_at, end_at, status, booked_by, note, tax_rate)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        appointment.id,
        this.tenantId,
        appointment.branchId,
        appointment.customerId,
        appointment.customerName,
        appointment.customerPhone,
        appointment.customerEmail,
        appointment.code,
        appointment.startAt.toISOString(),
        appointment.endAt.toISOString(),
        appointment.status,
        appointment.bookedBy,
        appointment.note,
        appointment.taxRate,
      ],
    );
    for (const item of appointment.items) {
      await this.manager.query(
        `INSERT INTO appointment_item (id, tenant_id, appointment_id, service_id, service_name,
           staff_id, staff_name, unit_price, service_commission_rate, staff_commission_rate,
           start_at, end_at, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          item.id,
          this.tenantId,
          appointment.id,
          item.serviceId,
          item.serviceName,
          item.staffId,
          item.staffName,
          item.unitPrice,
          item.serviceCommissionRate,
          item.staffCommissionRate,
          item.startAt.toISOString(),
          item.endAt.toISOString(),
          item.status,
        ],
      );
      if (item.resourceIds.length)
        await this.manager.query(
          `INSERT INTO appointment_item_resource (tenant_id, appointment_item_id, resource_id)
           SELECT $1, $2, resource_id FROM unnest($3::uuid[]) AS r(resource_id)`,
          [this.tenantId, item.id, [...item.resourceIds]],
        );
    }
  }

  async lockAppointment(appointmentId: string): Promise<AppointmentSnapshot | null> {
    if (!this.prepared) throw new Error('Phải khóa ngày trước khi khóa lịch');
    return loadAppointment(this.manager, { tenantId: this.tenantId }, { appointmentId }, true);
  }

  async staffOwnsItem(itemId: string, userId: string): Promise<boolean> {
    const [row] = await this.manager.query(
      `SELECT EXISTS (
      SELECT 1 FROM appointment_item i JOIN appointment a ON a.tenant_id = i.tenant_id AND a.id = i.appointment_id
      WHERE i.tenant_id = $1 AND i.id = $2 AND ${STAFF_OWNERSHIP.replace('$USER', '$3')}
    ) AS owned`,
      [this.tenantId, itemId, userId],
    );
    return row.owned;
  }

  async updateAppointment(
    appointment: AppointmentSnapshot,
    previousVersion: number,
  ): Promise<void> {
    this.assertPrepared([vnDateOf(appointment.startAt)]);
    const [rows] = await this.manager.query(
      `UPDATE appointment SET status = $3, start_at = $4, end_at = $5,
      cancellation_cause = $6, cancel_reason = $7, cancelled_by = $8, version = $9, updated_at = statement_timestamp()
      WHERE tenant_id = $1 AND id = $2 AND version = $10 RETURNING id`,
      [
        this.tenantId,
        appointment.id,
        appointment.status,
        appointment.startAt.toISOString(),
        appointment.endAt.toISOString(),
        appointment.cancellation?.cause ?? null,
        appointment.cancellation?.reason ?? null,
        appointment.cancellation?.cancelledBy ?? null,
        appointment.version,
        previousVersion,
      ],
    );
    if (rows.length !== 1) throw new Error('Lịch hẹn đã thay đổi ngoài khóa');
    for (const item of appointment.items) {
      await this.manager.query(
        `UPDATE appointment_item SET status = $4, staff_id = $5, staff_name = $6,
        staff_commission_rate = $7, start_at = $8, end_at = $9, version = $10, updated_at = statement_timestamp()
        WHERE tenant_id = $1 AND appointment_id = $2 AND id = $3`,
        [
          this.tenantId,
          appointment.id,
          item.id,
          item.status,
          item.staffId,
          item.staffName,
          item.staffCommissionRate,
          item.startAt.toISOString(),
          item.endAt.toISOString(),
          item.version,
        ],
      );
      // Preserve the same resources on status-only mutations, including terminal items.
      const [existing] = await this.manager.query(
        `SELECT COALESCE(array_agg(resource_id ORDER BY resource_id), '{}'::uuid[]) AS ids
        FROM appointment_item_resource WHERE tenant_id = $1 AND appointment_item_id = $2`,
        [this.tenantId, item.id],
      );
      if (JSON.stringify(existing.ids) !== JSON.stringify([...item.resourceIds].sort())) {
        await this.manager.query(
          'DELETE FROM appointment_item_resource WHERE tenant_id = $1 AND appointment_item_id = $2',
          [this.tenantId, item.id],
        );
        if (item.resourceIds.length)
          await this.manager.query(
            `INSERT INTO appointment_item_resource (tenant_id, appointment_item_id, resource_id)
          SELECT $1, $2, r FROM unnest($3::uuid[]) r`,
            [this.tenantId, item.id, [...item.resourceIds]],
          );
      }
    }
  }

  async appendHistory(entry: HistoryDraft): Promise<void> {
    await this.manager.query(
      `INSERT INTO appointment_status_history (tenant_id, appointment_id, from_status, to_status,
         change_kind, actor_id, reason, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, statement_timestamp())`,
      [
        this.tenantId,
        entry.appointmentId,
        entry.fromStatus,
        entry.toStatus,
        entry.kind,
        entry.actorId,
        entry.reason,
      ],
    );
  }

  async appendOutbox(event: OutboxEvent): Promise<void> {
    if (event.tenantId !== this.tenantId) throw new Error('Outbox phải cùng tenant giao dịch');
    await this.manager.query(
      `INSERT INTO outbox_event (tenant_id, event_id, event_type, aggregate_id, aggregate_version,
         occurred_at, request_id, payload, destinations)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb)`,
      [
        this.tenantId,
        event.eventId,
        event.type,
        event.aggregateId,
        event.aggregateVersion,
        event.occurredAt.toISOString(),
        event.requestId,
        JSON.stringify(event.payload),
        JSON.stringify(event.destinations),
      ],
    );
  }

  async appendAudit(entry: AuditEntry): Promise<void> {
    await this.manager.query(
      `INSERT INTO audit_log (tenant_id, actor_id, action, entity_type, entity_id, before_data,
         after_data, reason, request_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, statement_timestamp())`,
      [
        this.tenantId,
        entry.actorId,
        entry.action,
        entry.entityType,
        entry.entityId,
        entry.before === null ? null : JSON.stringify(entry.before),
        entry.after === null ? null : JSON.stringify(entry.after),
        entry.reason,
        entry.requestId,
      ],
    );
  }
}

/** Store nghiệp vụ trên PostgreSQL bằng runtime role booking_app (NOBYPASSRLS). */
export class TypeormBookingStore implements BookingStore {
  constructor(private readonly source: DataSource) {}

  transaction<T>(context: DbContext, work: (tx: BookingTransaction) => Promise<T>): Promise<T> {
    // READ COMMITTED (mặc định): mỗi câu lệnh sau khóa ngày thấy dữ liệu đã commit mới nhất.
    return this.source.transaction(async (manager) => {
      await setDbContext(manager, context);
      return work(new PgBookingTransaction(manager, context.tenantId));
    });
  }

  customerHold(customerId: string, holdId: string): Promise<HoldSnapshot | null> {
    return this.source.transaction(async (manager) => {
      // Chưa biết tenant: chỉ đặt app.customer_id, RLS chỉ cho thấy hold của chính khách.
      await setDbContext(manager, { tenantId: '', customerId, role: 'CUSTOMER' });
      const [row]: RawHold[] = await manager.query(
        `SELECT ${HOLD_COLUMNS} FROM slot_hold WHERE id = $1 AND customer_id = $2`,
        [holdId, customerId],
      );
      return row ? toHold(row) : null;
    });
  }

  async storedOutcome(request: IdempotencyRequest): Promise<Outcome<unknown> | null> {
    const [record] = await this.source.query(
      `SELECT request_hash, state, response_status, response_body FROM idempotency_record
       WHERE actor_id = $1 AND operation = $2 AND key = $3 AND expires_at > now()`,
      [request.actorId, request.operation, request.key],
    );
    if (!record) return null;
    if (record.request_hash !== request.hash)
      fail(409, 'IDEMPOTENCY_CONFLICT', 'Mã yêu cầu đã được dùng cho nội dung khác');
    return record.state === 'DONE'
      ? { status: record.response_status, body: record.response_body }
      : null;
  }

  private read<T>(context: DbContext, work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.source.transaction(async (manager) => {
      await setDbContext(manager, context);
      return work(manager);
    });
  }

  appointment(context: DbContext, lookup: AppointmentLookup): Promise<AppointmentSnapshot | null> {
    return this.read(context, (manager) => loadAppointment(manager, context, lookup));
  }

  appointments(context: DbContext, query: AppointmentList): Promise<Page<AppointmentSnapshot>> {
    return this.read(context, (manager) => {
      const args: unknown[] = [];
      const filters = scopeFilter(context, args);
      if (query.branchId) {
        args.push(query.branchId);
        filters.push(`a.branch_id = $${args.length}`);
      }
      if (query.range) {
        args.push(query.range.startAt.toISOString(), query.range.endAt.toISOString());
        filters.push(`a.start_at >= $${args.length - 1} AND a.start_at < $${args.length}`);
      }
      return queryPage(
        manager,
        `${APPOINTMENT_SELECT} WHERE ${filters.join(' AND ')}`,
        args,
        query,
        'created_at, id',
        toAppointment,
      );
    });
  }

  history(
    context: DbContext,
    appointmentId: string,
    page: Pagination,
  ): Promise<Page<HistoryEntry>> {
    return this.read(context, (manager) =>
      queryPage(
        manager,
        'SELECT * FROM appointment_status_history WHERE tenant_id = $1 AND appointment_id = $2',
        [context.tenantId, appointmentId],
        page,
        'created_at, id',
        (row) => ({
          id: row.id,
          appointmentId: row.appointment_id,
          kind: row.change_kind,
          fromStatus: row.from_status,
          toStatus: row.to_status,
          actorId: row.actor_id,
          reason: row.reason,
          createdAt: new Date(row.created_at),
        }),
      ),
    );
  }

  assignedItems(
    context: DbContext,
    userId: string,
    query: Pagination & { readonly range: Interval },
  ): Promise<Page<AssignedItem>> {
    return this.read(context, (manager) =>
      queryPage(
        manager,
        `SELECT i.id, i.created_at, a.id AS appointment_id FROM appointment_item i
      JOIN appointment a ON a.tenant_id = i.tenant_id AND a.id = i.appointment_id
      WHERE i.tenant_id = $1 AND i.start_at >= $2 AND i.start_at < $3 AND ${STAFF_OWNERSHIP.replace('$USER', '$4')}`,
        [
          context.tenantId,
          query.range.startAt.toISOString(),
          query.range.endAt.toISOString(),
          userId,
        ],
        query,
        'created_at, id',
        (row) => row,
      ).then(async (page) => ({
        ...page,
        items: await Promise.all(
          page.items.map(async (row) => {
            const appointment = (await loadAppointment(manager, context, {
              appointmentId: row.appointment_id,
            }))!;
            return { appointment, item: appointment.items.find((item) => item.id === row.id)! };
          }),
        ),
      })),
    );
  }

  searchBranchCustomers(
    context: DbContext,
    query: Pagination & { readonly branchId: string; readonly query: CustomerQuery },
  ): Promise<Page<CustomerSnapshot>> {
    const value =
      query.query.kind === 'PHONE'
        ? query.query.phone
        : `%${query.query.name.replace(/[\\%_]/g, '\\$&')}%`;
    // Query shape comes from a closed union; all search values remain SQL parameters.
    const match =
      query.query.kind === 'PHONE' ? 'customer_phone = $3' : "customer_name ILIKE $3 ESCAPE '\\'";
    return this.read(context, (manager) =>
      queryPage(
        manager,
        `SELECT * FROM (
      SELECT DISTINCT ON (customer_id) customer_id AS id, customer_name, customer_phone, created_at
      FROM appointment WHERE tenant_id = $1 AND branch_id = $2 AND ${match}
      ORDER BY customer_id, created_at DESC, appointment.id DESC
    ) customers`,
        [context.tenantId, query.branchId, value],
        query,
        'created_at, id',
        (row) => ({
          id: row.id,
          fullName: row.customer_name,
          phone: row.customer_phone,
          email: null,
        }),
      ),
    );
  }
}
