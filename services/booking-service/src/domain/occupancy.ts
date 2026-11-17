import type { Interval, LocalDate } from './time';

/**
 * Occupancy là authority duy nhất về chiếm chỗ cho CẢ hold và appointment item (BR09).
 * Mỗi dòng có đúng một chủ: hold (có expiresAt) hoặc item (không hết hạn).
 * KTV bị chiếm theo toàn tenant (mọi branch); tài nguyên theo ID của chính nó.
 */
export const OCCUPANCY_KINDS = ['STAFF', 'RESOURCE'] as const;
export type OccupancyKind = (typeof OCCUPANCY_KINDS)[number];

export type OccupancyOwner =
  | { readonly holdId: string; readonly itemId: null; readonly expiresAt: Date }
  | { readonly holdId: null; readonly itemId: string; readonly expiresAt: null };

export interface OccupancyDraft extends Interval {
  readonly kind: OccupancyKind;
  readonly subjectId: string;
  readonly branchId: string;
  readonly holdId: string | null;
  readonly itemId: string | null;
  readonly expiresAt: Date | null;
}

export interface OccupancyRow extends OccupancyDraft {
  readonly id: string;
  readonly releasedAt: Date | null;
}

/** Khoảng bận đưa vào planner. */
export interface Busy extends Interval {
  readonly kind: OccupancyKind;
  readonly subjectId: string;
}

/**
 * Dòng còn chặn chỗ tại `now`: chưa nhả và (không có hạn hoặc chưa tới hạn).
 * Hold tới đúng expiresAt là hết hạn, không còn chiếm chỗ dù worker dọn dẹp chưa chạy.
 */
export function isBlocking(
  row: Pick<OccupancyRow, 'expiresAt' | 'releasedAt'>,
  now: Date,
): boolean {
  return (
    row.releasedAt === null && (row.expiresAt === null || row.expiresAt.getTime() > now.getTime())
  );
}

export interface BusyExclusion {
  /** Lúc consume: bỏ qua chỗ của chính hold đang xác nhận (không bỏ hold người khác). */
  readonly holdId?: string;
  /** Lúc đổi lịch: bỏ qua chỗ của chính các item đang được đổi. */
  readonly itemIds?: readonly string[];
}

export function busyFrom(
  rows: readonly OccupancyRow[],
  now: Date,
  exclude: BusyExclusion = {},
): Busy[] {
  const items = new Set(exclude.itemIds ?? []);
  return rows
    .filter((row) => isBlocking(row, now))
    .filter((row) => !(exclude.holdId && row.holdId === exclude.holdId))
    .filter((row) => !(row.itemId && items.has(row.itemId)))
    .map(({ kind, subjectId, startAt, endAt }) => ({ kind, subjectId, startAt, endAt }));
}

export interface PlannedAssignment extends Interval {
  readonly staffId: string;
  readonly resourceIds: readonly string[];
}

/**
 * Dòng occupancy cho một phương án: mỗi item một dòng STAFF và một dòng mỗi tài nguyên.
 * `owners[i]` là chủ của item thứ i (cùng hold cho mọi item, hoặc item ID tương ứng).
 */
export function occupancyDrafts(
  branchId: string,
  items: readonly PlannedAssignment[],
  owners: readonly OccupancyOwner[],
): OccupancyDraft[] {
  if (owners.length !== items.length) throw new Error('Mỗi item cần đúng một chủ occupancy');
  return items.flatMap((item, index) => {
    const owner = owners[index];
    const base = {
      branchId,
      startAt: item.startAt,
      endAt: item.endAt,
      holdId: owner.holdId,
      itemId: owner.itemId,
      expiresAt: owner.expiresAt,
    };
    return [
      { ...base, kind: 'STAFF' as const, subjectId: item.staffId },
      ...item.resourceIds.map((resourceId) => ({
        ...base,
        kind: 'RESOURCE' as const,
        subjectId: resourceId,
      })),
    ];
  });
}

export interface DayLock {
  readonly tenantId: string;
  readonly date: LocalDate;
}

/**
 * Thứ tự khóa tenant+ngày cố định (BR09/BR13): loại trùng rồi sắp tăng dần để hai giao dịch
 * cùng khóa ngày cũ/mới không deadlock.
 */
export function dayLocks(tenantId: string, dates: readonly LocalDate[]): DayLock[] {
  return [...new Set(dates)].sort().map((date) => ({ tenantId, date }));
}
