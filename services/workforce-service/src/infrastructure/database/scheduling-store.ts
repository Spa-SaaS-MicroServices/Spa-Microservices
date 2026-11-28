import { createHash } from 'node:crypto';
import type { DataSource, EntityManager } from 'typeorm';
import type { CommissionStore } from '../../application/commission-service';
import type {
  AuditEntry,
  DatePage,
  Mutation,
  PageInput,
  SchedulingStore,
  SchedulingTransaction,
  Scope,
} from '../../application/scheduling-ports';
import {
  dayPublished,
  fail,
  notFound,
  type Planning,
  type PlanningStaff,
  type PublishedDay,
  type Shift,
  type ShiftInput,
  type Staff,
  type StaffInput,
} from '../../domain/scheduling';
import { PostgresCommissionRecords } from './commission-records';
import { insertAudit, queryPage, scopedTransaction } from './transaction';

type StaffRow = Omit<Staff, 'commissionRate'> & { commissionRate: string | number | null };
type ShiftRow = Omit<Shift, 'startAt' | 'endAt'> & { startAt: string | Date; endAt: string | Date };
type PlanningRow = Omit<PublishedDay, 'publishedAt'> & { publishedAt: string | Date; id: string };
type ReplayRow<T> = {
  request_hash: string;
  state: string;
  response_body: T;
  response_status: number;
};

const staffColumns = `
  id, tenant_id AS "tenantId", user_id AS "userId", branch_id AS "branchId", full_name AS "fullName",
  phone, service_ids AS "serviceIds", commission_rate AS "commissionRate", is_active AS "isActive"`;
const shiftColumns = `
  s.id, s.staff_id AS "staffId", s.branch_id AS "branchId", s.local_date::text AS date,
  s.start_at AS "startAt", s.end_at AS "endAt"`;
const planningColumns = `
  id, branch_id AS "branchId", local_date::text AS date, revision, published_at AS "publishedAt"`;

function staffDto(row: StaffRow): Staff {
  const { id, tenantId, userId, branchId, fullName, phone, serviceIds, commissionRate, isActive } =
    row;
  return {
    id,
    tenantId,
    userId,
    branchId,
    fullName,
    phone,
    serviceIds,
    isActive,
    commissionRate: commissionRate === null ? null : Number(commissionRate),
  };
}

function shiftDto(row: ShiftRow): Shift {
  const { id, staffId, branchId, date, startAt, endAt } = row;
  return {
    id,
    staffId,
    branchId,
    date,
    startAt: new Date(startAt).toISOString(),
    endAt: new Date(endAt).toISOString(),
  };
}

function planningDto({ branchId, date, revision, publishedAt }: PlanningRow): PublishedDay {
  return { branchId, date, revision, publishedAt: new Date(publishedAt).toISOString() };
}

function sqlState(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : null;
}

function requestIdentity(request: Mutation) {
  return [request.actorId, request.operation, request.key];
}

function requestHash(request: Mutation) {
  return createHash('sha256').update(JSON.stringify(request.input)).digest('hex');
}

export class PostgresSchedulingStore implements SchedulingStore, CommissionStore {
  constructor(private readonly source: DataSource) {}

  transaction<T>(
    scope: Scope,
    work: (tx: PostgresSchedulingTransaction) => Promise<T>,
  ): Promise<T> {
    return scopedTransaction(this.source, scope, (db) =>
      work(new PostgresSchedulingTransaction(db, scope)),
    );
  }
}

class PostgresSchedulingTransaction implements SchedulingTransaction {
  readonly commissions: PostgresCommissionRecords;

  constructor(
    private readonly db: EntityManager,
    private readonly scope: Scope,
  ) {
    this.commissions = new PostgresCommissionRecords(db, scope);
  }

  listStaff(home: string | null, activeOnly: boolean, page: PageInput) {
    return queryPage(
      this.db,
      `SELECT ${staffColumns}, created_at FROM staff_profile WHERE tenant_id = $1
        AND ($2::uuid IS NULL OR branch_id = $2) AND (NOT $3::boolean OR is_active)`,
      [this.scope.tenantId, home, activeOnly],
      page,
      staffDto,
    );
  }

  async staffById(id: string, home: string | null, lock = false) {
    const [row]: StaffRow[] = await this.db.query(
      `SELECT ${staffColumns} FROM staff_profile WHERE tenant_id = $1 AND id = $2
        AND ($3::uuid IS NULL OR branch_id = $3) ${lock ? 'FOR UPDATE' : ''}`,
      [this.scope.tenantId, id, home],
    );
    return row ? staffDto(row) : null;
  }

