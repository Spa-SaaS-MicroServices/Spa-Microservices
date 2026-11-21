// Payment acceptance on real PostgreSQL/Redis with a stub identity (T-M5-D2 / IT06 / IT12).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const { createHmac } = require('node:crypto');
const { createRequire } = require('node:module');
const { DataSource } = require('typeorm');
const { Queue } = require('bullmq');
const { databaseOptions } = require('../dist/infrastructure/database/config');
const { PgPaymentStore } = require('../dist/infrastructure/database/payment-store');
const { InvoiceConsumer } = require('../dist/application/invoice-consumer');
const { PAYMENT_EVENTS_QUEUE } = require('../dist/infrastructure/event-worker');
const { createPaymentApp } = require('../dist/presentation/app');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const rootRequire = createRequire(path.join(ROOT, 'package.json'));
const YAML = rootRequire('yaml');
const Ajv = rootRequire('ajv');
const ajv = new Ajv({ strict: false, allErrors: true });
rootRequire('ajv-formats')(ajv);
const spec = (name) =>
  YAML.parse(readFileSync(path.join(ROOT, 'docs', 'contracts', `${name}.openapi.yaml`), 'utf8'));
const paymentSpec = spec('payment-service');
const identitySpec = spec('identity-service');
// Same OpenAPI -> JSON Schema bridge as identity's integration test: `$ref` + `nullable`.
function jsonSchema(value) {
  if (Array.isArray(value)) return value.map(jsonSchema);
  if (!value || typeof value !== 'object') return value;
  if (value.$ref && value.nullable) {
    const { $ref, nullable, ...rest } = value;
    return { ...rest, anyOf: [{ $ref }, { type: 'null' }] };
  }
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, jsonSchema(child)]));
}
function responseValidator(specDoc, route, method, status) {
  const schema = specDoc.paths[route][method].responses[status].content['application/json'].schema;
  return ajv.compile(jsonSchema({ ...schema, components: specDoc.components }));
}
function assertContract(validate, body, label) {
  assert.ok(validate(body), `${label}: ${ajv.errorsText(validate.errors)}`);
}
const FIXTURES = path.join(__dirname, 'fixtures', 'events');
const fixture = (name) => JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf8'));
const cases = fixture('cases.json');

