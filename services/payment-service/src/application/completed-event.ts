import type {
  AppointmentCompletedEvent,
  AppointmentItemSnapshot,
  AppointmentSnapshot,
} from './ports';

/**
 * Strict runtime check of `appointment.completed.v1` against events.md §3 (schemaVersion 1).
 * Every listed property is required and no extra property is allowed, mirroring the JSON
 * Schema; test/completed-event.test.cjs keeps it in parity with ajv.
 */
export type ParsedCompletedEvent =
  | { readonly ok: true; readonly event: AppointmentCompletedEvent }
  | { readonly ok: false; readonly eventId: string | null; readonly type: string };

const TYPE = 'appointment.completed.v1';
const MAX_VND = 999_999_999;
const RATE_SCALE = 10_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i;
// Same pattern as ajv-formats "email" (fast mode).
const EMAIL =
  /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;
const APPOINTMENT_STATUSES = ['CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'NO_SHOW'];
const ITEM_STATUSES = ['PENDING', 'IN_PROGRESS', 'DONE', 'CANCELLED'];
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
const PAYLOAD_KEYS = ['appointment', 'completedAt', 'actorId'];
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
const isRateOrNull = (v: unknown): v is number | null => v === null || isRate(v);

function item(value: unknown): AppointmentItemSnapshot {
  const f = exactObject(value, ITEM_KEYS);
  check(isUuid(f.id) && isUuid(f.serviceId) && isUuid(f.staffId));
  check(isString(f.serviceName) && isString(f.staffName));
  check(Array.isArray(f.resourceIds) && f.resourceIds.every(isUuid));
  check(isInt(f.unitPrice, 0, MAX_VND) && isDateTime(f.startAt) && isDateTime(f.endAt));
  check(isString(f.status) && ITEM_STATUSES.includes(f.status));
  check(isRateOrNull(f.serviceCommissionRate) && isRateOrNull(f.staffCommissionRate));
  return f as unknown as AppointmentItemSnapshot;
}

function appointment(value: unknown): AppointmentSnapshot {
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
  return f as unknown as AppointmentSnapshot;
}

export function parseCompletedEvent(input: unknown): ParsedCompletedEvent {
  const raw = typeof input === 'object' && input !== null ? (input as Fields) : {};
  const eventId = isUuid(raw.eventId) ? raw.eventId : null;
  const type = isString(raw.type) ? raw.type : 'unknown';
  try {
    const envelope = exactObject(input, ENVELOPE_KEYS);
    check(envelope.type === TYPE && envelope.schemaVersion === 1);
    check(isUuid(envelope.eventId) && isUuid(envelope.aggregateId));
    check(isUuid(envelope.tenantId) && isUuid(envelope.requestId));
    check(isInt(envelope.aggregateVersion, 1) && isDateTime(envelope.occurredAt));
    const payload = exactObject(envelope.payload, PAYLOAD_KEYS);
    appointment(payload.appointment);
    check(isDateTime(payload.completedAt) && isUuid(payload.actorId));
    return { ok: true, event: envelope as unknown as AppointmentCompletedEvent };
  } catch (error) {
    if (error instanceof SchemaViolation) return { ok: false, eventId, type };
    throw error;
  }
}
