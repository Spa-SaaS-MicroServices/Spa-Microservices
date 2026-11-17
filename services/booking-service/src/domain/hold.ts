import { fail } from './errors';
import { addMinutes, type Interval, type LocalDate } from './time';

/** BR09: giữ chỗ 10 phút. Mốc dùng giờ DB của giao dịch để cùng nguồn với bước nhả hết hạn. */
export const HOLD_TTL_MINUTES = 10;

export function holdExpiresAt(now: Date): Date {
  return addMinutes(now, HOLD_TTL_MINUTES);
}

export interface HoldState extends Interval {
  readonly id: string;
  readonly tenantId: string;
  readonly customerId: string;
  readonly branchId: string;
  readonly date: LocalDate;
  readonly expiresAt: Date;
  readonly consumedAt: Date | null;
  /** Còn ít nhất một dòng occupancy chưa nhả (khách chưa tự nhả, chưa bị dọn do hết hạn). */
  readonly holdsOccupancy: boolean;
}

export function isHoldExpired(hold: Pick<HoldState, 'expiresAt'>, now: Date): boolean {
  return hold.expiresAt.getTime() <= now.getTime();
}

function notFound(): never {
  return fail(404, 'NOT_FOUND', 'Không tìm thấy giữ chỗ');
}

/**
 * BR10: chỉ chủ hold được consume. Hold của khách khác trả 404 như không tồn tại (IT04,
 * không lộ existence). Hold đã consume/nhả/hết hạn → 409 SLOT_HOLD_EXPIRED; replay cùng
 * Idempotency-Key được xử lý trước bước này bằng idempotency_record.
 */
export function assertHoldConsumable(
  hold: HoldState | null,
  customerId: string,
  now: Date,
): asserts hold is HoldState {
  if (!hold || hold.customerId !== customerId) notFound();
  if (hold.consumedAt !== null || !hold.holdsOccupancy || isHoldExpired(hold, now))
    fail(
      409,
      'SLOT_HOLD_EXPIRED',
      'Giữ chỗ đã hết hạn hoặc đã được sử dụng, vui lòng chọn lại giờ',
    );
}

/**
 * Nhả hold của chính mình. Hold đã hết hạn/đã nhả: không còn gì để nhả, kết quả như thành công.
 * Hold đã thành lịch hẹn không được nhả qua endpoint này (hủy lịch dùng luồng hủy).
 */
export function releaseDecision(
  hold: HoldState | null,
  customerId: string,
  now: Date,
): 'RELEASE' | 'NOTHING_TO_RELEASE' {
  if (!hold || hold.customerId !== customerId) notFound();
  if (hold.consumedAt !== null)
    fail(409, 'CONFLICT', 'Giữ chỗ đã được xác nhận thành lịch hẹn, không thể nhả');
  return hold.holdsOccupancy && !isHoldExpired(hold, now) ? 'RELEASE' : 'NOTHING_TO_RELEASE';
}