  async createStaff(input: StaffInput) {
    const [row]: StaffRow[] = await this.db.query(
      `INSERT INTO staff_profile (tenant_id, user_id, branch_id, full_name, phone, service_ids, commission_rate)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (tenant_id, user_id) DO NOTHING RETURNING ${staffColumns}`,
      [
        this.scope.tenantId,
        input.userId,
        input.branchId,
        input.fullName,
        input.phone,
        input.serviceIds,
        input.commissionRate,
      ],
    );
    if (!row) fail(409, 'CONFLICT', 'Tài khoản đã có hồ sơ nhân sự');
    return staffDto(row);
  }

  async updateStaff(id: string, input: StaffInput) {
    const [row]: StaffRow[] = await this.db.query(
      `WITH changed AS (
        UPDATE staff_profile SET full_name = $3, phone = $4, service_ids = $5, commission_rate = $6,
          updated_at = now(), version = version + 1 WHERE tenant_id = $1 AND id = $2
        RETURNING *)
        SELECT ${staffColumns} FROM changed`,
      [
        this.scope.tenantId,
        id,
        input.fullName,
        input.phone,
        input.serviceIds,
        input.commissionRate,
      ],
    );
    return row ? staffDto(row) : notFound();
  }

  async setStaffActive(id: string, active: boolean) {
    const [row]: StaffRow[] = await this.db.query(
      `WITH changed AS (
        UPDATE staff_profile SET is_active = $3, updated_at = now(), version = version + 1
        WHERE tenant_id = $1 AND id = $2 RETURNING *)
        SELECT ${staffColumns} FROM changed`,
      [this.scope.tenantId, id, active],
    );
    return row ? staffDto(row) : notFound();
  }

  listShifts(query: DatePage, branch: string | null, home: string | null, userId: string | null) {
    return queryPage(
      this.db,
      `SELECT ${shiftColumns}, s.created_at FROM work_shift s
        JOIN staff_profile p ON (p.tenant_id, p.id) = (s.tenant_id, s.staff_id)
        WHERE s.tenant_id = $1 AND s.local_date BETWEEN $2 AND $3
        AND ($4::uuid IS NULL OR s.branch_id = $4)
        AND ($5::uuid IS NULL OR p.branch_id = $5)
        AND ($6::uuid IS NULL OR p.user_id = $6)`,
      [this.scope.tenantId, query.from, query.to, branch, home, userId],
      query,
      shiftDto,
    );
  }

  async shiftById(id: string, home: string | null) {
    const [row]: ShiftRow[] = await this.db.query(
      `SELECT ${shiftColumns} FROM work_shift s
        JOIN staff_profile p ON (p.tenant_id, p.id) = (s.tenant_id, s.staff_id)
        WHERE s.tenant_id = $1 AND s.id = $2 AND ($3::uuid IS NULL OR p.branch_id = $3)`,
      [this.scope.tenantId, id, home],
    );
    return row ? shiftDto(row) : null;
  }

  async lockShift(id: string) {
    await this.lock('shift', id);
  }

  async lockDays(dates: readonly string[]) {
    for (const date of [...new Set(dates)].sort()) await this.lock('day', date);
  }

