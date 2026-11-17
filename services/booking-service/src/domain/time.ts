import { invalid } from './errors';

/**
 * Ngày nghiệp vụ Asia/Ho_Chi_Minh (BR04): UTC+07:00 cố định, Việt Nam không có DST.
 * Không dùng timezone của máy chạy service để tính ngày/ca/slot.
 */
export const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
/** BR08: lưới slot 15 phút. Vì offset +07:00 là bội số 15 phút nên lưới VN trùng lưới epoch UTC. */
export const SLOT_MINUTES = 15;
export const SLOT_MS = SLOT_MINUTES * MINUTE_MS;

/** Khoảng nửa mở [startAt, endAt) như quy ước contract. */
export interface Interval {
  readonly startAt: Date;
  readonly endAt: Date;
}

export type LocalDate = string;
const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** YYYY-MM-DD có thật trên lịch (từ chối 2026-02-30, 2026-13-01...). */
export function isLocalDate(value: string): value is LocalDate {
  const match = LOCAL_DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export function assertLocalDate(value: string, field = 'date'): LocalDate {
  if (!isLocalDate(value)) invalid(field, 'Ngày phải có dạng YYYY-MM-DD và có thật');
  return value;
}

/** Ngày VN chứa thời điểm. */
export function vnDateOf(instant: Date): LocalDate {
  return new Date(instant.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
}

/** Khoảng UTC của một ngày VN: [00:00+07, 00:00+07 ngày sau). */
export function vnDayRange(date: LocalDate): Interval {
  const [year, month, day] = assertLocalDate(date).split('-').map(Number);
  const startAt = new Date(Date.UTC(year, month - 1, day) - VN_OFFSET_MS);
  return { startAt, endAt: new Date(startAt.getTime() + DAY_MS) };
}

export function addMinutes(instant: Date, minutes: number): Date {
  return new Date(instant.getTime() + minutes * MINUTE_MS);
}

export function addDays(date: LocalDate, days: number): LocalDate {
  return vnDateOf(new Date(vnDayRange(date).startAt.getTime() + days * DAY_MS));
}

/** BR08: làm tròn thời lượng từng dịch vụ lên bội số 15 phút. Thời lượng hợp lệ 1..600 (BR05). */
export function roundUpToSlot(durationMinutes: number): number {
  if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 600)
    invalid('durationMinutes', 'Thời lượng dịch vụ phải là số nguyên 1..600 phút');
  return Math.ceil(durationMinutes / SLOT_MINUTES) * SLOT_MINUTES;
}

export function isOnSlotGrid(instant: Date): boolean {
  return instant.getTime() % SLOT_MS === 0;
}

/** Mốc lưới đầu tiên >= instant. */
export function ceilToSlot(instant: Date): Date {
  return new Date(Math.ceil(instant.getTime() / SLOT_MS) * SLOT_MS);
}

/** Hai khoảng nửa mở có giao nhau; chạm đầu-cuối (end == start) không tính là chồng. */
export function overlaps(a: Interval, b: Interval): boolean {
  return a.startAt.getTime() < b.endAt.getTime() && b.startAt.getTime() < a.endAt.getTime();
}

export function covers(outer: Interval, inner: Interval): boolean {
  return (
    outer.startAt.getTime() <= inner.startAt.getTime() &&
    inner.endAt.getTime() <= outer.endAt.getTime()
  );
}

/** ISO8601 UTC có hậu tố Z như ví dụ contract; bỏ phần mili giây khi bằng 0. */
export function toIsoUtc(instant: Date): string {
  return instant.toISOString().replace(/\.000Z$/, 'Z');
}

/** Parse ISO8601 UTC (bắt buộc hậu tố Z theo contract) thành Date. */
export function parseInstant(value: string, field: string): Date {
  const date = new Date(value);
  if (!/Z$/.test(value) || Number.isNaN(date.getTime()))
    invalid(field, 'Thời điểm phải là ISO8601 UTC có hậu tố Z');
  return date;
}
