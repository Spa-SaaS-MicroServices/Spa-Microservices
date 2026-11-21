import type {
  AppointmentEventType,
  AppointmentStatus,
  EmailTemplate,
  PlannedEmail,
} from '../domain/email-plan';
import type { TemplateData } from '../domain/templates';

export type { EmailTemplate, PlannedEmail };

/** Consumer name used in inbox_event/dead_letter and BullMQ jobId `<consumer>-<eventId>`. */
export const NOTIFICATION_CONSUMER = 'notification';

export type EmailRequestState = 'QUEUED' | 'SENDING' | 'SENT' | 'FAILED' | 'SKIPPED';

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

/** Fields of the appointment snapshot notification reads (full schema is validated). */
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
  readonly status: AppointmentStatus;
  readonly version: number;
}

export type AppointmentEvent = EventEnvelope<
  AppointmentEventType,
  { readonly appointment: AppointmentSnapshot } & Record<string, unknown>
>;

/**
 * - APPLIED: projection advanced, older pending reminders superseded, plan inserted (one TX).
 * - DUPLICATE: eventId already in inbox.
 * - STALE: aggregateVersion not higher than the projection; inbox only, no new email.
 * - QUARANTINED: schema/tenant/state invalid; written to dead_letter, never retried blindly.
 * - UNIDENTIFIABLE: no valid eventId, cannot be recorded; the job stays failed.
 */
export type ConsumerOutcome = 'APPLIED' | 'DUPLICATE' | 'STALE' | 'QUARANTINED' | 'UNIDENTIFIABLE';

export interface DeadLetterEntry {
  readonly consumer: string;
  readonly eventId: string;
  readonly tenantId: string | null;
  readonly type: string;
  readonly payload: unknown;
  readonly errorCode: string;
  readonly attempts: number;
}

export interface MailMessage {
  /** Stable per request so a provider may dedupe; not a promise of exactly-once. */
  readonly messageId: string;
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

/**
 * ACCEPTED: provider took the message -> SENT (`note` marks MAIL_MODE=log, not a real email).
 * REJECTED: definitely not delivered -> retried with backoff up to the limit, then FAILED.
 * UNKNOWN: timeout/ambiguous -> FAILED + UNKNOWN log, no automatic retry (architecture §3).
 */
export type MailSendResult =
  | { readonly kind: 'ACCEPTED'; readonly note?: string }
  | { readonly kind: 'REJECTED'; readonly errorCode: string }
  | { readonly kind: 'UNKNOWN'; readonly errorCode: string };

export interface MailSender {
  send(message: MailMessage): Promise<MailSendResult>;
}

/** A request claimed for sending: state SENDING with a lease, attempt already counted. */
export interface ClaimedEmail {
  readonly id: string;
  readonly tenantId: string;
  readonly template: EmailTemplate;
  readonly recipient: string;
  readonly attempt: number;
  readonly data: TemplateData;
}

export interface NotificationView {
  readonly id: string;
  readonly tenantId: string;
  readonly appointmentId: string | null;
  readonly recipient: string | null;
  readonly template: EmailTemplate;
  readonly status: 'QUEUED' | 'SENT' | 'FAILED' | 'SKIPPED';
  readonly attempts: number;
  readonly lastError: string | null;
  readonly createdAt: string;
}

export interface LogScope {
  readonly role: 'SUPER_ADMIN' | 'TENANT_OWNER' | 'BRANCH_MANAGER';
  readonly tenantId: string | null;
  readonly branchId: string | null;
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

/** Port implemented by infrastructure (pg) and by fakes in tests. */
export interface NotificationStore {
  applyAppointmentEvent(
    event: AppointmentEvent,
    plan: readonly PlannedEmail[],
  ): Promise<Exclude<ConsumerOutcome, 'QUARANTINED' | 'UNIDENTIFIABLE'>>;
  quarantine(entry: DeadLetterEntry): Promise<void>;
  /** Cross-tenant discovery (EMAIL_DISPATCHER): due QUEUED rows and expired SENDING leases. */
  dueRequests(now: Date, limit: number): Promise<{ id: string; tenantId: string }[]>;
  /** Claim one row in its tenant context, or resolve it (expired lease, stale reminder). */
  claim(tenantId: string, id: string, now: Date, leaseMs: number): Promise<ClaimedEmail | null>;
  complete(email: ClaimedEmail, result: MailSendResult, now: Date): Promise<void>;
  logs(
    scope: LogScope,
    filter: { branchId?: string; appointmentId?: string },
    page: { page: number; pageSize: number },
  ): Promise<Page<NotificationView>>;
}

export interface Clock {
  now(): Date;
}

/* ---------- HTTP auth (same model as payment) ---------- */

export type Role =
  'SUPER_ADMIN' | 'TENANT_OWNER' | 'BRANCH_MANAGER' | 'RECEPTIONIST' | 'STAFF' | 'CUSTOMER';

export interface Actor {
  readonly id: string;
  readonly role: Role;
  readonly tenantId: string | null;
  readonly branchId: string | null;
  readonly customerId: string | null;
  readonly tenantStatus: string | null;
}

export interface AccessPort {
  authenticate(authorization: string | undefined, requestId: string): Promise<Actor>;
}
