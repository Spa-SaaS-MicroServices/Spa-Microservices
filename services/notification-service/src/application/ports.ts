/** Consumer name used in inbox_event/dead_letter and BullMQ jobId `<consumer>-<eventId>`. */
export const NOTIFICATION_CONSUMER = 'notification';

export type EmailTemplate =
  | 'appointment-confirmation'
  | 'appointment-cancelled'
  | 'appointment-reminder-24h'
  | 'appointment-reminder-1h';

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

/** Fields of the appointment snapshot that notification reads; the rest is ignored. */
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
  readonly version: number;
}

export type AppointmentEvent =
  | EventEnvelope<'appointment.created.v1', { readonly appointment: AppointmentSnapshot }>
  | EventEnvelope<'appointment.rescheduled.v1', { readonly appointment: AppointmentSnapshot }>
  | EventEnvelope<
      'appointment.cancelled.v1',
      {
        readonly appointment: AppointmentSnapshot;
        readonly cause: 'CUSTOMER' | 'BRANCH';
        readonly reason: string;
      }
    >
  | EventEnvelope<
      'appointment.completed.v1',
      { readonly appointment: AppointmentSnapshot; readonly completedAt: string }
    >;

/**
 * - APPLIED: projection advanced and email requests planned/superseded in one transaction.
 * - DUPLICATE: eventId already in inbox.
 * - STALE: aggregateVersion not higher than the projection; inbox only, no new email.
 * - QUARANTINED: schema/tenant/state invalid; written to dead_letter, never retried blindly.
 */
export type ConsumerOutcome = 'APPLIED' | 'DUPLICATE' | 'STALE' | 'QUARANTINED';

export interface PlannedEmail {
  readonly template: EmailTemplate;
  readonly scheduleVersion: number;
  readonly recipient: string | null;
  readonly dueAt: Date;
  readonly state: Extract<EmailRequestState, 'QUEUED' | 'SKIPPED'>;
}

export interface DeadLetterEntry {
  readonly consumer: string;
  readonly eventId: string;
  readonly tenantId: string | null;
  readonly type: string;
  readonly payload: unknown;
  readonly errorCode: string;
  readonly attempts: number;
}

/** Port implemented by infrastructure (pg) and by in-memory fakes in tests. */
export interface NotificationStore {
  /**
   * One transaction: inbox insert, projection upsert when aggregateVersion is higher,
   * mark still-QUEUED requests of older versions SKIPPED, insert `plan`.
   */
  applyAppointmentEvent(
    event: AppointmentEvent,
    plan: readonly PlannedEmail[],
  ): Promise<Exclude<ConsumerOutcome, 'QUARANTINED'>>;
  quarantine(entry: DeadLetterEntry): Promise<void>;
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
 * ACCEPTED: provider took the message -> SENT.
 * REJECTED: definite failure -> FAILED, may retry within policy.
 * UNKNOWN: timeout/ambiguous -> FAILED/UNKNOWN, no automatic retry (architecture §3).
 */
export type MailSendResult =
  | { readonly kind: 'ACCEPTED' }
  | { readonly kind: 'REJECTED'; readonly errorCode: string }
  | { readonly kind: 'UNKNOWN'; readonly errorCode: string };

export interface MailSender {
  send(message: MailMessage): Promise<MailSendResult>;
}

/** Delayed BullMQ job is an optimization; the DB scan of due QUEUED rows is the recovery path. */
export interface ReminderScheduler {
  schedule(emailRequestId: string, dueAt: Date): Promise<void>;
}

export interface Clock {
  now(): Date;
}