const TENANT_A = '10000000-0000-4000-8000-000000000001';
const TENANT_B = '10000000-0000-4000-8000-000000000002';
const A1 = '20000000-0000-4000-8000-000000000001';
const A2 = '20000000-0000-4000-8000-000000000002';
const B1 = '20000000-0000-4000-8000-000000000003';
const CUSTOMER = '30000000-0000-4000-8000-000000000001';
const CUSTOMER_2 = '30000000-0000-4000-8000-000000000009';
const user = (n, role, tenantId, branchId, customerId = null) => ({
  id: `90000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  email: `user${n}@example.com`,
  role,
  tenantId,
  branchId,
  customerId,
  tokenVersion: 1,
});
const USERS = {
  rcA1: user(4, 'RECEPTIONIST', TENANT_A, A1),
  bmA2: user(10, 'BRANCH_MANAGER', TENANT_A, A2),
  rcB1: user(11, 'RECEPTIONIST', TENANT_B, B1),
  toA: user(2, 'TENANT_OWNER', TENANT_A, null),
  cu: user(6, 'CUSTOMER', null, null, CUSTOMER),
  cu2: user(12, 'CUSTOMER', null, null, CUSTOMER_2),
  drifted: user(13, 'RECEPTIONIST', TENANT_A, A1),
};
const tenant = (id, subdomain) => ({
  id,
  name: subdomain,
  subdomain,
  status: 'ACTIVE',
  taxRate: 0.08,
  cancelWindowHours: 2,
});
const TENANTS = { [TENANT_A]: tenant(TENANT_A, 'annhien'), [TENANT_B]: tenant(TENANT_B, 'lotus') };
const BUSINESS_TABLES =
  'invoice_item, payment_transaction, invoice, inbox_event, dead_letter, idempotency_record, audit_log';

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function sign(u) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ ...u, sub: u.id, iat: now, exp: now + 900 })}`;
  return `${body}.${createHmac('sha256', process.env.JWT_SECRET).update(body).digest('base64url')}`;
}
function accessContext(u) {
  // "drifted" models a token whose claims no longer match identity (branch moved).
  const live = u === USERS.drifted ? { ...u, branchId: A2 } : u;
  return { user: live, tenant: TENANTS[u.tenantId] ?? null, isActive: true };
}

function tenantBEvent() {
  const event = JSON.parse(JSON.stringify(fixture('completed-500k.json')));
  const appointment = event.payload.appointment;
  event.eventId = '75000000-0000-4000-8000-000000000250';
  event.aggregateId = appointment.id = '75000000-0000-4000-8000-000000000050';
  event.tenantId = appointment.tenantId = TENANT_B;
  appointment.branchId = B1;
  appointment.customerId = CUSTOMER_2;
  appointment.items[0].id = '75000000-0000-4000-8000-000000000150';
  return event;
}

test('payment PostgreSQL/Redis/HTTP acceptance', { timeout: 180000 }, async (t) => {
  if (!/^payment_.+_test$/.test(process.env.DB_NAME ?? ''))
    throw new Error('Test requires own disposable payment_*_test DB');
  const admin = new DataSource(databaseOptions('migration'));
  let runtime;
  let app;
  let queue;
  let identityDown = false;
  const identity = http.createServer((req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (identityDown) return reply(500, {});
    const match = /^\/internal\/access-context\/([0-9a-f-]+)$/.exec(req.url);
    const caller = match && Object.values(USERS).find((u) => u.id === match[1]);
    const authorized =
      req.headers['x-internal-token'] === process.env.INTERNAL_TOKEN &&
      req.headers.authorization?.startsWith('Bearer ');
    if (!authorized || !caller)
      return reply(401, { code: 'UNAUTHENTICATED', message: 'x', requestId: USERS.cu.id });
    return reply(200, accessContext(caller));
  });
  t.after(async () => {
    if (queue) await queue.close();
    if (app) await app.close();
    if (runtime?.isInitialized) await runtime.destroy();
    if (admin.isInitialized) await admin.destroy();
    identity.closeAllConnections();
    await new Promise((resolve) => identity.close(resolve));
  });

  await admin.initialize();
  const [{ sql }] = await admin.query(
    `SELECT format('CREATE ROLE payment_app LOGIN PASSWORD %L NOSUPERUSER NOBYPASSRLS', $1::text) AS sql`,
    [process.env.DB_PASSWORD],
  );
  await admin.query(sql);
  await admin.query('REVOKE CONNECT ON DATABASE payment_integration_test FROM PUBLIC');
  await admin.query('GRANT CONNECT ON DATABASE payment_integration_test TO payment_app');
  await admin.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  await admin.query('GRANT USAGE ON SCHEMA public TO payment_app');
  // Same broad default privileges as docker/postgres-init.sh: the migration must narrow them.
  await admin.query(
    'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO payment_app',
  );
  await admin.runMigrations({ transaction: 'each' });
  runtime = new DataSource(databaseOptions('runtime'));
  await runtime.initialize();
  const store = new PgPaymentStore(runtime);
  const consumer = new InvoiceConsumer(store);
  const reset = () => admin.query(`TRUNCATE ${BUSINESS_TABLES}`);
  const count = async (sqlText, params = []) => (await admin.query(sqlText, params))[0].n;

  await t.test('stub identity speaks the identity AccessContext contract', () => {
    const validate = responseValidator(
      identitySpec,
      '/internal/access-context/{userId}',
      'get',
      '200',
    );
    for (const u of Object.values(USERS)) assertContract(validate, accessContext(u), u.email);
  });

  for (const c of cases) {
    await t.test(`${c.id} on PostgreSQL with runtime role: ${c.title}`, async () => {
      await reset();
      const outcomes = [];
      for (const name of c.deliveries) outcomes.push(await consumer.handle(fixture(name)));
      assert.deepEqual(outcomes, c.outcomes);
      const invoices = await admin.query(
        'SELECT status, subtotal::int, tax_amount::int, total::int, amount_due::int, paid_at FROM invoice',
      );
      if (c.invoice) {
        assert.equal(invoices.length, 1);
        const [row] = invoices;
        assert.deepEqual(
          {
            subtotal: row.subtotal,
            taxAmount: row.tax_amount,
            total: row.total,
            amountDue: row.amount_due,
            status: row.status,
          },
          c.invoice,
        );
        assert.equal(row.status === 'PAID', row.paid_at !== null);
      } else {
        assert.equal(invoices.length, 0);
      }
      const letters = await admin.query('SELECT error_code FROM dead_letter');
      assert.deepEqual(
        letters.map((l) => l.error_code),
        c.quarantineCode ? [c.quarantineCode] : [],
      );
      assert.equal(await count('SELECT count(*)::int AS n FROM payment_transaction'), 0);
    });
  }

  await t.test(
    'concurrent completed events for one appointment still give one invoice',
    async () => {
      await reset();
      const results = await Promise.all([
        consumer.handle(fixture('completed-500k.json')),
        consumer.handle(fixture('completed-500k-new-event-same-snapshot.json')),
        consumer.handle(fixture('completed-500k-conflicting-price.json')),
      ]);
      assert.equal(results.filter((r) => r === 'APPLIED').length, 1);
      assert.equal(await count('SELECT count(*)::int AS n FROM invoice'), 1);
      assert.equal(await count('SELECT count(*)::int AS n FROM inbox_event'), 3);
      assert.equal(
        await count('SELECT count(*)::int AS n FROM dead_letter'),
        results.filter((r) => r === 'QUARANTINED').length,
      );
    },
  );

  await new Promise((resolve) => identity.listen(0, '127.0.0.1', resolve));
  process.env.IDENTITY_URL = `http://127.0.0.1:${identity.address().port}`;
  app = await createPaymentApp();
  await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  const call = async (method, route, { as, body, key, headers = {} } = {}) => {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: {
        ...(as ? { authorization: `Bearer ${sign(as)}` } : {}),
        ...(key ? { 'idempotency-key': key } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };

  await t.test(
    'BullMQ worker: invoice within 5s, invalid schema quarantined, no eventId fails',
    async () => {
      await reset();
      queue = new Queue(PAYMENT_EVENTS_QUEUE, {
        connection: { host: process.env.REDIS_HOST, port: Number(process.env.REDIS_PORT) },
      });
      const enqueue = (event) =>
        queue.add(event.type, event, {
          jobId: `payment-${event.eventId}`,
          attempts: 5,
          backoff: { type: 'exponential', delay: 1000 },
        });
      const waitFor = async (sqlText, limitMs) => {
        const started = Date.now();
        while (Date.now() - started < limitMs) {
          if ((await count(sqlText)) > 0) return Date.now() - started;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return null;
      };
      const invoiceFor = (appointmentId) =>
        `SELECT count(*)::int AS n FROM invoice WHERE appointment_id = '${appointmentId}'`;
      // Warm-up absorbs cold worker/Redis connection time; the SLO is measured afterwards.
      await enqueue(fixture('completed-zero-total.json'));
      const warmUp = await waitFor(invoiceFor('75000000-0000-4000-8000-000000000002'), 30000);
      assert.ok(warmUp !== null, 'worker did not process the warm-up event');
      await enqueue(fixture('completed-500k.json'));
      const elapsed = await waitFor(invoiceFor('75000000-0000-4000-8000-000000000001'), 30000);
      assert.ok(elapsed !== null, 'invoice never created');
      assert.ok(elapsed <= 5000, `outbox->invoice took ${elapsed}ms (events.md SLO 5s)`);
      await enqueue(fixture('completed-schema-version-2.json'));
      const quarantined = await waitFor(
        `SELECT count(*)::int AS n FROM dead_letter WHERE error_code = 'UNSUPPORTED_SCHEMA'`,
        30000,
      );
      assert.ok(quarantined !== null, 'invalid schema not quarantined');
      const job = await queue.add(
        'broken',
        { eventId: 'nope' },
        { jobId: 'payment-broken', attempts: 5 },
      );
      let state = 'waiting';
      for (let i = 0; i < 300 && state !== 'failed'; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        state = await job.getState();
      }
      assert.equal(state, 'failed');
      assert.ok(
        (await queue.getJob('payment-broken')).attemptsMade <= 1,
        'unidentifiable job retried',
      );
      assert.equal(await count('SELECT count(*)::int AS n FROM dead_letter'), 1);
    },
  );

  await reset();
  for (const name of [
    'completed-500k.json',
    'completed-zero-total.json',
    'completed-two-done.json',
  ])
    assert.equal(await consumer.handle(fixture(name)), 'APPLIED');
  assert.equal(await consumer.handle(tenantBEvent()), 'APPLIED');
  const idOf = async (appointmentId) =>
    (await admin.query('SELECT id FROM invoice WHERE appointment_id = $1', [appointmentId]))[0].id;
  const appt = (n) => `75000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const invoice540 = await idOf(appt(1));
  const invoiceZero = await idOf(appt(2));
  const invoice864 = await idOf(appt(4));
  const invoiceB = await idOf(appt(50));

  await t.test('invoice reads follow the contract and caller scope', async () => {
    const list = responseValidator(paymentSpec, '/branches/{branchId}/invoices', 'get', '200');
    const detail = responseValidator(
      paymentSpec,
      '/branches/{branchId}/invoices/{invoiceId}',
      'get',
      '200',
    );
    const mine = responseValidator(paymentSpec, '/me/invoices', 'get', '200');
    const all = await call('GET', `/branches/${A1}/invoices`, { as: USERS.rcA1 });
    assert.equal(all.status, 200);
    assertContract(list, all.body, 'branch list');
    assert.equal(all.body.total, 3);
    const one = await call('GET', `/branches/${A1}/invoices?appointmentId=${appt(1)}`, {
      as: USERS.rcA1,
    });
    assert.equal(one.body.total, 1);
    assert.deepEqual(
      [one.body.items[0].subtotal, one.body.items[0].taxAmount, one.body.items[0].amountDue],
      [500000, 40000, 540000],
    );
    const none = await call('GET', `/branches/${A1}/invoices?appointmentId=${appt(99)}`, {
      as: USERS.rcA1,
    });
    assert.deepEqual([none.status, none.body.items], [200, []]);
    for (const query of [
      '?foo=1',
      '?pageSize=101',
      '?appointmentId=x',
      '?page=1e1',
      '?page=0x10',
    ]) {
      const bad = await call('GET', `/branches/${A1}/invoices${query}`, { as: USERS.rcA1 });
      assert.deepEqual([bad.status, bad.body.code], [400, 'VALIDATION_ERROR'], query);
    }
    const got = await call('GET', `/branches/${A1}/invoices/${invoice540}`, { as: USERS.rcA1 });
    assertContract(detail, got.body, 'detail');
    assert.equal(got.body.items[0].unitPrice, 500000);
    assert.equal(
      (await call('GET', `/branches/${B1}/invoices/${invoice540}`, { as: USERS.rcB1 })).status,
      404,
    );
    assert.equal((await call('GET', `/branches/${B1}/invoices`, { as: USERS.rcB1 })).body.total, 1);
    assert.equal((await call('GET', `/branches/${A1}/invoices`, { as: USERS.bmA2 })).status, 403);
    assert.equal((await call('GET', `/branches/${A2}/invoices`, { as: USERS.bmA2 })).body.total, 0);
    assert.equal((await call('GET', `/branches/${A1}/invoices`, { as: USERS.toA })).status, 403);
    assert.equal((await call('GET', `/branches/${A1}/invoices`, { as: USERS.cu })).status, 403);
    const own = await call('GET', '/me/invoices', { as: USERS.cu });
    assertContract(mine, own.body, 'me');
    assert.equal(own.body.total, 3);
    const other = await call('GET', '/me/invoices', { as: USERS.cu2 });
    assert.deepEqual(
      other.body.items.map((i) => i.id),
      [invoiceB],
    );
    assert.equal((await call('GET', '/me/invoices', { as: USERS.rcA1 })).status, 403);
  });

  await t.test('authentication fails closed', async () => {
    assert.equal((await call('GET', '/me/invoices')).status, 401);
    const forged = await call('GET', '/me/invoices', {
      headers: { authorization: `Bearer ${sign(USERS.cu).slice(0, -2)}xx` },
    });
    assert.equal(forged.status, 401);
    assert.equal(
      (await call('GET', `/branches/${A1}/invoices`, { as: USERS.drifted })).status,
      401,
    );
    identityDown = true;
    const down = await call('GET', '/me/invoices', { as: USERS.cu });
    identityDown = false;
    assert.deepEqual([down.status, down.body.code], [503, 'DEPENDENCY_UNAVAILABLE']);
    const health = await call('GET', '/health');
    assert.deepEqual(health.body, { status: 'ok', service: 'payment-service', mode: 'business' });
  });

  await t.test('settlement: server-priced, one per invoice, idempotent (IT06/IT12)', async () => {
    const route = (id) => `/branches/${A1}/invoices/${id}/payments`;
    const created = responseValidator(
      paymentSpec,
      '/branches/{branchId}/invoices/{invoiceId}/payments',
      'post',
      '201',
    );
    for (const [body, key] of [
      [{ method: 'CASH', amount: 1 }, 'key-amount-0001'],
      [{ method: 'VNPAY' }, 'key-method-0001'],
      [{ method: 'CASH' }, undefined],
      [{ method: 'CASH' }, 'short'],
    ]) {
      const bad = await call('POST', route(invoice864), { as: USERS.rcA1, body, key });
      assert.deepEqual(
        [bad.status, bad.body.code],
        [400, 'VALIDATION_ERROR'],
        JSON.stringify(body),
      );
    }
    const racers = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        call('POST', route(invoice864), {
          as: USERS.rcA1,
          body: { method: 'CASH' },
          key: `race-key-${i}-000`,
        }),
      ),
    );
    const winners = racers.filter((r) => r.status === 201);
    assert.equal(winners.length, 1);
    assertContract(created, winners[0].body, 'transaction');
    assert.equal(winners[0].body.amount, 864000);
    assert.deepEqual(
      racers.filter((r) => r.status !== 201).map((r) => r.body.code),
      Array(9).fill('INVOICE_ALREADY_PAID'),
    );
    const winnerKey = `race-key-${racers.indexOf(winners[0])}-000`;
    const replay = await call('POST', route(invoice864), {
      as: USERS.rcA1,
      body: { method: 'CASH' },
      key: winnerKey,
    });
    assert.deepEqual([replay.status, replay.body], [201, winners[0].body]);
    const conflict = await call('POST', route(invoice864), {
      as: USERS.rcA1,
      body: { method: 'CARD' },
      key: winnerKey,
    });
    assert.deepEqual([conflict.status, conflict.body.code], [409, 'IDEMPOTENCY_CONFLICT']);

    const sameKey = await Promise.all(
      Array.from({ length: 5 }, () =>
        call('POST', route(invoice540), {
          as: USERS.rcA1,
          body: { method: 'CARD' },
          key: 'same-key-540-000',
        }),
      ),
    );
    const ok = sameKey.filter((r) => r.status === 201);
    assert.ok(ok.length >= 1);
    assert.equal(new Set(ok.map((r) => r.body.id)).size, 1);
    for (const r of sameKey.filter((x) => x.status !== 201))
      assert.deepEqual([r.status, r.body.code], [409, 'REQUEST_IN_PROGRESS']);

    const zero = await call('POST', route(invoiceZero), {
      as: USERS.rcA1,
      body: { method: 'CASH' },
      key: 'zero-key-0001',
    });
    assert.deepEqual([zero.status, zero.body.code], [409, 'INVOICE_ALREADY_PAID']);
    const foreign = await call('POST', `/branches/${B1}/invoices/${invoice540}/payments`, {
      as: USERS.rcB1,
      body: { method: 'CASH' },
      key: 'foreign-key-0001',
    });
    assert.equal(foreign.status, 404);

    const ledger = await admin.query(
      'SELECT invoice_id, amount::int AS amount FROM payment_transaction ORDER BY amount',
    );
    assert.deepEqual(ledger, [
      { invoice_id: invoice540, amount: 540000 },
      { invoice_id: invoice864, amount: 864000 },
    ]);
    assert.equal(
      await count(
        `SELECT count(*)::int AS n FROM invoice WHERE status = 'PAID' AND paid_at IS NOT NULL`,
      ),
      3,
    );
    assert.equal(
      await count(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'invoice.settled'`),
      2,
    );
  });

  await t.test('transaction history by VN calendar day', async () => {
    const validate = responseValidator(
      paymentSpec,
      '/branches/{branchId}/transactions',
      'get',
      '200',
    );
    const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    const range = `?from=${today}&to=${today}`;
    const list = await call('GET', `/branches/${A1}/transactions${range}`, { as: USERS.rcA1 });
    assert.equal(list.status, 200);
    assertContract(validate, list.body, 'transactions');
    assert.equal(list.body.total, 2);
    for (const query of [
      `?from=${today}`,
      '?from=2026-11-17&to=2026-11-16',
      '?from=2026-02-30&to=2026-03-01',
    ]) {
      const bad = await call('GET', `/branches/${A1}/transactions${query}`, { as: USERS.rcA1 });
      assert.equal(bad.status, 400, query);
    }
    const scoped = await call('GET', `/branches/${A1}/transactions${range}`, { as: USERS.bmA2 });
    assert.equal(scoped.status, 403);
  });
});
