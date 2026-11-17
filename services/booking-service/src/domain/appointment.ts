import { fail, invalid } from './errors';
import { HOUR_MS, type Interval, type LocalDate } from './time';

/**
 * Trạng thái lịch hẹn P0 (baseline mục 5, BR10–BR13). P0 NONE → CONFIRMED ngay; không có
 * PENDING cọc. Terminal COMPLETED/CANCELLED/NO_SHOW không mở lại.
 *
 *   [*] → CONFIRMED (đặt) → IN_PROGRESS (check-in) → COMPLETED (check-out)
 *   CONFIRMED → CANCELLED (hủy hợp lệ) | NO_SHOW (đã tới giờ bắt đầu)
 *   Item: PENDING → IN_PROGRESS → DONE; lịch CANCELLED/NO_SHOW thì item chưa DONE → CANCELLED.
 */
export const APPOINTMENT_STATUSES = [
  'CONFIRMED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW',
] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];
export const ITEM_STATUSES = ['PENDING', 'IN_PROGRESS', 'DONE', 'CANCELLED'] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];
export const CANCELLATION_CAUSES = ['CUSTOMER', 'BRANCH'] as const;
export type CancellationCause = (typeof CANCELLATION_CAUSES)[number];
/** Loại thay đổi ghi vào appointment_status_history (FR-BOOK-13). */
export const CHANGE_KINDS = [
  'CREATED',
  'RESCHEDULED',
  'CHECKED_IN',
  'CANCELLED',
  'NO_SHOW',
  'COMPLETED',
] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

export const TERMINAL_STATUSES: readonly AppointmentStatus[] = [
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW',
];
/** BR11 / tenant.cancelWindowHours mặc định 2. */
export const DEFAULT_SELF_SERVICE_WINDOW_HOURS = 2;
/** Nguyên nhân/lý do cố định cho no-show; khớp payload appointment.cancelled.v1 consumer đang test. */
export const NO_SHOW_CAUSE: CancellationCause = 'CUSTOMER';
export const NO_SHOW_REASON = 'Khách không đến';
export const MAX_REASON_LENGTH = 500;

export interface AppointmentItemState extends Interval {
  readonly id: string;
  readonly staffId: string;
  readonly status: ItemStatus;
}

export interface AppointmentState extends Interval {
  readonly status: AppointmentStatus;
  readonly items: readonly AppointmentItemState[];
}

export interface StatusChange {
  readonly kind: ChangeKind;
  readonly fromStatus: AppointmentStatus | null;
  readonly toStatus: AppointmentStatus;
  readonly reason: string | null;
}

export interface Cancellation {
  readonly cause: CancellationCause;
  readonly reason: string;
}

export interface TerminalChange extends StatusChange {
  readonly cancellation: Cancellation;
  /** Item chưa DONE chuyển CANCELLED cùng transaction; occupancy của mọi item được nhả. */
  readonly cancelledItemIds: readonly string[];
}

function invalidTransition(): never {
  return fail(
    409,
    'APPOINTMENT_INVALID_TRANSITION',
    'Trạng thái lịch hẹn không cho phép thao tác này',
  );
}

