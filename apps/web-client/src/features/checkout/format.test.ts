import { describe, expect, it } from 'vitest';
import {
  formatDateTime,
  formatTaxRate,
  formatVnd,
  isUuid,
  templateLabel,
  todayInVietnam,
} from './format';

describe('checkout formatting', () => {
  it('formats integer VND with Vietnamese grouping', () => {
    expect(formatVnd(540000)).toBe('540.000 đ');
    expect(formatVnd(0)).toBe('0 đ');
  });

  it('formats the tax rate from the contract fraction without float noise', () => {
    expect(formatTaxRate(0.08)).toBe('8%');
    expect(formatTaxRate(0.0825)).toBe('8,25%');
    expect(formatTaxRate(0)).toBe('0%');
  });

  it('shows date-times in Vietnam time', () => {
    expect(formatDateTime('2026-11-16T03:00:00Z')).toBe('10:00 16/11/2026');
    expect(formatDateTime(null)).toBe('—');
  });

  it('computes today in Vietnam, not in UTC', () => {
    expect(todayInVietnam(new Date('2026-11-16T18:30:00Z'))).toBe('2026-11-17');
  });

  it('labels known templates and validates UUID input', () => {
    expect(templateLabel('appointment-reminder-1h')).toBe('Nhắc lịch trước 1 giờ');
    expect(templateLabel('other')).toBe('other');
    expect(isUuid('70000000-0000-4000-8000-000000000001')).toBe(true);
    expect(isUuid('APPT-1')).toBe(false);
  });
});
