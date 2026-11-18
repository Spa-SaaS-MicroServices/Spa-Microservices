// Test vectors for the completed-event consumer (T-M5-D2). This suite proves the
// fixtures themselves are correct against the frozen event contract and BR16, so the
// consumer tests can rely on them. It does not exercise a consumer yet.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const Ajv = require('ajv');
const addFormats = require('ajv-formats');
const { calculateInvoice, InvoiceRuleError } = require('../dist/domain/invoice');

const FIXTURES = join(__dirname, 'fixtures', 'events');
const EVENTS_MD = join(__dirname, '..', '..', '..', 'docs', 'contracts', 'events.md');
const SUITE_PREFIX = '75000000-';
const SHARED_FIXTURE_PREFIXES = ['10000000-', '20000000-', '30000000-', '40000000-', '50000000-'];
const SHARED_FIXTURE_PREFIXES_ALL = [...SHARED_FIXTURE_PREFIXES, '60000000-', '90000000-'];

const eventSchema = JSON.parse(
  readFileSync(EVENTS_MD, 'utf8').match(/```json\s*\n([\s\S]*?)\n```/)[1],
);
const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
const validateEnvelope = ajv.compile(eventSchema);

const load = (name) => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'));
const cases = load('cases.json');
const fixtureNames = readdirSync(FIXTURES).filter((n) => n !== 'cases.json');

const billable = (event) =>
  event.payload.appointment.items.map((item) => ({
    appointmentItemId: item.id,
    serviceName: item.serviceName,
    unitPrice: item.unitPrice,
    status: item.status,
  }));
const invoiceOf = (event) => calculateInvoice(billable(event), event.payload.appointment.taxRate);

function collectUuids(value, found = []) {
  if (typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(value)) found.push(value);
  else if (value && typeof value === 'object')
    Object.values(value).forEach((v) => collectUuids(v, found));
  return found;
}

test('every fixture is referenced by a case and every case file exists', () => {
  const referenced = new Set(cases.flatMap((c) => c.deliveries));
  assert.deepEqual([...referenced].sort(), [...fixtureNames].sort());
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  for (const c of cases) assert.equal(c.deliveries.length, c.outcomes.length, c.id);
});

test('fixtures use the shared seed IDs or the payment suite prefix only', () => {
  for (const name of fixtureNames) {
    for (const uuid of collectUuids(load(name))) {
      const allowed =
        uuid.startsWith(SUITE_PREFIX) ||
        SHARED_FIXTURE_PREFIXES_ALL.some((p) => uuid.startsWith(p));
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

test('expected invoices match BR16 computed from each applied snapshot', () => {
  for (const c of cases.filter((x) => x.invoice)) {
    const applied = load(c.deliveries[c.outcomes.indexOf('APPLIED')]);
    const invoice = invoiceOf(applied);
    assert.deepEqual(
      {
        subtotal: invoice.subtotal,
        taxAmount: invoice.taxAmount,
        total: invoice.total,
        amountDue: invoice.amountDue,
        status: invoice.settledOnCreate ? 'PAID' : 'UNPAID',
      },
      c.invoice,
      c.id,
    );
  }
});

test('duplicate cases target the same appointment with an identical invoice', () => {
  for (const c of cases.filter((x) => x.outcomes.includes('DUPLICATE'))) {
    const [first, second] = c.deliveries.map(load);
    assert.equal(second.payload.appointment.id, first.payload.appointment.id, c.id);
    assert.deepEqual(invoiceOf(second), invoiceOf(first), c.id);
  }
});

test('quarantine cases carry exactly the defect their code names', () => {
  const byCode = {
    INVOICE_CONFLICT: (events) => {
      const [first, second] = events;
      assert.notEqual(second.eventId, first.eventId);
      assert.equal(second.payload.appointment.id, first.payload.appointment.id);
      assert.notDeepEqual(invoiceOf(second), invoiceOf(first));
    },
    TENANT_MISMATCH: ([event]) =>
      assert.notEqual(event.tenantId, event.payload.appointment.tenantId),
    INVALID_APPOINTMENT_STATE: ([event]) =>
      assert.notEqual(event.payload.appointment.status, 'COMPLETED'),
    INVOICE_NO_DONE_ITEM: ([event]) =>
      assert.throws(
        () => invoiceOf(event),
        (e) => e instanceof InvoiceRuleError && e.code === 'INVOICE_NO_DONE_ITEM',
      ),
    UNSUPPORTED_SCHEMA: ([event]) => assert.notEqual(event.schemaVersion, 1),
  };
  for (const c of cases.filter((x) => x.quarantineCode)) {
    const check = byCode[c.quarantineCode];
    assert.ok(check, `${c.id}: unknown quarantine code ${c.quarantineCode}`);
    check(c.deliveries.map(load));
  }
});

test('non-quarantined fixtures are internally consistent envelopes', () => {
  for (const c of cases.filter((x) => !x.quarantineCode)) {
    for (const event of c.deliveries.map(load)) {
      assert.equal(event.tenantId, event.payload.appointment.tenantId, c.id);
      assert.equal(event.aggregateId, event.payload.appointment.id, c.id);
      assert.equal(event.aggregateVersion, event.payload.appointment.version, c.id);
      assert.ok(
        SHARED_FIXTURE_PREFIXES.some((p) => event.tenantId.startsWith(p)),
        c.id,
      );
    }
  }
});