  private async lock(kind: 'shift' | 'day', id: string) {
    await this.db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `workforce:${kind}:${this.scope.tenantId}:${id}`,
    ]);
  }

  async shiftDayFrozen(input: ShiftInput) {
    const [row]: { frozen: boolean }[] = await this.db.query(
      `SELECT EXISTS (
        SELECT 1 FROM workforce_planning_day
        WHERE tenant_id = $1 AND local_date = $2
          AND (branch_id = $3 OR snapshot @> jsonb_build_object(
            'staff', jsonb_build_array(jsonb_build_object('id', $4::text))
          ))
      ) AS frozen`,
      [this.scope.tenantId, input.date, input.branchId, input.staffId],
    );
    return row.frozen;
  }

  async saveShift(input: ShiftInput, id?: string) {
    const params = [
      this.scope.tenantId,
      input.staffId,
      input.branchId,
      input.date,
      input.startAt,
      input.endAt,
    ];
    const change = id
      ? `UPDATE work_shift SET staff_id = $2, branch_id = $3, local_date = $4,
           start_at = $5, end_at = $6, updated_at = now(), version = version + 1
         WHERE tenant_id = $1 AND id = $7 RETURNING *`
      : `INSERT INTO work_shift (tenant_id, staff_id, branch_id, local_date, start_at, end_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`;
    try {
      const [row]: ShiftRow[] = await this.db.query(
        `WITH changed AS (${change}) SELECT ${shiftColumns} FROM changed s`,
        [...params, id ?? this.scope.userId],
      );
      return row ? shiftDto(row) : notFound();
    } catch (error) {
      if (sqlState(error) === '23P01') {
        fail(409, 'SHIFT_OVERLAP', 'Ca làm trùng giờ với ca khác của nhân viên');
      }
      throw error;
    }
  }

  async planning(date: string, branchId: string) {
    const [row]: { snapshot: Planning }[] = await this.db.query(
      `SELECT snapshot FROM workforce_planning_day
        WHERE tenant_id = $1 AND branch_id = $2 AND local_date = $3`,
      [this.scope.tenantId, branchId, date],
    );
    return row?.snapshot ?? null;
  }

  async planningStaff(date: string, branchId: string): Promise<PlanningStaff[]> {
    const rows: (ShiftRow &
      Pick<StaffRow, 'userId' | 'fullName' | 'serviceIds' | 'commissionRate'>)[] =
      await this.db.query(
        `SELECT ${shiftColumns}, p.user_id AS "userId", p.full_name AS "fullName",
          p.service_ids AS "serviceIds", p.commission_rate AS "commissionRate"
         FROM work_shift s JOIN staff_profile p ON (p.tenant_id, p.id) = (s.tenant_id, s.staff_id)
         WHERE s.tenant_id = $1 AND s.branch_id = $2 AND s.local_date = $3 AND p.is_active
         ORDER BY s.staff_id, s.start_at, s.id`,
        [this.scope.tenantId, branchId, date],
      );
    const byStaff = new Map<string, PlanningStaff>();
    for (const row of rows) {
      const { staffId, userId, fullName, serviceIds, commissionRate } = row;
      let staff = byStaff.get(staffId);
      if (!staff) {
        staff = {
          id: staffId,
          userId,
          fullName,
          serviceIds,
          shifts: [],
          commissionRate: commissionRate === null ? null : Number(commissionRate),
        };
        byStaff.set(staffId, staff);
      }
      const { startAt, endAt } = shiftDto(row);
      staff.shifts.push({ startAt, endAt });
    }
    return [...byStaff.values()];
  }

  async publish(snapshot: Planning) {
    const [row]: PlanningRow[] = await this.db.query(
      `INSERT INTO workforce_planning_day (tenant_id, branch_id, local_date, revision, snapshot)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (tenant_id, branch_id, local_date) DO NOTHING RETURNING ${planningColumns}`,
      [
        this.scope.tenantId,
        snapshot.branchId,
        snapshot.date,
        snapshot.revision,
        JSON.stringify(snapshot),
      ],
    );
    if (!row) dayPublished();
    return { id: row.id, ...planningDto(row) };
  }

  listPlanning(branchId: string, query: DatePage) {
    return queryPage(
      this.db,
      `SELECT ${planningColumns}, created_at FROM workforce_planning_day WHERE tenant_id = $1
        AND branch_id = $2 AND local_date BETWEEN $3 AND $4`,
      [this.scope.tenantId, branchId, query.from, query.to],
      query,
      planningDto,
    );
  }

  async replay<T>(request: Mutation) {
    const [row]: ReplayRow<T>[] = await this.db.query(
      `SELECT request_hash, state, response_body, response_status FROM idempotency_record
        WHERE actor_id = $1 AND operation = $2 AND key = $3 AND expires_at > clock_timestamp()`,
      requestIdentity(request),
    );
    if (!row) return null;
    if (row.request_hash !== requestHash(request)) {
      fail(409, 'IDEMPOTENCY_CONFLICT', 'Mã yêu cầu đã được dùng với nội dung khác');
    }
    if (row.state === 'PENDING') return inProgress();
    if (row.response_status !== request.status || row.response_body === null) {
      throw new Error('Kết quả yêu cầu đã lưu không hợp lệ');
    }
    return { body: row.response_body };
  }

  async once<T>(request: Mutation, action: () => Promise<T>) {
    const params = requestIdentity(request);
    const [lock]: { acquired: boolean }[] = await this.db.query(
      'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired',
      [`workforce:idempotency:${JSON.stringify(params)}`],
    );
    if (!lock.acquired) inProgress();
    const previous = await this.replay<T>(request);
    if (previous) return previous.body;
    const [claim]: { id: string }[] = await this.db.query(
      `INSERT INTO idempotency_record (actor_id, operation, key, request_hash, state, expires_at)
        VALUES ($1, $2, $3, $4, 'PENDING', clock_timestamp() + interval '24 hours')
        ON CONFLICT (actor_id, operation, key) DO UPDATE SET request_hash = EXCLUDED.request_hash,
          state = 'PENDING', response_status = NULL, response_body = NULL, expires_at = EXCLUDED.expires_at
        WHERE idempotency_record.expires_at <= clock_timestamp() RETURNING id`,
      [...params, requestHash(request)],
    );
    if (!claim) inProgress();
    const result = await action();
    await this.db.query(
      `UPDATE idempotency_record SET state = 'DONE', response_status = $2, response_body = $3 WHERE id = $1`,
      [claim.id, request.status, JSON.stringify(result)],
    );
    return result;
  }

  audit(entry: AuditEntry) {
    return insertAudit(this.db, this.scope, entry);
  }
}

function inProgress(): never {
  return fail(409, 'REQUEST_IN_PROGRESS', 'Yêu cầu đang được xử lý, vui lòng thử lại');
}
