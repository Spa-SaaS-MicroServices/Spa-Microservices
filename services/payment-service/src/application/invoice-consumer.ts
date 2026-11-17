import { calculateInvoice, InvoiceRuleError, type InvoiceAmounts } from '../domain/invoice';
import { parseCompletedEvent } from './completed-event';
import {
  PAYMENT_CONSUMER,
  type AppointmentCompletedEvent,
  type ConsumerOutcome,
  type InvoiceLedger,
} from './ports';

type DefectCode = 'TENANT_MISMATCH' | 'AGGREGATE_MISMATCH' | 'INVALID_APPOINTMENT_STATE';

function defectOf(event: AppointmentCompletedEvent): DefectCode | null {
  const appointment = event.payload.appointment;
  if (event.tenantId !== appointment.tenantId) return 'TENANT_MISMATCH';
  if (event.aggregateId !== appointment.id) return 'AGGREGATE_MISMATCH';
  if (appointment.status !== 'COMPLETED') return 'INVALID_APPOINTMENT_STATE';
  return null;
}

/**
 * Consumer of `appointment.completed.v1` (ADR05, BR16/BR17, events.md §2).
 * Validation/business defects are quarantined immediately (no blind retry); unexpected
 * errors propagate so the transport can retry and finally call `giveUp`.
 */
export class InvoiceConsumer {
  constructor(private readonly ledger: InvoiceLedger) {}

  async handle(raw: unknown, attempts = 1): Promise<ConsumerOutcome> {
    const parsed = parseCompletedEvent(raw);
    if (!parsed.ok) {
      if (!parsed.eventId) return 'UNIDENTIFIABLE';
      return this.reject(parsed.eventId, null, parsed.type, raw, 'UNSUPPORTED_SCHEMA', attempts);
    }
    const event = parsed.event;
    const defect = defectOf(event);
    if (defect) {
      // A mismatched tenant is untrusted, so the dead letter is not attributed to it.
      const tenantId = defect === 'TENANT_MISMATCH' ? null : event.tenantId;
      return this.reject(event.eventId, tenantId, event.type, raw, defect, attempts);
    }
    let amounts: InvoiceAmounts;
    try {
      amounts = this.amountsOf(event);
    } catch (error) {
      if (!(error instanceof InvoiceRuleError)) throw error;
      return this.reject(event.eventId, event.tenantId, event.type, raw, error.code, attempts);
    }
    const appointment = event.payload.appointment;
    const draft = {
      tenantId: event.tenantId,
      appointmentId: appointment.id,
      branchId: appointment.branchId,
      customerId: appointment.customerId,
      sourceEventId: event.eventId,
      amounts,
    };
    const result = await this.ledger.applyCompletedEvent(event, draft, attempts);
    if (result === 'APPLIED') return 'APPLIED';
    // The ledger already recorded INVOICE_CONFLICT atomically with the inbox row.
    if (result === 'CONFLICT') return 'QUARANTINED';
    return 'DUPLICATE';
  }

  /** Called by the transport after the last retry failed. No-op without a valid eventId. */
  async giveUp(raw: unknown, attempts: number, errorCode: string): Promise<void> {
    const parsed = parseCompletedEvent(raw);
    const eventId = parsed.ok ? parsed.event.eventId : parsed.eventId;
    if (!eventId) return;
    const trusted = parsed.ok && defectOf(parsed.event) !== 'TENANT_MISMATCH';
    const tenantId = trusted && parsed.ok ? parsed.event.tenantId : null;
    const type = parsed.ok ? parsed.event.type : parsed.type;
    await this.reject(eventId, tenantId, type, raw, errorCode, attempts);
  }

  private amountsOf(event: AppointmentCompletedEvent): InvoiceAmounts {
    const appointment = event.payload.appointment;
    return calculateInvoice(
      appointment.items.map((item) => ({
        appointmentItemId: item.id,
        serviceName: item.serviceName,
        unitPrice: item.unitPrice,
        status: item.status,
      })),
      appointment.taxRate,
    );
  }

  private async reject(
    eventId: string,
    tenantId: string | null,
    type: string,
    payload: unknown,
    errorCode: string,
    attempts: number,
  ): Promise<ConsumerOutcome> {
    await this.ledger.quarantine({
      consumer: PAYMENT_CONSUMER,
      eventId,
      tenantId,
      type,
      payload,
      errorCode,
      attempts,
    });
    return 'QUARANTINED';
  }
}
