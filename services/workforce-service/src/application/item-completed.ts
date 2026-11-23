import { commissionFromSnapshot, isCommissionRate } from '../domain/commission';

export const ITEM_COMPLETED = 'appointment.item-completed.v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i;
const envelopeKeys = [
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
const payloadKeys = ['appointmentId', 'branchId', 'customerId', 'item', 'completedAt', 'actorId'];
const itemKeys = [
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

export class InvalidItemCompletedEvent extends Error {
  constructor() {
    super('Sự kiện hoàn tất dịch vụ không hợp lệ');
  }
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new InvalidItemCompletedEvent();
}

function exactObject(value: unknown, keys: string[]) {
  check(typeof value === 'object' && value !== null && !Array.isArray(value));
  const fields = value as Record<string, unknown>;
  check(
    Object.keys(fields).length === keys.length && keys.every((key) => Object.hasOwn(fields, key)),
  );
  return fields;
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function isDateTime(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_TIME.test(value) || !Number.isFinite(Date.parse(value))) {
    return false;
  }
  const localDate = value.slice(0, 10);
  return new Date(`${localDate}T00:00:00Z`).toISOString().startsWith(localDate);
}

export function parseItemCompleted(input: unknown) {
  const event = exactObject(input, envelopeKeys);
  check(event.type === ITEM_COMPLETED && event.schemaVersion === 1);
  check(isUuid(event.eventId) && isUuid(event.aggregateId) && isUuid(event.tenantId));
  check(isUuid(event.requestId) && isDateTime(event.occurredAt));
  check(
    typeof event.aggregateVersion === 'number' &&
      Number.isSafeInteger(event.aggregateVersion) &&
      event.aggregateVersion >= 1,
  );

  const payload = exactObject(event.payload, payloadKeys);
  check(isUuid(payload.appointmentId) && isUuid(payload.branchId) && isUuid(payload.customerId));
  check(isUuid(payload.actorId) && isDateTime(payload.completedAt));

  const item = exactObject(payload.item, itemKeys);
  check(isUuid(item.id) && item.id.toLowerCase() === event.aggregateId.toLowerCase());
  check(isUuid(item.serviceId) && isUuid(item.staffId) && item.status === 'DONE');
  check(typeof item.serviceName === 'string' && typeof item.staffName === 'string');
  check(Array.isArray(item.resourceIds) && item.resourceIds.every(isUuid));
  check(isDateTime(item.startAt) && isDateTime(item.endAt));
  check(
    typeof item.unitPrice === 'number' &&
      Number.isInteger(item.unitPrice) &&
      item.unitPrice >= 0 &&
      item.unitPrice <= 999_999_999,
  );
  check(item.staffCommissionRate === null || isCommissionRate(item.staffCommissionRate));
  check(item.serviceCommissionRate === null || isCommissionRate(item.serviceCommissionRate));

  return {
    eventId: event.eventId.toLowerCase(),
    tenantId: event.tenantId.toLowerCase(),
    requestId: event.requestId.toLowerCase(),
    appointmentItemId: item.id.toLowerCase(),
    staffId: item.staffId.toLowerCase(),
    branchId: payload.branchId.toLowerCase(),
    actorId: payload.actorId.toLowerCase(),
    completedAt: payload.completedAt,
    commission: commissionFromSnapshot({
      unitPrice: item.unitPrice,
      staffRate: item.staffCommissionRate,
      serviceRate: item.serviceCommissionRate,
      completedAt: payload.completedAt,
    }),
  };
}

export type ItemCompletion = ReturnType<typeof parseItemCompleted>;

export class ItemCompletionScopeError extends Error {
  constructor() {
    super('Hồ sơ nhân sự của item không thuộc tenant trong sự kiện');
  }
}

export interface ItemCompletionLedger {
  // The adapter records inbox and the optional original commission in one transaction.
  recordCompletion(completion: ItemCompletion): Promise<'APPLIED' | 'DUPLICATE'>;
}

export class ItemCompletedConsumer {
  constructor(private readonly ledger: ItemCompletionLedger) {}

  async handle(input: unknown) {
    return this.ledger.recordCompletion(parseItemCompleted(input));
  }
}
