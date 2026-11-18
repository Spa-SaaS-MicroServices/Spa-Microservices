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
 * - CONFLICT: other eventId, same appointment, different snapshot. The ledger writes the
 *   inbox row and the INVOICE_CONFLICT dead letter in the SAME transaction, so a crash in
 *   between can never leave a "handled" event without its quarantine record.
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
    attempts: number,
  ): Promise<ApplyCompletedResult>;
  quarantine(entry: DeadLetterEntry): Promise<void>;
}

/** UNIDENTIFIABLE: no valid eventId, so it cannot be recorded in dead_letter; the job stays failed. */
export type ConsumerOutcome = 'APPLIED' | 'DUPLICATE' | 'QUARANTINED' | 'UNIDENTIFIABLE';

export interface Clock {
  now(): Date;
}

/* ---------- HTTP side (T-M5-D2) ---------- */

export type Role =
  'SUPER_ADMIN' | 'TENANT_OWNER' | 'BRANCH_MANAGER' | 'RECEPTIONIST' | 'STAFF' | 'CUSTOMER';

/** Caller after JWT verification and the live identity access-context check. */
export interface Actor {
  readonly id: string;
  readonly role: Role;
  readonly tenantId: string | null;
  readonly branchId: string | null;
  readonly customerId: string | null;
  readonly tenantStatus: string | null;
}

export interface AccessPort {
  /** Throws PaymentError 401/403/503; never trusts identity fields sent by the client. */
  authenticate(authorization: string | undefined, requestId: string): Promise<Actor>;
}

/** Values set with SET LOCAL for RLS; null becomes an empty setting. */
export interface SessionContext {
  readonly role: Role | 'EVENT_WORKER';
  readonly tenantId: string | null;
  readonly branchId: string | null;
  readonly customerId: string | null;
  readonly userId: string | null;
}

/** Contract schemas Invoice / InvoiceItem / Transaction (payment-service.openapi.yaml 1.0.1). */
export interface InvoiceView {
  readonly id: string;
  readonly tenantId: string;
  readonly branchId: string;
  readonly appointmentId: string;
  readonly customerId: string;
  readonly status: 'UNPAID' | 'PAID';
  readonly items: readonly {
    readonly appointmentItemId: string;
    readonly serviceName: string;
    readonly quantity: 1;
    readonly unitPrice: number;
    readonly lineTotal: number;
  }[];
  readonly subtotal: number;
  readonly taxRate: number;
  readonly taxAmount: number;
  readonly total: number;
  readonly depositApplied: 0;
  readonly amountDue: number;
  readonly paidAt: string | null;
}

export interface TransactionView {
  readonly id: string;
  readonly invoiceId: string;
  readonly tenantId: string;
  readonly branchId: string;
  readonly purpose: 'INVOICE_SETTLEMENT';
  readonly method: 'CASH' | 'CARD';
  readonly amount: number;
  readonly status: 'SUCCESS';
  readonly createdAt: string;
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

export interface PageRequest {
  readonly page: number;
  readonly pageSize: number;
}

/** Invoice row locked for settlement; `amountDue` keeps the exact DB numeric text. */
export interface LockedInvoice {
  readonly id: string;
  readonly status: 'UNPAID' | 'PAID';
  readonly amountDue: string;
  readonly customerId: string;
}

export interface PaymentTransaction {
  invoices(
    filter: { branchId?: string; customerId?: string; appointmentId?: string },
    page: PageRequest,
  ): Promise<Page<InvoiceView>>;
  invoice(branchId: string, invoiceId: string): Promise<InvoiceView | null>;
  /** SELECT ... FOR UPDATE; a PAID row is returned unlocked so the caller can answer 409. */
  lockInvoice(branchId: string, invoiceId: string): Promise<LockedInvoice | null>;
  settle(
    invoice: LockedInvoice,
    method: 'CASH' | 'CARD',
    actorId: string,
    requestId: string,
  ): Promise<TransactionView>;
  transactions(
    branchId: string,
    range: { from: Date; to: Date },
    page: PageRequest,
  ): Promise<Page<TransactionView>>;
  audit(entry: {
    actorId: string;
    action: string;
    entityId: string;
    before: unknown;
    after: unknown;
    requestId: string;
  }): Promise<void>;
  idempotent<T>(
    request: { actorId: string; operation: string; key: string; hash: string; status: number },
    work: () => Promise<T>,
  ): Promise<T>;
}

export interface PaymentStore {
  transaction<T>(context: SessionContext, work: (tx: PaymentTransaction) => Promise<T>): Promise<T>;
}
