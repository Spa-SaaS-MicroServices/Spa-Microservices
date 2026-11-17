// planEmails + supersede rule driven by the NOTI-E cases of test/fixtures/events/cases.json.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { planEmails, REMINDER_TEMPLATES } = require('../dist/domain/email-plan');

const FIXTURES = join(__dirname, 'fixtures', 'events');
const load = (name) => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'));
const cases = load('cases.json').filter((c) => c.emails);

/** Reference replay of one aggregate: inbox + latest version + supersede older reminders. */
function replay(c) {
  const requests = new Map();
  let latest = 0;
  const seen = new Set();
  for (const name of c.deliveries) {
    const event = load(name);
    if (seen.has(event.eventId) || event.aggregateVersion <= latest) continue;
    seen.add(event.eventId);
    latest = event.aggregateVersion;
    for (const r of requests.values()) {
      if (
        REMINDER_TEMPLATES.includes(r.template) &&
        r.state === 'QUEUED' &&
        r.scheduleVersion < latest
      )
        r.effect = 'SUPERSEDED_IF_NOT_SENT';
    }
    const now = new Date(event.occurredAt);
    for (const mail of planEmails(event.type, event.payload.appointment, now, now)) {
      const key = `${mail.template}@${mail.scheduleVersion}`;
      if (requests.has(key)) continue;
      requests.set(key, {
        ...mail,
        effect: mail.state === 'SKIPPED' ? 'SKIPPED_NO_RECIPIENT' : 'QUEUED',
      });
    }
  }
  return [...requests.values()]
    .map((r) => ({
      template: r.template,
      scheduleVersion: r.scheduleVersion,
      dueAt: r.dueAt.toISOString().replace('.000', ''),
      effect: r.effect,
    }))
    .sort((a, b) =>
      `${a.scheduleVersion}${a.template}`.localeCompare(`${b.scheduleVersion}${b.template}`),
    );
}
const sorted = (emails) =>
  [...emails].sort((a, b) =>
    `${a.scheduleVersion}${a.template}`.localeCompare(`${b.scheduleVersion}${b.template}`),
  );

for (const c of cases) {
  test(`${c.id}: ${c.title}`, () => {
    assert.deepEqual(replay(c), sorted(c.emails));
  });
}

test('recipient null plans SKIPPED rows that keep the recipient null', () => {
  const event = load('created-b-v1-no-email.json');
  const now = new Date(event.occurredAt);
  for (const mail of planEmails(event.type, event.payload.appointment, now, now)) {
    assert.equal(mail.state, 'SKIPPED');
    assert.equal(mail.recipient, null);
  }
});

test('reminders are judged against processing time, not the event time', () => {
  const event = load('created-a-v1.json');
  // start 2026-11-20T03:00Z: 24h mark 19T03:00Z (passed), 1h mark 20T02:00Z (still ahead)
  const late = new Date('2026-11-19T12:00:00Z');
  const plan = planEmails(event.type, event.payload.appointment, new Date(event.occurredAt), late);
  assert.deepEqual(
    plan.map((m) => m.template),
    ['appointment-confirmation', 'appointment-reminder-1h'],
  );
});