export function isTerminal(status: AppointmentStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

export function created(): StatusChange {
  return { kind: 'CREATED', fromStatus: null, toStatus: 'CONFIRMED', reason: null };
}

/** BR12: chỉ CONFIRMED được check-in. */
export function checkIn(state: AppointmentState): StatusChange {
  if (state.status !== 'CONFIRMED') invalidTransition();
  return { kind: 'CHECKED_IN', fromStatus: 'CONFIRMED', toStatus: 'IN_PROGRESS', reason: null };
}

export function normalizeReason(reason: string, field = 'reason'): string {
  const value = typeof reason === 'string' ? reason.trim() : '';
  if (value.length < 1 || value.length > MAX_REASON_LENGTH)
    invalid(field, `Lý do phải có từ 1 đến ${MAX_REASON_LENGTH} ký tự`);
  return value;
}

function cancelledItems(state: AppointmentState): string[] {
  return state.items.filter((item) => item.status !== 'DONE').map((item) => item.id);
}

/** Hủy hợp lệ khi CONFIRMED; cause CUSTOMER/BRANCH + lý do bắt buộc (BR11, FR-BOOK-12). */
export function cancel(state: AppointmentState, cancellation: Cancellation): TerminalChange {
  if (state.status !== 'CONFIRMED') invalidTransition();
  if (!CANCELLATION_CAUSES.includes(cancellation.cause))
    invalid('cause', 'Nguyên nhân hủy phải là CUSTOMER hoặc BRANCH');
  const reason = normalizeReason(cancellation.reason);
  return {
    kind: 'CANCELLED',
    fromStatus: 'CONFIRMED',
    toStatus: 'CANCELLED',
    reason,
    cancellation: { cause: cancellation.cause, reason },
    cancelledItemIds: cancelledItems(state),
  };
}

/** BR12: no-show chỉ khi lịch còn CONFIRMED và đã tới giờ bắt đầu (now >= startAt). */
export function markNoShow(state: AppointmentState, now: Date): TerminalChange {
  if (state.status !== 'CONFIRMED' || now.getTime() < state.startAt.getTime()) invalidTransition();
  return {
    kind: 'NO_SHOW',
    fromStatus: 'CONFIRMED',
    toStatus: 'NO_SHOW',
    reason: NO_SHOW_REASON,
    cancellation: { cause: NO_SHOW_CAUSE, reason: NO_SHOW_REASON },
    cancelledItemIds: cancelledItems(state),
  };
}

/** BR12: check-out khi IN_PROGRESS, có >=1 item không hủy và mọi item không hủy đều DONE. */
export function checkOut(state: AppointmentState): StatusChange {
  if (state.status !== 'IN_PROGRESS') invalidTransition();
  const active = state.items.filter((item) => item.status !== 'CANCELLED');
  if (active.length === 0 || active.some((item) => item.status !== 'DONE'))
    fail(409, 'ITEMS_NOT_DONE', 'Còn dịch vụ chưa hoàn tất, chưa thể check-out');
  return { kind: 'COMPLETED', fromStatus: 'IN_PROGRESS', toStatus: 'COMPLETED', reason: null };
}

export type ItemActor =
  | { readonly role: 'STAFF'; readonly staffId: string }
  | { readonly role: 'BRANCH_MANAGER' | 'RECEPTIONIST' };

export interface ItemChange {
  readonly itemId: string;
  readonly fromStatus: ItemStatus;
  readonly toStatus: 'IN_PROGRESS' | 'DONE';
  /** item-completed.v1 chỉ phát ở lần đầu chuyển DONE (DONE không lặp lại được). */
  readonly completed: boolean;
}

/**
 * BR12: item PENDING → IN_PROGRESS → DONE, chỉ khi lịch đang IN_PROGRESS (sau check-in).
 * KTV chỉ đổi item được gán cho mình (item người khác trả 404 như không tồn tại); BM/RC
 * đổi được item của lịch thuộc branch mình (branch scope do application kiểm).
 */
export function changeItemStatus(
  state: AppointmentState,
  itemId: string,
  toStatus: 'IN_PROGRESS' | 'DONE',
  actor: ItemActor,
): ItemChange {
  const item = state.items.find((candidate) => candidate.id === itemId);
  if (!item || (actor.role === 'STAFF' && item.staffId !== actor.staffId))
    fail(404, 'NOT_FOUND', 'Không tìm thấy dịch vụ trong lịch hẹn');
  if (state.status !== 'IN_PROGRESS') invalidTransition();
  const allowed =
    (item.status === 'PENDING' && toStatus === 'IN_PROGRESS') ||
    (item.status === 'IN_PROGRESS' && toStatus === 'DONE');
  if (!allowed) invalidTransition();
  return { itemId, fromStatus: item.status, toStatus, completed: toStatus === 'DONE' };
}

/** BR13: chỉ lịch CONFIRMED được đổi giờ/KTV; nhả chỗ cũ và đặt chỗ mới trong một TX. */
export function reschedule(state: AppointmentState, reason: string): StatusChange {
  if (state.status !== 'CONFIRMED') invalidTransition();
  return {
    kind: 'RESCHEDULED',
    fromStatus: 'CONFIRMED',
    toStatus: 'CONFIRMED',
    reason: normalizeReason(reason),
  };
}

/** Khoảng còn lại tới giờ bắt đầu, giờ thực (có thể âm khi đã qua giờ hẹn). */
export function msUntilStart(startAt: Date, now: Date): number {
  return startAt.getTime() - now.getTime();
}

/** BR11: còn đúng `windowHours` thì vẫn được tự thao tác; ít hơn (kể cả 1 ms) thì chặn. */
export function canSelfService(
  startAt: Date,
  now: Date,
  windowHours = DEFAULT_SELF_SERVICE_WINDOW_HOURS,
): boolean {
  return msUntilStart(startAt, now) >= windowHours * HOUR_MS;
}

/** Khách tự hủy/đổi: lịch phải còn CONFIRMED và còn >= cửa sổ; quá cận giờ → 403. */
export function assertSelfService(
  state: AppointmentState,
  now: Date,
  windowHours = DEFAULT_SELF_SERVICE_WINDOW_HOURS,
): void {
  if (state.status !== 'CONFIRMED') invalidTransition();
  if (!canSelfService(state.startAt, now, windowHours))
    fail(
      403,
      'CANCELLATION_WINDOW_CLOSED',
      `Còn dưới ${windowHours} giờ trước giờ hẹn, vui lòng liên hệ chi nhánh để được hỗ trợ`,
    );
}

export interface CancellationPreview {
  readonly canSelfCancel: boolean;
  readonly feeAmount: 0;
  readonly refundAmount: 0;
  /** Làm tròn xuống 2 chữ số để không hiển thị "2 giờ" khi thực tế còn 1 giờ 59 phút. */
  readonly hoursUntilStart: number;
}

/** P0 không cọc nên phí/hoàn đều 0 (BR11, A12). */
export function cancellationPreview(
  state: AppointmentState,
  now: Date,
  windowHours = DEFAULT_SELF_SERVICE_WINDOW_HOURS,
): CancellationPreview {
  const hours = msUntilStart(state.startAt, now) / HOUR_MS;
  return {
    canSelfCancel: state.status === 'CONFIRMED' && canSelfService(state.startAt, now, windowHours),
    feeAmount: 0,
    refundAmount: 0,
    hoursUntilStart: Math.floor(hours * 100) / 100,
  };
}

/** Mã lịch theo ví dụ contract `APT-20261116-0001`: ngày VN của lịch + số thứ tự trong ngày. */
export function appointmentCode(date: LocalDate, sequence: number): string {
  if (!Number.isInteger(sequence) || sequence < 1) throw new Error('Số thứ tự mã lịch phải >= 1');
  return `APT-${date.replace(/-/g, '')}-${String(sequence).padStart(4, '0')}`;
}
