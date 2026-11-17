import { invalid } from './errors';

/**
 * FR-CUST-04 / ADR14 / baseline mục 9: SĐT sau khi bỏ khoảng trắng, dấu chấm, gạch ngang phải
 * khớp ^0\d{9,10}$ (10–11 chữ số). Không đổi +84, không cắt còn 10 chữ số.
 */
export const PHONE_PATTERN = /^0\d{9,10}$/;
const SEPARATORS = /[\s.-]/g;
export const MAX_NAME_LENGTH = 120;

export function normalizePhone(raw: string): string | null {
  const value = typeof raw === 'string' ? raw.replace(SEPARATORS, '') : '';
  return PHONE_PATTERN.test(value) ? value : null;
}

export function assertPhone(raw: string, field = 'phone'): string {
  return (
    normalizePhone(raw) ?? invalid(field, 'Số điện thoại phải có 10–11 chữ số và bắt đầu bằng 0')
  );
}

export function assertFullName(raw: string, field = 'fullName'): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (value.length < 1 || value.length > MAX_NAME_LENGTH)
    invalid(field, `Họ tên phải có từ 1 đến ${MAX_NAME_LENGTH} ký tự`);
  return value;
}

export type CustomerQuery =
  | { readonly kind: 'PHONE'; readonly phone: string }
  | { readonly kind: 'NAME'; readonly name: string };

/**
 * Chuỗi tra cứu tại quầy: chỉ gồm chữ số/dấu ngăn cách → SĐT chính xác (sai định dạng bị từ
 * chối, không tra một phần SĐT); có chữ cái → tên, chỉ tìm trên snapshot lịch của branch mình.
 */
export function parseCustomerQuery(raw: string): CustomerQuery {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) invalid('q', 'Nhập tên hoặc số điện thoại để tìm khách');
  if (/^\+?[\d\s.-]+$/.test(value)) return { kind: 'PHONE', phone: assertPhone(value, 'q') };
  return { kind: 'NAME', name: assertFullName(value, 'q') };
}
