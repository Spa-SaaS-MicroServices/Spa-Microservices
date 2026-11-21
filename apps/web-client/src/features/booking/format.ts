// Giữ file này giống hệt ở web-admin và web-client (helper hiển thị chung của feature booking).
// Contract: thời điểm UTC ISO có Z, ngày nghiệp vụ YYYY-MM-DD theo Asia/Ho_Chi_Minh, tiền nguyên VNĐ.
// Không dùng múi giờ máy để tính ngày/ca; mọi phép cộng ngày làm trên chuỗi ngày theo UTC.

export const TIME_ZONE = 'Asia/Ho_Chi_Minh';
const NUMBER = new Intl.NumberFormat('vi-VN');
const DATE_KEY = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const CLOCK = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;
const WEEKDAYS = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
const SHORT_WEEKDAYS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];

/** Số tiền do server tính (nguyên VNĐ); chỉ định dạng, không cộng làm số liệu chính thức. */
export function formatVnd(amount: number): string {
  return `${NUMBER.format(amount)} đ`;
}

export function isUuid(value: string | null | undefined): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/**
 * Mã hồ sơ rút gọn hiển thị tại quầy (ADR14: mã hồ sơ/tên/SĐT): 8 ký tự cuối của UUID để các
 * hồ sơ trùng SĐT vẫn phân biệt được bằng mắt; UUID đầy đủ nằm ở tooltip.
 */
export function shortId(id: string): string {
  return id.replace(/-/g, '').slice(-8).toUpperCase();
}

/** YYYY-MM-DD hợp lệ và là ngày có thật. */
export function isDateKey(value: string | null | undefined): value is string {
  const match = typeof value === 'string' ? DATE_PATTERN.exec(value) : null;
  if (!match) return false;
  const [, y, m, d] = match.map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** Ngày nghiệp vụ (VN) của một thời điểm. */
export function vnDate(instant: string | Date): string {
  return DATE_KEY.format(typeof instant === 'string' ? new Date(instant) : instant);
}

export function todayVn(now = new Date()): string {
  return vnDate(now);
}

function toUtc(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function addDays(date: string, days: number): string {
  return new Date(toUtc(date).getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

/** 0 = Chủ nhật … 6 = Thứ Bảy của một ngày YYYY-MM-DD. */
export function weekdayOf(date: string): number {
  return toUtc(date).getUTCDay();
}

/** Tuần bắt đầu Thứ Hai (quy ước lịch Việt Nam). */
export function weekStart(date: string): string {
  return addDays(date, -((weekdayOf(date) + 6) % 7));
}

export function weekDays(date: string): string[] {
  const start = weekStart(date);
  return Array.from({ length: 7 }, (_, index) => addDays(start, index));
}

export function formatDate(date: string): string {
  const [y, m, d] = date.split('-');
  return `${d}/${m}/${y}`;
}

/** "Thứ Hai, 23/11/2026" */
export function formatDayLabel(date: string): string {
  return `${WEEKDAYS[weekdayOf(date)]}, ${formatDate(date)}`;
}

/** "T2 23/11" */
export function formatShortDay(date: string): string {
  const [, m, d] = date.split('-');
  return `${SHORT_WEEKDAYS[weekdayOf(date)]} ${d}/${m}`;
}

/** "09:30" theo giờ Việt Nam. */
export function formatClock(instant: string): string {
  return CLOCK.format(new Date(instant));
}

export function formatTimeRange(startAt: string, endAt: string): string {
  return `${formatClock(startAt)}–${formatClock(endAt)}`;
}

/** "09:30 23/11/2026" theo giờ Việt Nam. */
export function formatDateTime(instant: string | null | undefined): string {
  if (!instant) return '—';
  return `${formatClock(instant)} ${formatDate(vnDate(instant))}`;
}

/** Số phút kể từ 00:00 (giờ VN) của thời điểm; dùng để đặt khối lịch trên lưới ngày. */
export function minutesOfDayVn(instant: string): number {
  const [hour, minute] = formatClock(instant).split(':').map(Number);
  return hour * 60 + minute;
}

export function minutesBetween(startAt: string, endAt: string): number {
  return Math.round((new Date(endAt).getTime() - new Date(startAt).getTime()) / 60_000);
}

export function formatDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest} phút`;
  return rest ? `${hours} giờ ${rest} phút` : `${hours} giờ`;
}
