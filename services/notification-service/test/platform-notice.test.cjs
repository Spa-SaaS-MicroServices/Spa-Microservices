const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePlatformNotice } = require('../dist/application/platform-notice');
const { renderPlatformEmail, platformLoginUrl } = require('../dist/domain/platform-email');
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

test('approval email guides onboarding without exposing internal approval notes or promising a new term', () => {
  const email = renderPlatformEmail(
    { ...good.payload, message: 'Spa Demo: oke. Trạng thái hiện tại: ACTIVE.' },
    platformLoginUrl('https://admin.example.com'),
  );
  for (const body of [email.text, email.html]) {
    assert.match(body, /Hồ sơ spa đã được duyệt/);
    assert.match(body, /Đăng nhập quản trị/);
    assert.match(body, /công bố lịch/);
    assert.match(body, /https:\/\/admin.example.com\/login/);
    assert.doesNotMatch(body, /oke|ACTIVE|kỳ hạn mới|đã thanh toán/);
  }
  assert.equal(email.subject, good.payload.subject);
  assert.match(email.html, /<html lang="vi">/);
  assert.match(email.html, /max-width:600px/);
  assert.doesNotMatch(email.html, /<script|<img|<link\b/);
});

test('non-approval notices preserve reasons, escape untrusted content and translate status in both formats', () => {
  const message =
    'Spa <img src=x onerror=alert(1)> & "Demo": bổ sung giấy phép. Trạng thái hiện tại: REJECTED.';
  for (const kind of [
    'tenant-reject',
    'tenant-suspend',
    'tenant-resume',
    'tenant-renewed',
    'future-kind',
    '__proto__',
  ]) {
    const email = renderPlatformEmail(
      { ...good.payload, kind, message },
      platformLoginUrl('http://localhost:5173'),
    );
    assert.match(email.text, /bổ sung giấy phép/);
    assert.match(email.text, /Trạng thái hiện tại: Chưa được duyệt/);
    assert.match(email.html, /&lt;img src=x onerror=alert\(1\)&gt; &amp; &quot;Demo&quot;/);
    assert.doesNotMatch(email.html, /<img\b|REJECTED/);
    assert.match(email.html, /href="http:\/\/localhost:5173\/login"/);
  }
});

test('login link uses configured HTTP(S) origin and rejects executable or credential-bearing URLs', () => {
  assert.equal(
    platformLoginUrl('https://admin.example.com/old?x=1#fragment'),
    'https://admin.example.com/login',
  );
  for (const base of [
    'javascript:alert(1)',
    'data:text/html,x',
    'file:///etc/passwd',
    'https://user:password@example.com',
    'not-a-url',
  ])
    assert.throws(() => platformLoginUrl(base));
});
