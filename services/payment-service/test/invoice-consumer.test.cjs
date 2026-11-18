// Runs every PAY-E case of test/fixtures/events/cases.json through the consumer with an
// in-memory ledger that follows the same inbox/unique rules as the Postgres store.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { InvoiceConsumer } = require('../dist/application/invoice-consumer');

const FIXTURES = join(__dirname, 'fixtures', 'events');
const load = (name) => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'));
const cases = load('cases.json');

class MemoryLedger {
  constructor() {
    this.inbox = new Set();
    this.invoices = new Map();
    this.deadLetters = new Map();
  }
  async applyCompletedEvent(event, draft, attempts) {
    if (this.inbox.has(event.eventId)) return 'DUPLICATE_EVENT';
    const key = `${draft.tenantId}:${draft.appointmentId}`;
    const existing = this.invoices.get(key);
    // Mirrors the store: inbox + invoice, or inbox + conflict dead letter, atomically.
    this.inbox.add(event.eventId);
    if (!existing) {
      this.invoices.set(key, draft);
      return 'APPLIED';
    }
    const same =
      existing.branchId === draft.branchId &&
      existing.customerId === draft.customerId &&
      JSON.stringify(existing.amounts) === JSON.stringify(draft.amounts);
    if (same) return 'SAME_INVOICE';
    this.record({
      consumer: 'payment',
      eventId: event.eventId,
      tenantId: draft.tenantId,
      type: event.type,
      payload: event,
      errorCode: 'INVOICE_CONFLICT',
      attempts,
    });
    return 'CONFLICT';
  }
  async quarantine(entry) {
    this.quarantineCalls = (this.quarantineCalls ?? 0) + 1;
    this.record(entry);
  }
  record(entry) {
    const key = `${entry.consumer}:${entry.eventId}`;
    if (!this.deadLetters.has(key)) this.deadLetters.set(key, entry);
  }
}

for (const c of cases) {
  test(`${c.id}: ${c.title}`, async () => {
    const ledger = new MemoryLedger();
    const consumer = new InvoiceConsumer(ledger);
    const outcomes = [];
    for (const name of c.deliveries) outcomes.push(await consumer.handle(load(name)));
    assert.deepEqual(outcomes, c.outcomes);
    if (c.quarantineCode) {
      const codes = [...ledger.deadLetters.values()].map((d) => d.errorCode);
      assert.deepEqual(codes, [c.quarantineCode]);
      const [letter] = ledger.deadLetters.values();
      assert.equal(letter.consumer, 'payment');
      if (c.quarantineCode === 'TENANT_MISMATCH') assert.equal(letter.tenantId, null);
    } else {
      assert.equal(ledger.deadLetters.size, 0);
    }
    if (c.invoice) {
      assert.equal(ledger.invoices.size, 1);
      const [draft] = ledger.invoices.values();
      assert.deepEqual(
        {
          subtotal: draft.amounts.subtotal,
          taxAmount: draft.amounts.taxAmount,
          total: draft.amounts.total,
          amountDue: draft.amounts.amountDue,
          status: draft.amounts.settledOnCreate ? 'PAID' : 'UNPAID',
        },
        c.invoice,
      );
      const first = load(c.deliveries[0]);
      assert.equal(draft.sourceEventId, first.eventId);
      assert.equal(draft.customerId, first.payload.appointment.customerId);
    } else {
      assert.equal(ledger.invoices.size, 0);
    }
  });
}

test('conflict is quarantined by the ledger itself, not by a second write', async () => {
  const ledger = new MemoryLedger();
  const consumer = new InvoiceConsumer(ledger);
  await consumer.handle(load('completed-500k.json'));
  assert.equal(
    await consumer.handle(load('completed-500k-conflicting-price.json'), 3),
    'QUARANTINED',
  );
  assert.equal(ledger.quarantineCalls ?? 0, 0);
  const [letter] = ledger.deadLetters.values();
  assert.deepEqual([letter.errorCode, letter.attempts], ['INVOICE_CONFLICT', 3]);
});

test('unstorable service name is quarantined immediately instead of retried', async () => {
  const ledger = new MemoryLedger();
  const event = load('completed-500k.json');
  event.payload.appointment.items[0].serviceName = 'x'.repeat(121);
  assert.equal(await new InvoiceConsumer(ledger).handle(event), 'QUARANTINED');
  assert.equal([...ledger.deadLetters.values()][0].errorCode, 'INVOICE_INVALID_SERVICE_NAME');
  assert.equal(ledger.invoices.size, 0);
});

test('event without a valid eventId cannot be quarantined in DB and is reported as such', async () => {
  const ledger = new MemoryLedger();
  const consumer = new InvoiceConsumer(ledger);
  const broken = { ...load('completed-500k.json'), eventId: 'nope' };
  assert.equal(await consumer.handle(broken), 'UNIDENTIFIABLE');
  assert.equal(ledger.deadLetters.size, 0);
});

test('giving up after retries records PROCESSING_FAILED once with attempts', async () => {
  const ledger = new MemoryLedger();
  const consumer = new InvoiceConsumer(ledger);
  const event = load('completed-500k.json');
  await consumer.giveUp(event, 5, 'PROCESSING_FAILED');
  await consumer.giveUp(event, 5, 'PROCESSING_FAILED');
  const letters = [...ledger.deadLetters.values()];
  assert.equal(letters.length, 1);
  assert.equal(letters[0].attempts, 5);
  assert.equal(letters[0].errorCode, 'PROCESSING_FAILED');
  assert.equal(letters[0].tenantId, event.tenantId);
});

test('aggregateId that does not match the appointment is quarantined', async () => {
  const ledger = new MemoryLedger();
  const consumer = new InvoiceConsumer(ledger);
  const event = {
    ...load('completed-500k.json'),
    aggregateId: '75000000-0000-4000-8000-000000000999',
  };
  assert.equal(await consumer.handle(event), 'QUARANTINED');
  assert.equal([...ledger.deadLetters.values()][0].errorCode, 'AGGREGATE_MISMATCH');
});

test('unexpected ledger errors propagate so the worker can retry', async () => {
  const consumer = new InvoiceConsumer({
    applyCompletedEvent: async () => {
      throw new Error('db down');
    },
    quarantine: async () => {},
  });
  await assert.rejects(consumer.handle(load('completed-500k.json')), /db down/);
});
