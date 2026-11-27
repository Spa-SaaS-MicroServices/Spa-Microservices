import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import type {
  DbContext,
  OccupancyQuery,
  OccupancyStore,
  OccupancyTransaction,
} from '../../application/ports';
import { fail } from '../../domain/errors';
import {
  dayLocks,
  type OccupancyDraft,
  type OccupancyKind,
  type OccupancyRow,
} from '../../domain/occupancy';
import { vnDateOf, vnDayRange, type LocalDate } from '../../domain/time';

/** Không gian khóa advisory 2 khóa int4 của booking (không chồng với khóa 1 khóa bigint). */
export const DAY_LOCK_NAMESPACE = 4104;
export const OVERLAP_CONSTRAINT = 'occupancy_no_overlap';

interface RawOccupancy {
  id: string;
  kind: OccupancyKind;
  subject_id: string;
  branch_id: string;
  start_at: Date;
  end_at: Date;
  hold_id: string | null;
  item_id: string | null;
  expires_at: Date | null;
  released_at: Date | null;
}

const toRow = (raw: RawOccupancy): OccupancyRow => ({
  id: raw.id,
  kind: raw.kind,
  subjectId: raw.subject_id,
  branchId: raw.branch_id,
  startAt: new Date(raw.start_at),
  endAt: new Date(raw.end_at),
  holdId: raw.hold_id,
  itemId: raw.item_id,
  expiresAt: raw.expires_at ? new Date(raw.expires_at) : null,
  releasedAt: raw.released_at ? new Date(raw.released_at) : null,
});

const rangeLiteral = (date: LocalDate) => {
  const { startAt, endAt } = vnDayRange(date);
  return `[${startAt.toISOString()},${endAt.toISOString()})`;
};

/** Ngày VN mà một khoảng [start,end) chiếm (lịch luôn nằm trong giờ mở cửa của một ngày). */
const datesOf = (startAt: Date, endAt: Date): LocalDate[] => [
  ...new Set([vnDateOf(startAt), vnDateOf(new Date(endAt.getTime() - 1))]),
];

function isOverlap(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) return false;
  const driver = error.driverError as { code?: string; constraint?: string };
  return driver.code === '23P01' && driver.constraint === OVERLAP_CONSTRAINT;
}

/**
 * Giao dịch occupancy trên PostgreSQL. Isolation READ COMMITTED (mặc định) là bắt buộc: mỗi
 * câu lệnh sau khi lấy khóa ngày thấy dữ liệu đã commit mới nhất; REPEATABLE READ sẽ giữ
 * snapshot từ trước khóa. Không gọi HTTP bên trong giao dịch này.
 */
export class PgOccupancyTransaction implements OccupancyTransaction {
  protected prepared: ReadonlySet<LocalDate> | null = null;

  constructor(
    protected readonly manager: EntityManager,
    readonly tenantId: string,
  ) {}

  async now(): Promise<Date> {
    // now() is the transaction start, which can precede a long advisory/row-lock wait.
    const [row] = await this.manager.query('SELECT clock_timestamp() AS now');
    return new Date(row.now);
  }

