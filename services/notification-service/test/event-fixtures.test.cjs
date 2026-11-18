// Test vectors for the appointment-event consumer (T-M5-D3). This suite proves the
// fixtures and expected outcomes are self-consistent with events.md and BR18 so the
// consumer tests can rely on them. It does not exercise a consumer yet.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const Ajv = require('ajv');
const addFormats = require('ajv-formats');

const FIXTURES = join(__dirname, 'fixtures', 'events');
const EVENTS_MD = join(__dirname, '..', '..', '..', 'docs', 'contracts', 'events.md');
const SUITE_PREFIX = '76000000-';
const SHARED_PREFIXES = [
  '10000000-',
  '20000000-',
  '30000000-',
  '40000000-',
  '50000000-',
  '60000000-',
  '90000000-',
];
const HOUR_MS = 3_600_000;
const REMINDER_OFFSET_H = { 'appointment-reminder-24h': 24, 'appointment-reminder-1h': 1 };
const EFFECTS = ['QUEUED', 'SKIPPED_NO_RECIPIENT', 'SUPERSEDED_IF_NOT_SENT'];

const eventSchema = JSON.parse(
  readFileSync(EVENTS_MD, 'utf8').match(/```json\s*\n([\s\S]*?)\n```/)[1],
);
const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
const validateEnvelope = ajv.compile(eventSchema);

const load = (name) => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'));
const cases = load('cases.json');
const fixtureNames = readdirSync(FIXTURES).filter((n) => n !== 'cases.json');
const appliedEvents = (c) => c.deliveries.map(load).filter((_, i) => c.outcomes[i] === 'APPLIED');
const ms = (iso) => Date.parse(iso);

function collectUuids(value, found = []) {
  if (typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(value)) found.push(value);
  else if (value && typeof value === 'object')
    Object.values(value).forEach((v) => collectUuids(v, found));
  return found;
}

/** Reference of the inbox + latest-version rule (events.md §2) for one aggregate. */
function expectedOutcomes(events) {
  const seen = new Set();
  let highest = 0;
  return events.map((event) => {
    if (seen.has(event.eventId)) return 'DUPLICATE';
    seen.add(event.eventId);
    if (event.aggregateVersion <= highest) return 'STALE';
    highest = event.aggregateVersion;
    return 'APPLIED';
  });
}

test('every fixture is referenced by a case and every case file exists', () => {
  const referenced = new Set(cases.flatMap((c) => c.deliveries));
  assert.deepEqual([...referenced].sort(), [...fixtureNames].sort());
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  for (const c of cases) assert.equal(c.deliveries.length, c.outcomes.length, c.id);
});

test('fixtures use the shared seed IDs or the notification suite prefix only', () => {
  for (const name of fixtureNames) {
    for (const uuid of collectUuids(load(name))) {
      const allowed =
        uuid.startsWith(SUITE_PREFIX) || SHARED_PREFIXES.some((p) => uuid.startsWith(p));
      assert.ok(allowed, `${name}: ${uuid}`);
    }
  }
});

test('only the unsupported-schema case violates the event JSON Schema', () => {
  for (const c of cases) {
    for (const name of c.deliveries) {
      const valid = validateEnvelope(load(name));
      const expectInvalid = c.quarantineCode === 'UNSUPPORTED_SCHEMA';
      assert.equal(
        valid,
        !expectInvalid,
        `${c.id} ${name}: ${ajv.errorsText(validateEnvelope.errors)}`,
      );
    }
  }
});

test('declared outcomes follow the inbox + latest-aggregateVersion rule', () => {
  for (const c of cases.filter((x) => !x.quarantineCode)) {
    const events = c.deliveries.map(load);
    assert.equal(new Set(events.map((e) => e.aggregateId)).size, 1, `${c.id}: one aggregate`);
    for (const e of events) {
      assert.equal(e.tenantId, e.payload.appointment.tenantId, c.id);
      assert.equal(e.aggregateVersion, e.payload.appointment.version, c.id);
    }
    assert.deepEqual(c.outcomes, expectedOutcomes(events), c.id);
  }
});

