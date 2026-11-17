const test = require('node:test');
const assert = require('node:assert/strict');
const { renderEmail } = require('../dist/domain/templates');

const data = {
  customerName: 'Khách <b>Demo</b> & "bạn"',
  code: 'APT-0001',
  startAt: new Date('2026-11-20T03:00:00Z'),
};
const TEMPLATES = [
  'appointment-confirmation',
  'appointment-cancelled',
  'appointment-reminder-24h',
  'appointment-reminder-1h',
];

test('every template renders Vietnamese text with the time in Asia/Ho_Chi_Minh', () => {
  for (const template of TEMPLATES) {
    const email = renderEmail(template, data);
    assert.match(email.subject, /APT-0001/, template);
    assert.match(email.text, /10:00/, template); // 03:00Z = 10:00 VN
    assert.match(email.text, /20\/11\/2026/, template);
  }
});

test('customer-controlled text is HTML-escaped and never injected as markup', () => {
  const { html, text } = renderEmail('appointment-confirmation', data);
  assert.doesNotMatch(html, /<b>Demo<\/b>/);
  assert.match(html, /&lt;b&gt;Demo&lt;\/b&gt; &amp; &quot;bạn&quot;/);
  assert.match(text, /Khách <b>Demo<\/b>/); // plain text part is not HTML
});

test('subject cannot carry header injection from event data', () => {
  const email = renderEmail('appointment-cancelled', { ...data, code: 'APT\r\nBcc: x@evil.test' });
  assert.doesNotMatch(email.subject, /[\r\n]/);
});

test('unknown template is rejected', () => {
  assert.throws(() => renderEmail('appointment-unknown', data));
});
