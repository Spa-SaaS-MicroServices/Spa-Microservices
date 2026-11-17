import type { AppointmentItemStatus, InvoiceAmounts } from '../domain/invoice';

/** Consumer name used in inbox_event/dead_letter and BullMQ jobId `<consumer>-<eventId>`. */
export const PAYMENT_CONSUMER = 'payment';

/** Envelope of docs/contracts/events.md §3 (event contract 1.0.1, schemaVersion 1). */
export interface EventEnvelope<TType extends string, TPayload> {
  readonly eventId: string;
  readonly type: TType;
  readonly schemaVersion: 1;
  readonly aggregateId: string;
  readonly aggregateVersion: number;
  readonly occurredAt: string;
  readonly tenantId: string;
  readonly requestId: string;
  readonly payload: TPayload;
}

export interface AppointmentItemSnapshot {
  readonly id: string;
  readonly serviceId: string;
  readonly serviceName: string;
  readonly staffId: string;
  readonly staffName: string;
  readonly resourceIds: readonly string[];
  readonly unitPrice: number;
  readonly startAt: string;
  readonly endAt: string;
  readonly status: AppointmentItemStatus;
  readonly serviceCommissionRate: number | null;
  readonly staffCommissionRate: number | null;
}

export interface AppointmentSnapshot {
  readonly id: string;
  readonly code: string;
  readonly tenantId: string;
  readonly branchId: string;
  readonly customerId: string;
  readonly customerName: string;
  readonly customerEmail: string | null;
  readonly startAt: string;
  readonly endAt: string;
  readonly status: 'CONFIRMED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW';
  readonly items: readonly AppointmentItemSnapshot[];
  readonly depositMode: 'NONE';
  readonly depositAmount: 0;
  readonly taxRate: number;
  readonly note: string | null;
  readonly version: number;
}

export interface AppointmentCompletedPayload {
  readonly appointment: AppointmentSnapshot;
  readonly completedAt: string;
  readonly actorId: string;
}

export type AppointmentCompletedEvent = EventEnvelope<
  'appointment.completed.v1',
  AppointmentCompletedPayload
>;

export interface InvoiceDraft {
  readonly tenantId: string;
  readonly appointmentId: string;
  readonly branchId: string;
  readonly customerId: string;
  readonly sourceEventId: string;
  readonly amounts: InvoiceAmounts;
}

/**
 * Result of applying one completed event inside a single DB transaction.
 * - APPLIED: inbox row + invoice + items inserted.
 * - DUPLICATE_EVENT: inbox already has this eventId; nothing written.
 * - SAME_INVOICE: other eventId, same appointment, identical amounts/lines; inbox only.
 * - CONFLICT: other eventId, same appointment, different snapshot; caller quarantines.
 */
export type ApplyCompletedResult = 'APPLIED' | 'DUPLICATE_EVENT' | 'SAME_INVOICE' | 'CONFLICT';

export interface DeadLetterEntry {
  readonly consumer: string;
  readonly eventId: string;
  readonly tenantId: string | null;
  readonly type: string;
  readonly payload: unknown;
  readonly errorCode: string;
  readonly attempts: number;
}

/** Port implemented by infrastructure (TypeORM/pg) and by in-memory fakes in tests. */
export interface InvoiceLedger {
  applyCompletedEvent(
    event: AppointmentCompletedEvent,
    draft: InvoiceDraft,
  ): Promise<ApplyCompletedResult>;
  quarantine(entry: DeadLetterEntry): Promise<void>;
}

export type ConsumerOutcome = 'APPLIED' | 'DUPLICATE' | 'QUARANTINED';

export interface Clock {
  now(): Date;
}
