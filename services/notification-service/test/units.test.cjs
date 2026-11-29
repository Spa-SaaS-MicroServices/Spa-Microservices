// Unit tests without DB/Redis: parser parity, consumer defects, dispatcher, log scope, worker.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const Ajv = require('ajv');
const addFormats = require('ajv-formats');
const { UnrecoverableError } = require('bullmq');
const { parseAppointmentEvent } = require('../dist/application/appointment-event');
const { NotificationConsumer } = require('../dist/application/notification-consumer');
const { EmailDispatcher } = require('../dist/application/dispatcher');
const { LogService } = require('../dist/application/log-service');
const { processEventJob } = require('../dist/infrastructure/event-worker');
const { NotificationError } = require('../dist/domain/errors');

const FIXTURES = join(__dirname, 'fixtures', 'events');
const load = (name) => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'));
const EVENTS_MD = join(__dirname, '..', '..', '..', 'docs', 'contracts', 'events.md');
const schema = JSON.parse(readFileSync(EVENTS_MD, 'utf8').match(/```json\s*\n([\s\S]*?)\n```/)[1]);
const ajv = new Ajv({ allErrors: true, strict: false, multipleOfPrecision: 8 });
addFormats(ajv);
const validate = ajv.compile(schema);
const NOTIFICATION_TYPES = [
  'appointment.created.v1',
  'appointment.rescheduled.v1',
  'appointment.cancelled.v1',
  'appointment.completed.v1',
];
const clone = (v) => JSON.parse(JSON.stringify(v));
const NOW = { now: () => new Date('2026-11-16T03:00:00Z') };

test('parser agrees with events.md JSON Schema on fixtures and mutations', () => {
  const base = load('cancelled-a-v3.json');
  const variants = readdirSync(FIXTURES)
    .filter((n) => n !== 'cases.json')
    .map((n) => [n, load(n)]);
  const mutate = (label, fn) => {
    const copy = clone(base);
    fn(copy);
    variants.push([label, copy]);
  };
  mutate('cause unknown', (e) => (e.payload.cause = 'SYSTEM'));
  mutate('reason missing', (e) => delete e.payload.reason);
  mutate('extra payload field', (e) => (e.payload.extra = 1));
  mutate('email invalid', (e) => (e.payload.appointment.customerEmail = 'x'));
  mutate('item-completed type', (e) => (e.type = 'appointment.item-completed.v1'));
  mutate('schemaVersion 2', (e) => (e.schemaVersion = 2));
  mutate('completed without completedAt', (e) => (e.type = 'appointment.completed.v1'));
  for (const [label, input] of variants) {
    const expected = validate(input) && NOTIFICATION_TYPES.includes(input.type);
    assert.equal(parseAppointmentEvent(input).ok, expected, label);
  }
});

function fakeStore() {
  const calls = { applied: [], quarantined: [] };
  return {
    calls,
    applyAppointmentEvent: async (event, plan) => {
      calls.applied.push({ event, plan });
      return 'APPLIED';
    },
    quarantine: async (entry) => calls.quarantined.push(entry),
  };
}

test('consumer quarantines defects with the right code and tenant attribution', async () => {
  const cases = [
    ['created-e-v1-tenant-mismatch.json', 'TENANT_MISMATCH', null],
    ['cancelled-g-v2-empty-reason.json', 'UNSUPPORTED_SCHEMA', null],
  ];
  const wrongStatus = load('created-a-v1.json');
  wrongStatus.payload.appointment.status = 'COMPLETED';
  const wrongVersion = load('created-a-v1.json');
  wrongVersion.aggregateVersion = 9;
  for (const [input, expected, tenant] of [
    ...cases.map(([n, c, t]) => [load(n), c, t]),
    [wrongStatus, 'INVALID_APPOINTMENT_STATE', wrongStatus.tenantId],
    [wrongVersion, 'AGGREGATE_MISMATCH', wrongVersion.tenantId],
  ]) {
    const store = fakeStore();
    assert.equal(await new NotificationConsumer(store, NOW).handle(input), 'QUARANTINED');
    assert.deepEqual(
      [store.calls.quarantined[0].errorCode, store.calls.quarantined[0].tenantId],
      [expected, tenant],
    );
    assert.equal(store.calls.applied.length, 0);
  }
  const store = fakeStore();
  assert.equal(
    await new NotificationConsumer(store, NOW).handle({ eventId: 'x' }),
    'UNIDENTIFIABLE',
  );
  assert.equal(store.calls.quarantined.length, 0);
});

test('consumer plans with the injected clock (past reminders dropped)', async () => {
  const store = fakeStore();
  const late = { now: () => new Date('2026-11-19T12:00:00Z') };
  await new NotificationConsumer(store, late).handle(load('created-a-v1.json'));
  assert.deepEqual(
    store.calls.applied[0].plan.map((m) => m.template),
    ['appointment-confirmation', 'appointment-reminder-1h'],
  );
});

