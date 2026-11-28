// Giữ file này giống hệt ở web-admin và web-client. Nhãn tiếng Việt cho enum của contract booking.
import type { components } from '@spa/contracts/booking';

type Schemas = components['schemas'];
export type AppointmentStatus = Schemas['Appointment']['status'];
export type ItemStatus = Schemas['AppointmentItem']['status'];
export type CancellationCause = Schemas['Cancellation']['cause'];

export const appointmentStatusLabels: Record<AppointmentStatus, string> = {
  CONFIRMED: 'Đã xác nhận',
  IN_PROGRESS: 'Đang phục vụ',
  COMPLETED: 'Hoàn tất',
  CANCELLED: 'Đã hủy',
  NO_SHOW: 'Khách không đến',
};

export const itemStatusLabels: Record<ItemStatus, string> = {
  PENDING: 'Chờ thực hiện',
  IN_PROGRESS: 'Đang thực hiện',
  DONE: 'Đã xong',
  CANCELLED: 'Đã hủy',
};

export const causeLabels: Record<CancellationCause, string> = {
  CUSTOMER: 'Do khách',
  BRANCH: 'Do chi nhánh',
};

export const appointmentStatusTone: Record<AppointmentStatus, string> = {
  CONFIRMED: 'bg-secondary text-secondary-foreground',
  IN_PROGRESS: 'bg-amber-100 text-amber-900',
  COMPLETED: 'bg-emerald-100 text-emerald-900',
  CANCELLED: 'bg-rose-100 text-rose-800',
  NO_SHOW: 'bg-zinc-200 text-zinc-700',
};

export const itemStatusTone: Record<ItemStatus, string> = {
  PENDING: 'bg-zinc-100 text-zinc-700',
  IN_PROGRESS: 'bg-amber-100 text-amber-900',
  DONE: 'bg-emerald-100 text-emerald-900',
  CANCELLED: 'bg-rose-100 text-rose-800',
};

/** Lịch còn hiệu lực chiếm chỗ (không phải CANCELLED/NO_SHOW). */
export function isActiveStatus(status: AppointmentStatus): boolean {
  return status !== 'CANCELLED' && status !== 'NO_SHOW';
}

/** Nhãn cho History.fromStatus/toStatus (chuỗi tự do trong contract). */
export function historyStatusLabel(status: string | null): string {
  if (!status) return 'Tạo mới';
  return appointmentStatusLabels[status as AppointmentStatus] ?? status;
}
