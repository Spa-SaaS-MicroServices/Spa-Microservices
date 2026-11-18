import {
  planEmails,
  type AppointmentStatus,
  type AppointmentEventType,
} from '../domain/email-plan';
import { parseAppointmentEvent } from './appointment-event';
import {
  NOTIFICATION_CONSUMER,
  type AppointmentEvent,
  type Clock,
  type ConsumerOutcome,
  type NotificationStore,
} from './ports';

const EXPECTED_STATUS: Record<AppointmentEventType, readonly AppointmentStatus[]> = {
  'appointment.created.v1': ['CONFIRMED'],
  'appointment.rescheduled.v1': ['CONFIRMED'],
  'appointment.cancelled.v1': ['CANCELLED', 'NO_SHOW'],
  'appointment.completed.v1': ['COMPLETED'],
};

type DefectCode = 'TENANT_MISMATCH' | 'AGGREGATE_MISMATCH' | 'INVALID_APPOINTMENT_STATE';

function defectOf(event: AppointmentEvent): DefectCode | null {
  const appointment = event.payload.appointment;
  if (event.tenantId !== appointment.tenantId) return 'TENANT_MISMATCH';
  if (event.aggregateId !== appointment.id || event.aggregateVersion !== appointment.version)
    return 'AGGREGATE_MISMATCH';
  if (!EXPECTED_STATUS[event.type].includes(appointment.status)) return 'INVALID_APPOINTMENT_STATE';
  return null;
}

/**
 * Consumer of appointment created/rescheduled/cancelled/completed (BR18, events.md §1–2).
 * Defects are quarantined at once; unexpected errors propagate for transport retries.
 */
export class NotificationConsumer {
  constructor(
    private readonly store: NotificationStore,
    private readonly clock: Clock,
  ) {}

  async handle(raw: unknown, attempts = 1): Promise<ConsumerOutcome> {
    const parsed = parseAppointmentEvent(raw);
    if (!parsed.ok) {
      if (!parsed.eventId) return 'UNIDENTIFIABLE';
      await this.reject(parsed.eventId, null, parsed.type, raw, 'UNSUPPORTED_SCHEMA', attempts);
      return 'QUARANTINED';
    }
    const event = parsed.event;
    const defect = defectOf(event);
    if (defect) {
      // A mismatched tenant is untrusted, so the dead letter is not attributed to it.
      const tenantId = defect === 'TENANT_MISMATCH' ? null : event.tenantId;
      await this.reject(event.eventId, tenantId, event.type, raw, defect, attempts);
      return 'QUARANTINED';
    }
    const plan = planEmails(
      event.type,
      event.payload.appointment,
      new Date(event.occurredAt),
      this.clock.now(),
    );
    return this.store.applyAppointmentEvent(event, plan);
  }

  /** Called by the transport after the last retry failed. No-op without a valid eventId. */
  async giveUp(raw: unknown, attempts: number, errorCode: string): Promise<void> {
    const parsed = parseAppointmentEvent(raw);
    const eventId = parsed.ok ? parsed.event.eventId : parsed.eventId;
    if (!eventId) return;
    const trusted = parsed.ok && defectOf(parsed.event) !== 'TENANT_MISMATCH';
    const tenantId = trusted && parsed.ok ? parsed.event.tenantId : null;
    const type = parsed.ok ? parsed.event.type : parsed.type;
    await this.reject(eventId, tenantId, type, raw, errorCode, attempts);
  }

  private reject(
    eventId: string,
    tenantId: string | null,
    type: string,
    payload: unknown,
    errorCode: string,
    attempts: number,
  ): Promise<void> {
    return this.store.quarantine({
      consumer: NOTIFICATION_CONSUMER,
      eventId,
      tenantId,
      type,
      payload,
      errorCode,
      attempts,
    });
  }
}