function dispatcherWith(mailResult, claims) {
  const completed = [];
  const store = {
    dueRequests: async () => claims.map((c, i) => ({ id: `r${i}`, tenantId: 't' })),
    claim: async (tenantId, id) => {
      const claim = claims[Number(id.slice(1))];
      if (claim instanceof Error) throw claim;
      return claim;
    },
    complete: async (email, result) => completed.push([email.id, result]),
  };
  const sent = [];
  const mail = {
    send: async (message) => {
      sent.push(message);
      if (mailResult instanceof Error) throw mailResult;
      return mailResult;
    },
  };
  const dispatcher = new EmailDispatcher(store, mail, NOW, {
    batchSize: 10,
    leaseMs: 60000,
    messageIdDomain: 'spa.test',
  });
  return { dispatcher, completed, sent };
}
const claimed = (id) => ({
  id,
  tenantId: 't',
  template: 'appointment-confirmation',
  recipient: 'khach@example.com',
  attempt: 1,
  data: { customerName: 'Khách', code: 'APT-1', startAt: new Date('2026-11-20T03:00:00Z') },
});

test('dispatcher sends claimed rows with a stable Message-ID and records the result', async () => {
  const { dispatcher, completed, sent } = dispatcherWith({ kind: 'ACCEPTED' }, [
    claimed('a'),
    null,
  ]);
  assert.deepEqual(await dispatcher.runOnce(), { processed: 1, failures: 0 });
  assert.equal(sent[0].messageId, '<a@spa.test>');
  assert.equal(sent[0].to, 'khach@example.com');
  assert.deepEqual(completed, [['a', { kind: 'ACCEPTED' }]]);
});

test('dispatcher turns a throwing mail sender into UNKNOWN, never a retry', async () => {
  const { dispatcher, completed } = dispatcherWith(new Error('socket'), [claimed('a')]);
  await dispatcher.runOnce();
  assert.deepEqual(completed, [['a', { kind: 'UNKNOWN', errorCode: 'SEND_EXCEPTION' }]]);
});

test('one failing row does not stop the batch', async () => {
  const { dispatcher, completed } = dispatcherWith({ kind: 'ACCEPTED' }, [
    new Error('db'),
    claimed('b'),
  ]);
  assert.deepEqual(await dispatcher.runOnce(), { processed: 1, failures: 1 });
  assert.deepEqual(
    completed.map((c) => c[0]),
    ['b'],
  );
});

test('log scope: SA platform, TO tenant, BM own branch only, others forbidden', async () => {
  const scopes = [];
  const store = { logs: async (scope, filter) => (scopes.push([scope, filter]), { items: [] }) };
  const service = new LogService(store, {});
  const actor = (role, extra = {}) => ({ id: 'u', role, tenantId: 't', branchId: 'b1', ...extra });
  await service.logs(actor('SUPER_ADMIN', { tenantId: null, branchId: null }), {}, {});
  await service.logs(actor('TENANT_OWNER', { branchId: null }), { branchId: 'b2' }, {});
  await service.logs(actor('BRANCH_MANAGER'), {}, {});
  assert.deepEqual(
    scopes.map(([s]) => s),
    [
      { role: 'SUPER_ADMIN', tenantId: null, branchId: null },
      { role: 'TENANT_OWNER', tenantId: 't', branchId: null },
      { role: 'BRANCH_MANAGER', tenantId: 't', branchId: 'b1' },
    ],
  );
  const forbidden = (e) => e instanceof NotificationError && e.status === 403;
  await assert.rejects(service.logs(actor('BRANCH_MANAGER'), { branchId: 'b2' }, {}), forbidden);
  for (const role of ['RECEPTIONIST', 'STAFF', 'CUSTOMER'])
    await assert.rejects(service.logs(actor(role), {}, {}), forbidden);
});

test('worker gives up only on the last attempt and fails unidentifiable jobs', async () => {
  const calls = [];
  const consumer = (outcome) => ({
    handle: async () => {
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
    giveUp: async (data, attempts, code) => calls.push([attempts, code]),
  });
  const job = (made, attempts) => ({ data: {}, attemptsMade: made, opts: { attempts } });
  await assert.rejects(processEventJob(consumer(new Error('x')), job(3, 5)));
  assert.deepEqual(calls, []);
  await assert.rejects(processEventJob(consumer(new Error('x')), job(4, 5)));
  assert.deepEqual(calls, [[5, 'PROCESSING_FAILED']]);
  await assert.rejects(
    processEventJob(consumer('UNIDENTIFIABLE'), job(0, 5)),
    (e) => e instanceof UnrecoverableError,
  );
  assert.equal(await processEventJob(consumer('STALE'), job(0, 5)), 'STALE');
});

test('all four-decimal snapshot rates survive notification parsing', () => {
  for (let units = 0; units <= 10000; units++) {
    const event = load('cancelled-a-v3.json');
    const rate = units / 10000;
    event.payload.appointment.taxRate = rate;
    event.payload.appointment.items[0].serviceCommissionRate = rate;
    event.payload.appointment.items[0].staffCommissionRate = rate;
    assert.equal(parseAppointmentEvent(event).ok, true, `four-decimal rate ${rate}`);
  }
});
