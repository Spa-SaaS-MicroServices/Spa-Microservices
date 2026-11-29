import type { AppointmentEventType } from '../domain/email-plan';
import type { AppointmentEvent } from './ports';

/**
 * Strict runtime check of the four appointment events notification consumes, against
 * events.md §3 (schemaVersion 1, all properties required, no extra properties).
 * test/appointment-event.test.cjs keeps it in parity with ajv.
 */
export type ParsedAppointmentEvent =
  | { readonly ok: true; readonly event: AppointmentEvent }
  | { readonly ok: false; readonly eventId: string | null; readonly type: string };

const MAX_VND = 999_999_999;
const RATE_SCALE = 10_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i;
// Same pattern as ajv-formats "email" (fast mode).
const EMAIL =
  /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;
const APPOINTMENT_STATUSES = ['CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'NO_SHOW'];
const ITEM_STATUSES = ['PENDING', 'IN_PROGRESS', 'DONE', 'CANCELLED'];
const PAYLOAD_KEYS: Record<AppointmentEventType, readonly string[]> = {
  'appointment.created.v1': ['appointment'],
  'appointment.rescheduled.v1': ['appointment'],
  'appointment.cancelled.v1': ['appointment', 'cause', 'reason'],
  'appointment.completed.v1': ['appointment', 'completedAt', 'actorId'],
};
const ENVELOPE_KEYS = [
  'eventId',
  'type',
  'schemaVersion',
  'aggregateId',
  'aggregateVersion',
  'occurredAt',
  'tenantId',
  'requestId',
  'payload',
];
const APPOINTMENT_KEYS = [
  'id',
  'code',
  'tenantId',
  'branchId',
  'customerId',
  'customerName',
  'customerEmail',
  'startAt',
  'endAt',
  'status',
  'items',
  'depositMode',
  'depositAmount',
  'taxRate',
  'note',
  'version',
];
const ITEM_KEYS = [
  'id',
  'serviceId',
  'serviceName',
  'staffId',
  'staffName',
  'resourceIds',
  'unitPrice',
  'startAt',
  'endAt',
  'status',
  'serviceCommissionRate',
  'staffCommissionRate',
];

class SchemaViolation extends Error {}
type Fields = Record<string, unknown>;

function check(condition: boolean): void {
  if (!condition) throw new SchemaViolation();
}
function exactObject(value: unknown, keys: readonly string[]): Fields {
  check(typeof value === 'object' && value !== null && !Array.isArray(value));
  const fields = value as Fields;
  check(Object.keys(fields).length === keys.length && keys.every((k) => k in fields));
  return fields;
}
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const isDateTime = (v: unknown): v is string =>
  typeof v === 'string' && DATE_TIME.test(v) && !Number.isNaN(Date.parse(v));
const isString = (v: unknown): v is string => typeof v === 'string';
const isInt = (v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
// Compare with a decimal round-trip; binary division by 0.0001 rejects valid rates.
const isRate = (v: unknown): v is number =>
  typeof v === 'number' && v >= 0 && v <= 1 && Math.round(v * RATE_SCALE) / RATE_SCALE === v;
const isRateOrNull = (v: unknown) => v === null || isRate(v);

function item(value: unknown): void {
  const f = exactObject(value, ITEM_KEYS);
  check(isUuid(f.id) && isUuid(f.serviceId) && isUuid(f.staffId));
  check(isString(f.serviceName) && isString(f.staffName));
  check(Array.isArray(f.resourceIds) && f.resourceIds.every(isUuid));
  check(isInt(f.unitPrice, 0, MAX_VND) && isDateTime(f.startAt) && isDateTime(f.endAt));
  check(isString(f.status) && ITEM_STATUSES.includes(f.status));
  check(isRateOrNull(f.serviceCommissionRate) && isRateOrNull(f.staffCommissionRate));
}

function appointment(value: unknown): void {
  const f = exactObject(value, APPOINTMENT_KEYS);
  check(isUuid(f.id) && isUuid(f.tenantId) && isUuid(f.branchId) && isUuid(f.customerId));
  check(isString(f.code) && isString(f.customerName));
  check(f.customerEmail === null || (isString(f.customerEmail) && EMAIL.test(f.customerEmail)));
  check(isDateTime(f.startAt) && isDateTime(f.endAt));
  check(isString(f.status) && APPOINTMENT_STATUSES.includes(f.status));
  check(Array.isArray(f.items) && f.items.length >= 1);
  (f.items as unknown[]).forEach(item);
  check(f.depositMode === 'NONE' && f.depositAmount === 0 && isRate(f.taxRate));
  check(f.note === null || isString(f.note));
  check(isInt(f.version, 1));
}

function payload(type: AppointmentEventType, value: unknown): void {
  const f = exactObject(value, PAYLOAD_KEYS[type]);
  appointment(f.appointment);
  if (type === 'appointment.cancelled.v1') {
    check(f.cause === 'CUSTOMER' || f.cause === 'BRANCH');
    check(isString(f.reason) && f.reason.length >= 1);
  }
  if (type === 'appointment.completed.v1') check(isDateTime(f.completedAt) && isUuid(f.actorId));
}

export function parseAppointmentEvent(input: unknown): ParsedAppointmentEvent {
  const raw = typeof input === 'object' && input !== null ? (input as Fields) : {};
  const eventId = isUuid(raw.eventId) ? raw.eventId : null;
  const type = isString(raw.type) ? raw.type : 'unknown';
  try {
    const envelope = exactObject(input, ENVELOPE_KEYS);
    check(isString(envelope.type) && envelope.type in PAYLOAD_KEYS && envelope.schemaVersion === 1);
    check(isUuid(envelope.eventId) && isUuid(envelope.aggregateId));
    check(isUuid(envelope.tenantId) && isUuid(envelope.requestId));
    check(isInt(envelope.aggregateVersion, 1) && isDateTime(envelope.occurredAt));
    payload(envelope.type as AppointmentEventType, envelope.payload);
    return { ok: true, event: envelope as unknown as AppointmentEvent };
  } catch (error) {
    if (error instanceof SchemaViolation) return { ok: false, eventId, type };
    throw error;
  }
}
