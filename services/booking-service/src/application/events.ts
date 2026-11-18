import type { AppointmentSnapshot } from '../domain/model';
import { toIsoUtc } from '../domain/time';
import type { OutboxEvent } from './ports';

/**
 * Payload event nội bộ theo docs/contracts/events.md (JSON Schema draft-07, schemaVersion 1).
 * Khác DTO HTTP: item mang hai commission rate snapshot để workforce tính hoa hồng; SĐT khách
 * không có trong schema nên không bao giờ được đưa vào event.
 */
export function appointmentEventPayload(appointment: AppointmentSnapshot) {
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
    items: appointment.items.map((item) => ({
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
      serviceCommissionRate: item.serviceCommissionRate,
      staffCommissionRate: item.staffCommissionRate,
    })),
    depositMode: appointment.depositMode,
    depositAmount: appointment.depositAmount,
    taxRate: appointment.taxRate,
    note: appointment.note,
    version: appointment.version,
  };
}

/**
 * appointment.created.v1: phát khi xác nhận NONE hoặc đặt hộ, ghi outbox CÙNG transaction với
 * lịch (events.md §1). Consumer duy nhất là notification (xác nhận + nhắc 24h/1h).
 */
export function appointmentCreatedEvent(
  appointment: AppointmentSnapshot,
  meta: { readonly eventId: string; readonly requestId: string; readonly occurredAt: Date },
): OutboxEvent {
  return {
    eventId: meta.eventId,
    type: 'appointment.created.v1',
    aggregateId: appointment.id,
    aggregateVersion: appointment.version,
    occurredAt: meta.occurredAt,
    tenantId: appointment.tenantId,
    requestId: meta.requestId,
    payload: { appointment: appointmentEventPayload(appointment) },
    destinations: ['notification'],
  };
}

/** Envelope gửi lên queue: dispatcher dựng từ các cột outbox_event (events.md §2). */
export function outboxEnvelope(event: OutboxEvent) {
  return {
    eventId: event.eventId,
    type: event.type,
    schemaVersion: 1 as const,
    aggregateId: event.aggregateId,
    aggregateVersion: event.aggregateVersion,
    occurredAt: toIsoUtc(event.occurredAt),
    tenantId: event.tenantId,
    requestId: event.requestId,
    payload: event.payload,
  };
}
