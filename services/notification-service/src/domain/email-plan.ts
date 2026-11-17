/**
 * Which emails an appointment event produces (BR18, events.md §1). Pure, no I/O.
 * - created: confirmation now + 24h/1h reminders that are still in the future.
 * - rescheduled: new reminders only (no new confirmation in P0).
 * - cancelled: cancellation email for CANCELLED, nothing for NO_SHOW.
 * - completed: nothing; the store supersedes pending reminders.
 * Every applied event supersedes still-QUEUED reminders of older versions (store rule).
 */
export type EmailTemplate =
  | 'appointment-confirmation'
  | 'appointment-cancelled'
  | 'appointment-reminder-24h'
  | 'appointment-reminder-1h';

export type AppointmentEventType =
  | 'appointment.created.v1'
  | 'appointment.rescheduled.v1'
  | 'appointment.cancelled.v1'
  | 'appointment.completed.v1';

export type AppointmentStatus = 'CONFIRMED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW';

export interface ScheduleSnapshot {
  readonly status: AppointmentStatus;
  readonly startAt: string;
  readonly customerEmail: string | null;
  readonly version: number;
}

export interface PlannedEmail {
  readonly template: EmailTemplate;
  readonly scheduleVersion: number;
  readonly recipient: string | null;
  readonly dueAt: Date;
  /** No recipient -> SKIPPED at planning time, still logged (BR18). */
  readonly state: 'QUEUED' | 'SKIPPED';
}

const HOUR_MS = 3_600_000;
const REMINDERS: readonly (readonly [EmailTemplate, number])[] = [
  ['appointment-reminder-24h', 24],
  ['appointment-reminder-1h', 1],
];
export const REMINDER_TEMPLATES: readonly EmailTemplate[] = REMINDERS.map(([template]) => template);

export function planEmails(
  type: AppointmentEventType,
  snapshot: ScheduleSnapshot,
  occurredAt: Date,
  now: Date,
): PlannedEmail[] {
  const recipient = snapshot.customerEmail;
  const email = (template: EmailTemplate, dueAt: Date): PlannedEmail => ({
    template,
    scheduleVersion: snapshot.version,
    recipient,
    dueAt,
    state: recipient ? 'QUEUED' : 'SKIPPED',
  });
  const start = Date.parse(snapshot.startAt);
  // A reminder whose time already passed is never enqueued (BR18).
  const reminders = () =>
    REMINDERS.map(([template, hours]) => email(template, new Date(start - hours * HOUR_MS))).filter(
      (mail) => mail.dueAt.getTime() > now.getTime(),
    );
  switch (type) {
    case 'appointment.created.v1':
      return [email('appointment-confirmation', occurredAt), ...reminders()];
    case 'appointment.rescheduled.v1':
      return reminders();
    case 'appointment.cancelled.v1':
      return snapshot.status === 'CANCELLED' ? [email('appointment-cancelled', occurredAt)] : [];
    case 'appointment.completed.v1':
      return [];
  }
}
