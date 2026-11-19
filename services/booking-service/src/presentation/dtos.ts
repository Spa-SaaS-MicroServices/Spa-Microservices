import type { components } from '@spa/contracts/booking';
import type { CustomerSnapshot } from '../application/ports';
import type { CancellationPreview } from '../domain/appointment';
import type { BookingError } from '../domain/errors';
import type {
  AppointmentItemSnapshot,
  AppointmentSnapshot,
  HistoryEntry,
  HoldSnapshot,
} from '../domain/model';
import { toIsoUtc, type Interval } from '../domain/time';

/**
 * Map domain → DTO HTTP của booking OpenAPI 1.0.1. Mọi DTO dựng theo whitelist field
 * (schema additionalProperties=false): KHÔNG serialize serviceCommissionRate/staffCommissionRate,
 * customerPhone hay lý do/nguồn hủy nội bộ ra response (architecture §5 "Dữ liệu công khai").
 */
type Schemas = components['schemas'];
export type AppointmentDto = Schemas['Appointment'];
export type AppointmentItemDto = Schemas['AppointmentItem'];
export type AssignedAppointmentItemDto = Schemas['AssignedAppointmentItem'];
export type HoldDto = Schemas['Hold'];
export type SlotDto = Schemas['Slot'];
export type HistoryDto = Schemas['History'];
export type CustomerDto = Schemas['Customer'];
export type CancellationPreviewDto = Schemas['CancellationPreview'];
export type CheckoutResultDto = Schemas['CheckoutResult'];
export type ErrorDto = Schemas['Error'];

type ItemFields = Pick<
  AppointmentItemSnapshot,
  | 'id'
  | 'serviceId'
  | 'serviceName'
  | 'staffId'
  | 'staffName'
  | 'resourceIds'
  | 'unitPrice'
  | 'startAt'
  | 'endAt'
  | 'status'
>;

export function toAppointmentItemDto(item: ItemFields): AppointmentItemDto {
  return {
    id: item.id,
    serviceId: item.serviceId,
    serviceName: item.serviceName,
    staffId: item.staffId,
    staffName: item.staffName,
    resourceIds: [...item.resourceIds],
    unitPrice: item.unitPrice,
    startAt: toIsoUtc(item.startAt),
    endAt: toIsoUtc(item.endAt),
    status: item.status,
  };
}

export function toAppointmentDto(appointment: AppointmentSnapshot): AppointmentDto {
  return {
    id: appointment.id,
    code: appointment.code,
    tenantId: appointment.tenantId,
    branchId: appointment.branchId,
    customerId: appointment.customerId,
    customerName: appointment.customerName,
    customerEmail: appointment.customerEmail,
    startAt: toIsoUtc(appointment.startAt),
    endAt: toIsoUtc(appointment.endAt),
    status: appointment.status,
    items: appointment.items.map(toAppointmentItemDto),
    depositMode: 'NONE',
    depositAmount: 0,
    taxRate: appointment.taxRate,
    note: appointment.note,
    version: appointment.version,
  };
}

/** HTTP 202: lịch đã hoàn tất; hóa đơn được payment tạo bất đồng bộ từ completed event. */
export function toCheckoutDto(appointment: AppointmentSnapshot): CheckoutResultDto {
  return {
    appointment: toAppointmentDto(appointment),
    invoiceStatus: 'PROCESSING',
    pollUrl: `/api/payment/branches/${appointment.branchId}/invoices?appointmentId=${appointment.id}`,
  };
}

/** Hold chưa thành lịch: item luôn PENDING; giá là báo giá chính xác theo snapshot ngày. */
export function toHoldDto(hold: HoldSnapshot): HoldDto {
  return {
    id: hold.id,
    expiresAt: toIsoUtc(hold.expiresAt),
    startAt: toIsoUtc(hold.startAt),
    endAt: toIsoUtc(hold.endAt),
    items: hold.items.map((item) => toAppointmentItemDto({ ...item, status: 'PENDING' })),
  };
}

export function toSlotDto(slot: Interval): SlotDto {
  return { startAt: toIsoUtc(slot.startAt), endAt: toIsoUtc(slot.endAt) };
}

export function toHistoryDto(entry: HistoryEntry): HistoryDto {
  return {
    id: entry.id,
    fromStatus: entry.fromStatus,
    toStatus: entry.toStatus,
    changedBy: entry.actorId,
    changedAt: toIsoUtc(entry.createdAt),
    reason: entry.reason,
  };
}

/** KTV xem item được gán: kèm mã/trạng thái lịch và tên khách, không có SĐT/email/rate. */
export function toAssignedItemDto(
  item: AppointmentItemSnapshot,
  appointment: Pick<AppointmentSnapshot, 'id' | 'code' | 'branchId' | 'customerName' | 'status'>,
): AssignedAppointmentItemDto {
  return {
    ...toAppointmentItemDto(item),
    appointmentId: appointment.id,
    appointmentCode: appointment.code,
    branchId: appointment.branchId,
    customerName: appointment.customerName,
    appointmentStatus: appointment.status,
  };
}

/**
 * ADR14: kết quả tra cứu tại quầy chỉ id/fullName/phone, email luôn null (kể cả khi identity
 * hoặc snapshot local có email). Khách xem hồ sơ của chính mình mới có email.
 */
export function toCustomerDto(
  customer: CustomerSnapshot,
  audience: 'COUNTER' | 'SELF',
): CustomerDto {
  return {
    id: customer.id,
    fullName: customer.fullName,
    phone: customer.phone,
    email: audience === 'SELF' ? customer.email : null,
  };
}

export function toCancellationPreviewDto(preview: CancellationPreview): CancellationPreviewDto {
  return {
    canSelfCancel: preview.canSelfCancel,
    feeAmount: preview.feeAmount,
    refundAmount: preview.refundAmount,
    hoursUntilStart: preview.hoursUntilStart,
  };
}

export function toErrorDto(error: BookingError, requestId: string): ErrorDto {
  return {
    code: error.code,
    message: error.message,
    requestId,
    ...(error.details?.length
      ? { details: error.details.map(({ field, message }) => ({ field, message })) }
      : {}),
  };
}

export function toPageDto<T, D>(
  page: { items: readonly T[]; page: number; pageSize: number; total: number },
  map: (item: T) => D,
): { items: D[]; page: number; pageSize: number; total: number } {
  return {
    items: page.items.map(map),
    page: page.page,
    pageSize: page.pageSize,
    total: page.total,
  };
}
