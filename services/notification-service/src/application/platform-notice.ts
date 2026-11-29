export interface PlatformNotice {
  eventId: string;
  type: 'platform.notice-requested.v1';
  schemaVersion: 1;
  producer: 'identity-service';
  tenantId: string;
  aggregateId: string;
  occurredAt: string;
  payload: { recipient: string; subject: string; message: string; kind: string };
}
/** Validate the producer contract before any persistence or SMTP side effect. */
export function parsePlatformNotice(value: unknown): PlatformNotice {
  const v = value as PlatformNotice;
  const uuid = (s: unknown) =>
    typeof s === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s);
  if (
    !v ||
    v.type !== 'platform.notice-requested.v1' ||
    v.schemaVersion !== 1 ||
    v.producer !== 'identity-service' ||
    !uuid(v.eventId) ||
    !uuid(v.tenantId) ||
    v.aggregateId !== v.tenantId ||
    !Number.isFinite(Date.parse(v.occurredAt)) ||
    !v.payload ||
    typeof v.payload.recipient !== 'string' ||
    v.payload.recipient.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.payload.recipient) ||
    typeof v.payload.subject !== 'string' ||
    !v.payload.subject.trim() ||
    v.payload.subject.length > 200 ||
    /[\r\n]/.test(v.payload.subject) ||
    typeof v.payload.message !== 'string' ||
    !v.payload.message.trim() ||
    v.payload.message.length > 5000 ||
    typeof v.payload.kind !== 'string' ||
    v.payload.kind.length > 40
  )
    throw new Error('INVALID_PLATFORM_NOTICE');
  return v;
}
