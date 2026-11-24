// Giữ file này giống hệt ở web-admin và web-client (test cho helper dùng chung).
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/session';
import { describeError, isConflict, isRetryable } from './errors';
import {
  addDays,
  formatClock,
  formatDayLabel,
  formatDuration,
  formatTimeRange,
  formatVnd,
  isDateKey,
  minutesOfDayVn,
  todayVn,
  vnDate,
  weekDays,
  weekStart,
} from './format';
import { createIdempotencyKeys } from './idempotency';
import { loadAllPages } from './use-async';

describe('Vietnam time helpers', () => {
  it('derives business dates and clock times in Asia/Ho_Chi_Minh, not the machine zone', () => {
    // 17:30Z là 00:30 ngày hôm sau ở Việt Nam.
    expect(vnDate('2026-11-22T17:30:00Z')).toBe('2026-11-23');
    expect(todayVn(new Date('2026-11-22T16:59:59Z'))).toBe('2026-11-22');
    expect(formatClock('2026-11-16T02:00:00Z')).toBe('09:00');
    expect(formatClock('2026-11-16T17:00:00Z')).toBe('00:00');
    expect(formatTimeRange('2026-11-16T02:00:00Z', '2026-11-16T03:15:00Z')).toBe('09:00–10:15');
    expect(minutesOfDayVn('2026-11-16T02:45:00Z')).toBe(9 * 60 + 45);
  });

  it('does date arithmetic on YYYY-MM-DD with Monday-based weeks', () => {
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(weekStart('2026-11-21')).toBe('2026-11-16'); // Thứ Bảy → Thứ Hai cùng tuần
    expect(weekStart('2026-11-22')).toBe('2026-11-16'); // Chủ nhật vẫn thuộc tuần bắt đầu Thứ Hai
    expect(weekDays('2026-11-18')).toEqual([
      '2026-11-16',
      '2026-11-17',
      '2026-11-18',
      '2026-11-19',
      '2026-11-20',
      '2026-11-21',
      '2026-11-22',
    ]);
    expect(formatDayLabel('2026-11-23')).toBe('Thứ Hai, 23/11/2026');
    expect(isDateKey('2026-02-29')).toBe(false);
    expect(isDateKey('2028-02-29')).toBe(true);
    expect(isDateKey('2026-1-05')).toBe(false);
  });

  it('formats money and durations without client-side recomputation', () => {
    expect(formatVnd(540000)).toBe('540.000 đ');
    expect(formatVnd(0)).toBe('0 đ');
    expect(formatDuration(45)).toBe('45 phút');
    expect(formatDuration(60)).toBe('1 giờ');
    expect(formatDuration(105)).toBe('1 giờ 45 phút');
  });
});

describe('Idempotency-Key per form content', () => {
  it('reuses the key for the same content, issues a new one after edits or reset', () => {
    let n = 0;
    const keys = createIdempotencyKeys(() => `key-${++n}`);
    const first = keys.keyFor({ startAt: '2026-11-16T02:00:00Z', items: [{ serviceId: 'a' }] });
    // Double-click / retry after 503: same body, same key (thứ tự field không quan trọng).
    expect(keys.keyFor({ items: [{ serviceId: 'a' }], startAt: '2026-11-16T02:00:00Z' })).toBe(
      first,
    );
    expect(keys.keyFor({ startAt: '2026-11-16T03:00:00Z', items: [{ serviceId: 'a' }] })).toBe(
      'key-2',
    );
    keys.reset();
    expect(keys.keyFor({ startAt: '2026-11-16T03:00:00Z', items: [{ serviceId: 'a' }] })).toBe(
      'key-3',
    );
  });
});

describe('contract error mapping', () => {
  it('maps business codes to Vietnamese guidance and classifies retry/conflict', () => {
    const taken = new ApiError(409, 'SLOT_TAKEN', 'Yêu cầu không thể thực hiện');
    expect(describeError(taken).message).toMatch(/Khung giờ vừa được đặt/);
    expect(isConflict(taken)).toBe(true);
    expect(isRetryable(taken)).toBe(false);
    const down = new ApiError(503, 'DEPENDENCY_UNAVAILABLE', 'x');
    expect(describeError(down).kind).toBe('unavailable');
    expect(isRetryable(down)).toBe(true);
    expect(isRetryable(new ApiError(409, 'REQUEST_IN_PROGRESS', 'x'))).toBe(true);
    // 400 giữ message cụ thể của server; mock trả message chung thì dùng thông báo mặc định.
    expect(
      describeError(new ApiError(400, 'VALIDATION_ERROR', 'Họ tên phải có từ 1 đến 120 ký tự'))
        .message,
    ).toBe('Họ tên phải có từ 1 đến 120 ký tự');
    expect(
      describeError(new ApiError(403, 'FORBIDDEN', 'Yêu cầu không thể thực hiện')).message,
    ).toMatch(/không có quyền/);
    expect(describeError(new Error('boom')).kind).toBe('unknown');
  });
});

describe('loadAllPages', () => {
  it('keeps entries beyond the tenth page available for selection', async () => {
    const pages = await loadAllPages(async (page) => ({
      items: [page],
      page,
      pageSize: 1,
      total: 11,
    }));
    expect(pages.items).toHaveLength(11);
    expect(pages.items[10]).toBe(11);
    expect(pages.truncated).toBe(false);
  });

  it('reads pages until total and flags truncation at the page cap', async () => {
    const pages = [
      { items: [1, 2], page: 1, pageSize: 2, total: 5 },
      { items: [3, 4], page: 2, pageSize: 2, total: 5 },
      { items: [5], page: 3, pageSize: 2, total: 5 },
    ];
    await expect(loadAllPages(async (page) => pages[page - 1])).resolves.toEqual({
      items: [1, 2, 3, 4, 5],
      total: 5,
      truncated: false,
    });
    await expect(loadAllPages(async (page) => pages[page - 1], 2)).resolves.toEqual({
      items: [1, 2, 3, 4],
      total: 5,
      truncated: true,
    });
  });
});