test('reminders are due at startAt minus 24h/1h of the snapshot they were planned for', () => {
  for (const c of cases.filter((x) => x.emails)) {
    const byVersion = new Map(appliedEvents(c).map((e) => [e.aggregateVersion, e]));
    for (const mail of c.emails.filter((m) => REMINDER_OFFSET_H[m.template])) {
      const source = byVersion.get(mail.scheduleVersion);
      assert.ok(source, `${c.id}: no applied event v${mail.scheduleVersion}`);
      const expectedDue =
        ms(source.payload.appointment.startAt) - REMINDER_OFFSET_H[mail.template] * HOUR_MS;
      assert.equal(ms(mail.dueAt), expectedDue, `${c.id} ${mail.template}`);
      assert.ok(ms(mail.dueAt) > ms(source.occurredAt), `${c.id}: reminder in the past`);
    }
  }
});

test('reminders whose due time already passed are not planned (BR18)', () => {
  for (const c of cases.filter((x) => x.emails)) {
    for (const event of appliedEvents(c).filter((e) => e.type !== 'appointment.cancelled.v1')) {
      const planned = c.emails.filter((m) => m.scheduleVersion === event.aggregateVersion);
      for (const [template, hours] of Object.entries(REMINDER_OFFSET_H)) {
        const due = ms(event.payload.appointment.startAt) - hours * HOUR_MS;
        const isPlanned = planned.some((m) => m.template === template);
        if (event.type === 'appointment.completed.v1') assert.equal(isPlanned, false, c.id);
        else assert.equal(isPlanned, due > ms(event.occurredAt), `${c.id} ${template}`);
      }
    }
  }
});

test('confirmation only on created, cancellation email only on CANCELLED (not NO_SHOW)', () => {
  for (const c of cases.filter((x) => x.emails)) {
    const events = appliedEvents(c);
    const byVersion = new Map(events.map((e) => [e.aggregateVersion, e]));
    for (const mail of c.emails) {
      assert.ok(EFFECTS.includes(mail.effect), `${c.id}: ${mail.effect}`);
      const source = byVersion.get(mail.scheduleVersion);
      if (mail.template === 'appointment-confirmation') {
        assert.equal(source.type, 'appointment.created.v1', c.id);
        assert.equal(mail.dueAt, source.occurredAt, c.id);
      }
      if (mail.template === 'appointment-cancelled') {
        assert.equal(source.payload.appointment.status, 'CANCELLED', c.id);
        assert.equal(mail.dueAt, source.occurredAt, c.id);
      }
    }
    const cancelled = events.filter((e) => e.payload.appointment.status === 'CANCELLED');
    const cancelMails = c.emails.filter((m) => m.template === 'appointment-cancelled');
    assert.equal(cancelMails.length, cancelled.length, `${c.id}: cancel emails`);
  }
});

test('later applied versions supersede pending reminders; no recipient means SKIPPED', () => {
  for (const c of cases.filter((x) => x.emails)) {
    const events = appliedEvents(c);
    const latest = Math.max(...events.map((e) => e.aggregateVersion));
    const byVersion = new Map(events.map((e) => [e.aggregateVersion, e]));
    for (const mail of c.emails) {
      const recipient = byVersion.get(mail.scheduleVersion).payload.appointment.customerEmail;
      const isReminder = Boolean(REMINDER_OFFSET_H[mail.template]);
      let expected = 'QUEUED';
      if (recipient === null) expected = 'SKIPPED_NO_RECIPIENT';
      else if (isReminder && mail.scheduleVersion < latest) expected = 'SUPERSEDED_IF_NOT_SENT';
      else if (isReminder && byVersion.get(latest).payload.appointment.status !== 'CONFIRMED') {
        expected = 'SUPERSEDED_IF_NOT_SENT';
      }
      assert.equal(mail.effect, expected, `${c.id} ${mail.template} v${mail.scheduleVersion}`);
    }
  }
});

test('quarantine cases carry exactly the defect their code names', () => {
  for (const c of cases.filter((x) => x.quarantineCode)) {
    const [event] = c.deliveries.map(load);
    if (c.quarantineCode === 'TENANT_MISMATCH') {
      assert.equal(validateEnvelope(event), true, c.id);
      assert.notEqual(event.tenantId, event.payload.appointment.tenantId, c.id);
    } else if (c.quarantineCode === 'UNSUPPORTED_SCHEMA') {
      assert.equal(validateEnvelope(event), false, c.id);
    } else {
      assert.fail(`${c.id}: unknown quarantine code ${c.quarantineCode}`);
    }
  }
});
