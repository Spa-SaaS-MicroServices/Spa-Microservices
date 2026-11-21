import type { AppointmentStatus, Cancellation, ChangeKind, ItemStatus } from './appointment';
import type { PlannedItem } from './planner';
import type { Interval, LocalDate } from './time';

/**
 * Snapshot đọc của aggregate booking. Giá/rate là snapshot bất biến lúc giữ chỗ/đặt; hai
 * commission rate chỉ dùng nội bộ và trong event, không serialize ra HTTP (architecture §5).
 */
export interface HoldItem extends PlannedItem {
  /** ID cấp sẵn lúc giữ chỗ, trở thành appointment_item.id khi xác nhận. */
  readonly id: string;
}

export interface HoldSnapshot extends Interval {
  readonly id: string;
  readonly tenantId: string;
  readonly customerId: string;
  readonly branchId: string;
  readonly date: LocalDate;
  readonly expiresAt: Date;
  readonly consumedAt: Date | null;
  readonly catalogRevision: number;
  readonly workforceRevision: number;
  readonly taxRate: number;
  readonly items: readonly HoldItem[];
}

export interface AppointmentItemSnapshot extends PlannedItem {
  readonly id: string;
  readonly status: ItemStatus;
  readonly version: number;
}

export interface AppointmentSnapshot extends Interval {
  readonly id: string;
  readonly code: string;
  readonly tenantId: string;
  readonly branchId: string;
  readonly customerId: string;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly customerEmail: string | null;
  readonly status: AppointmentStatus;
  readonly items: readonly AppointmentItemSnapshot[];
  readonly depositMode: 'NONE';
  readonly depositAmount: 0;
  readonly taxRate: number;
  readonly note: string | null;
  readonly bookedBy: string | null;
  readonly cancellation: (Cancellation & { readonly cancelledBy: string }) | null;
  readonly version: number;
}

export interface HistoryEntry {
  readonly id: string;
  readonly appointmentId: string;
  readonly kind: ChangeKind;
  readonly fromStatus: AppointmentStatus | null;
  readonly toStatus: AppointmentStatus;
  readonly actorId: string;
  readonly reason: string | null;
  readonly createdAt: Date;
}
