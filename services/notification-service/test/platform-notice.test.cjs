const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePlatformNotice } = require('../dist/application/platform-notice');
const good = {
  eventId: '10000000-0000-4000-8000-000000000001',
  type: 'platform.notice-requested.v1',
  schemaVersion: 1,
  producer: 'identity-service',
  tenantId: '10000000-0000-4000-8000-000000000002',
  aggregateId: '10000000-0000-4000-8000-000000000002',
  occurredAt: '2026-11-29T00:00:00Z',
  payload: {
    recipient: 'test@example.com',
    subject: 'SpaSaaS',
    message: 'Test',
    kind: 'tenant-approve',
  },
};
test('platform event validates producer, tenant identity and safe bounded email fields', () => {
  assert.deepEqual(parsePlatformNotice(good), good);
  for (const mutation of [
    (v) => (v.producer = 'booking-service'),
    (v) => (v.aggregateId = v.eventId),
    (v) => (v.payload.recipient = 'bad'),
    (v) => (v.payload.subject = 'x\r\nBcc: injected@example.com'),
    (v) => (v.payload.message = 'x'.repeat(5001)),
    (v) => delete v.eventId,
    (v) => (v.schemaVersion = 2),
    (v) => (v.occurredAt = 'invalid'),
  ]) {
    const bad = structuredClone(good);
    mutation(bad);
    assert.throws(() => parsePlatformNotice(bad), /INVALID_PLATFORM_NOTICE/);
  }
});