  async prepareDays(dates: readonly LocalDate[]) {
    if (this.prepared) throw new Error('prepareDays chỉ được gọi một lần mỗi giao dịch');
    const locks = dayLocks(this.tenantId, dates);
    if (!locks.length) throw new Error('Cần ít nhất một ngày để khóa');
    for (const lock of locks)
      await this.manager.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2))', [
        DAY_LOCK_NAMESPACE,
        `${lock.tenantId}:${lock.date}`,
      ]);
    this.prepared = new Set(locks.map((lock) => lock.date));
    // Hold hết hạn không còn chiếm chỗ kể cả khi job dọn dẹp chưa chạy (BR09).
    return { releasedExpired: await this.expireDays(locks.map((lock) => lock.date)) };
  }

  /** Chỉ nhả hạn trong những ngày đã khóa; có thể gọi lại khi thời gian tiếp tục trôi. */
  protected async expireDays(dates: readonly LocalDate[]): Promise<number> {
    this.assertPrepared(dates);
    const [released] = await this.manager.query(
      `UPDATE occupancy SET released_at = statement_timestamp(), updated_at = statement_timestamp(), version = version + 1
       WHERE tenant_id = $1 AND released_at IS NULL AND expires_at IS NOT NULL AND expires_at <= statement_timestamp()
         AND tstzrange(start_at, end_at, '[)') && ANY($2::tstzrange[])
       RETURNING id`,
      [this.tenantId, [...new Set(dates)].map(rangeLiteral)],
    );
    return released.length;
  }

  async blocking(query: OccupancyQuery): Promise<OccupancyRow[]> {
    const rows: RawOccupancy[] = await this.manager.query(
      `SELECT id, kind, subject_id, branch_id, start_at, end_at, hold_id, item_id, expires_at, released_at
       FROM occupancy
       WHERE tenant_id = $1 AND released_at IS NULL AND (expires_at IS NULL OR expires_at > statement_timestamp())
         AND tstzrange(start_at, end_at, '[)') && tstzrange($2::timestamptz, $3::timestamptz, '[)')
         AND ((kind = 'STAFF' AND subject_id = ANY($4::uuid[]))
           OR (kind = 'RESOURCE' AND subject_id = ANY($5::uuid[])))
       ORDER BY start_at, id`,
      [
        this.tenantId,
        query.range.startAt.toISOString(),
        query.range.endAt.toISOString(),
        [...query.staffIds],
        [...query.resourceIds],
      ],
    );
    return rows.map(toRow);
  }

  protected assertPrepared(dates: readonly LocalDate[]) {
    if (!this.prepared || dates.some((date) => !this.prepared!.has(date)))
      throw new Error('Phải khóa ngày (prepareDays) trước khi ghi hoặc nhả occupancy');
  }

  async insert(drafts: readonly OccupancyDraft[]): Promise<string[]> {
    if (!drafts.length) return [];
    const dates = drafts.flatMap((draft) => datesOf(draft.startAt, draft.endAt));
    this.assertPrepared(dates);
    // Một hold có thể hết hạn sau prepareDays nhưng trước blocking(). Lần nhả này loại mọi
    // dòng vừa hết hạn mà planner đã bỏ qua, trước khi EXCLUDE kiểm các dòng chưa nhả.
    await this.expireDays(dates);
    const column = <T>(pick: (draft: OccupancyDraft) => T) => drafts.map(pick);
    try {
      const rows: { id: string }[] = await this.manager.query(
        `INSERT INTO occupancy (tenant_id, kind, subject_id, branch_id, start_at, end_at, hold_id, item_id, expires_at)
         SELECT $1, d.kind, d.subject_id, d.branch_id, d.start_at, d.end_at, d.hold_id, d.item_id, d.expires_at
         FROM unnest($2::varchar[], $3::uuid[], $4::uuid[], $5::timestamptz[], $6::timestamptz[],
                     $7::uuid[], $8::uuid[], $9::timestamptz[])
           AS d(kind, subject_id, branch_id, start_at, end_at, hold_id, item_id, expires_at)
         RETURNING id`,
        [
          this.tenantId,
          column((d) => d.kind),
          column((d) => d.subjectId),
          column((d) => d.branchId),
          column((d) => d.startAt.toISOString()),
          column((d) => d.endAt.toISOString()),
          column((d) => d.holdId),
          column((d) => d.itemId),
          column((d) => d.expiresAt?.toISOString() ?? null),
        ],
      );
      return rows.map((row) => row.id);
    } catch (error) {
      // EXCLUDE là lớp chặn cuối: hai giao dịch không thể cùng giữ một KTV/tài nguyên.
      if (isOverlap(error)) fail(409, 'SLOT_TAKEN', 'Khung giờ không còn trống');
      throw error;
    }
  }

  async release(owner: { holdId: string } | { itemIds: readonly string[] }): Promise<number> {
    if (!this.prepared) throw new Error('Phải khóa ngày (prepareDays) trước khi nhả occupancy');
    const holdId = 'holdId' in owner ? owner.holdId : null;
    const itemIds = 'itemIds' in owner ? [...owner.itemIds] : [];
    const [rows] = (await this.manager.query(
      `UPDATE occupancy SET released_at = statement_timestamp(), updated_at = statement_timestamp(), version = version + 1
       WHERE tenant_id = $1 AND released_at IS NULL AND (hold_id = $2::uuid OR item_id = ANY($3::uuid[]))
       RETURNING start_at, end_at`,
      [this.tenantId, holdId, itemIds],
    )) as [{ start_at: Date; end_at: Date }[], number];
    // Nhả ngoài ngày đã khóa vi phạm thứ tự khóa: ném lỗi để rollback toàn bộ giao dịch.
    this.assertPrepared(
      rows.flatMap((row) => datesOf(new Date(row.start_at), new Date(row.end_at))),
    );
    return rows.length;
  }
}

/** set_config(..., true) = SET LOCAL qua tham số: context không rò sang connection pool. */
export async function setDbContext(manager: EntityManager, context: DbContext): Promise<void> {
  await manager.query(
    `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true),
            set_config('app.role', $3, true), set_config('app.customer_id', $4, true)`,
    [context.tenantId, context.userId ?? '', context.role ?? '', context.customerId ?? ''],
  );
}

export class TypeormOccupancyStore implements OccupancyStore {
  constructor(private readonly source: DataSource) {}

  async transaction<T>(
    context: DbContext,
    work: (tx: OccupancyTransaction) => Promise<T>,
  ): Promise<T> {
    return this.source.transaction(async (manager) => {
      await setDbContext(manager, context);
      return work(new PgOccupancyTransaction(manager, context.tenantId));
    });
  }
}
