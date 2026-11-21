const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const Ajv = require('ajv');
const addFormats = require('ajv-formats');
const {
  InvalidItemCompletedEvent,
  ItemCompletedConsumer,
  parseItemCompleted,
} = require('../dist/application/item-completed');
const fixture = require('./fixtures/item-completed.json');

test('sample matches the frozen event contract with valid four-place rates', () => {
  const contract = readFileSync(join(__dirname, '../../../docs/contracts/events.md'), 'utf8');
  const schema = JSON.parse(contract.match(/```json\s*\n([\s\S]*?)\n```/)[1]);
  const ajv = new Ajv({ strict: false, multipleOfPrecision: 8 });
  addFormats(ajv);
  const validate = ajv.compile(schema);
  assert.ok(validate(fixture), ajv.errorsText(validate.errors));
  const precise = structuredClone(fixture);
  precise.payload.item.staffCommissionRate = 0.0003;
  assert.ok(validate(precise), ajv.errorsText(validate.errors));
});

test('consumer hands the frozen snapshot calculation to a ledger once per event delivery', async () => {
  const rows = new Map();
  const consumer = new ItemCompletedConsumer({
    async recordCompletion(completion) {
      if (rows.has(completion.eventId)) return 'DUPLICATE';
      rows.set(completion.eventId, completion);
      return 'APPLIED';
    },
  });
  assert.equal(await consumer.handle(fixture), 'APPLIED');
  for (let delivery = 0; delivery < 5; delivery++) {
    assert.equal(await consumer.handle(fixture), 'DUPLICATE');
  }
  assert.equal(rows.size, 1);
  const original = rows.get(fixture.eventId);
  assert.equal(original.staffId, fixture.payload.item.staffId);
  assert.equal(original.branchId, fixture.payload.branchId);
  assert.deepEqual(original.commission, {
    baseAmount: 500_000,
    appliedRate: 0.1,
    rateSource: 'STAFF',
    amount: 50_000,
    payPeriod: '2026-12',
  });
});

test('zero staff rate overrides service rate and still reaches the inbox port', async () => {
  const event = structuredClone(fixture);
  event.payload.item.staffCommissionRate = 0;
  const consumer = new ItemCompletedConsumer({
    async recordCompletion(completion) {
      assert.equal(completion.eventId, event.eventId);
      assert.equal(completion.commission, null);
      return 'APPLIED';
    },
  });
  assert.equal(await consumer.handle(event), 'APPLIED');
});

test('null falls back to the service rate and VNĐ rounds correctly using four-place rates', () => {
  const event = structuredClone(fixture);
  event.payload.item.staffCommissionRate = null;
  event.payload.item.serviceCommissionRate = 0.0003;
  event.payload.item.unitPrice = 5000;
  const { commission } = parseItemCompleted(event);
  assert.equal(commission.rateSource, 'SERVICE');
  assert.equal(commission.amount, 2);
  event.payload.item.serviceCommissionRate = null;
  assert.equal(parseItemCompleted(event).commission, null);
});

test('unsupported schema, malformed snapshot or mismatched aggregate never touches the ledger', async () => {
  const consumer = new ItemCompletedConsumer({
    recordCompletion() {
      assert.fail('Sự kiện lỗi đã tới ledger');
    },
  });
  const changes = [
    (event) => {
      event.schemaVersion = 2;
    },
    (event) => {
      event.aggregateId = event.eventId;
    },
    (event) => {
      event.payload.item.status = 'IN_PROGRESS';
    },
    (event) => {
      event.payload.item.unitPrice = 1.5;
    },
    (event) => {
      event.payload.item.staffCommissionRate = 0.00031;
    },
    (event) => {
      event.payload.tenantId = event.tenantId;
    },
    (event) => {
      event.payload.completedAt = '2026-02-30T17:30:00Z';
    },
  ];
  for (const change of changes) {
    const event = structuredClone(fixture);
    change(event);
    await assert.rejects(consumer.handle(event), InvalidItemCompletedEvent);
  }
});
