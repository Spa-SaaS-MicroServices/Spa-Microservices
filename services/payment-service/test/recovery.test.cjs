// Payment recovery, isolation and migration evidence (T-M5-D5 / IT06 / IT12) on a fresh
// PostgreSQL 16 + Redis 7. The runner gives this suite its own containers.
const test = require('node:test');
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const { Queue } = require('bullmq');
const { databaseOptions } = require('../dist/infrastructure/database/config');
const { PgPaymentStore } = require('../dist/infrastructure/database/payment-store');
const { InvoiceConsumer } = require('../dist/application/invoice-consumer');
const { PAYMENT_EVENTS_QUEUE } = require('../dist/infrastructure/event-worker');
const { createPaymentApp } = require('../dist/presentation/app');
const {
  A1,
  B1,
  BUSINESS_TABLES,
  CUSTOMER_2,
  TENANT_A,
  TENANT_B,
  USERS,
  fixture,
  httpClient,
  identityStub,
  provisionRuntimeRole,
  redisContainer,
  variantEvent,
  waitUntil,
} = require('./support.cjs');

const APPT_500K = '75000000-0000-4000-8000-000000000001';
const APPT_ZERO = '75000000-0000-4000-8000-000000000002';
const WAIT_MS = 30000;
const PRODUCER_RETRY = { attempts: 5, backoff: { type: 'exponential', delay: 1000 } };
// Raises inside the consumer/settlement transaction to model a crash after partial writes.
const INJECT_FAILURE = `
  CREATE OR REPLACE FUNCTION test_injected_failure() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'injected failure'; END $$`;

test('payment recovery and isolation (T-M5-D5)', { timeout: 300000 }, async (t) => {
  if (process.env.DB_NAME !== 'payment_recovery_test')
    throw new Error('Recovery suite requires its own disposable payment_recovery_test DB');
  const admin = new DataSource(databaseOptions('migration'));
  let runtime;
  let app;
  let queue;
  const identity = identityStub();
  t.after(async () => {
    // Never leave Redis paused, even when an assertion failed mid-scenario.
    try {
      redisContainer('unpause');
    } catch {
      /* already running */
    }
    if (queue) await queue.close();
    if (app) await app.close();
    if (runtime?.isInitialized) await runtime.destroy();
    if (admin.isInitialized) await admin.destroy();
    identity.closeAllConnections();
    await new Promise((resolve) => identity.close(resolve));
  });
  await admin.initialize();
  await provisionRuntimeRole(admin);
  const count = async (sqlText, params = []) => (await admin.query(sqlText, params))[0].n;
  const tableExists = (name) =>
    count(
      `SELECT count(*)::int AS n FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = $1`,
      [name],
    );

  await t.test('migration: fresh up, idempotent re-run, down only while empty', async () => {
    assert.equal((await admin.runMigrations({ transaction: 'each' })).length, 1);
    assert.deepEqual(await admin.runMigrations({ transaction: 'each' }), [], 'second run no-op');
    await admin.undoLastMigration({ transaction: 'each' });
    assert.equal(await tableExists('invoice'), 0, 'down removed the schema on an empty DB');
    assert.equal((await admin.runMigrations({ transaction: 'each' })).length, 1, 'up again');
    assert.equal(await tableExists('invoice'), 1);
  });

  runtime = new DataSource(databaseOptions('runtime'));
  await runtime.initialize();
  const consumer = new InvoiceConsumer(new PgPaymentStore(runtime));
  const reset = () => admin.query(`TRUNCATE ${BUSINESS_TABLES}`);
  const denied = (sql) => assert.rejects(runtime.query(sql), /permission denied|must be owner/);

  await t.test('runtime role: no bypass, no DDL, ledger and amounts immutable', async () => {
    const [role] = await runtime.query(
      'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
    );
    assert.deepEqual(role, { rolsuper: false, rolbypassrls: false });
    await denied('CREATE TABLE evil (id int)');
    await denied('ALTER TABLE invoice DISABLE ROW LEVEL SECURITY');
    await denied('UPDATE invoice SET total = 0');
    await denied('UPDATE invoice SET tenant_id = gen_random_uuid()');
    await denied('UPDATE payment_transaction SET amount = 0');
    await denied('UPDATE inbox_event SET consumer = $$x$$');
    for (const table of [
      'invoice',
      'invoice_item',
      'payment_transaction',
      'audit_log',
      'dead_letter',
    ])
      await denied(`DELETE FROM ${table}`);
    await denied('TRUNCATE inbox_event');
    await denied('INSERT INTO typeorm_migrations (timestamp, name) VALUES (1, $$x$$)');
  });

  const inContext = (context, work) =>
    runtime.transaction(async (manager) => {
      await manager.query(
        `SELECT set_config('app.role', $1, true), set_config('app.tenant_id', $2, true),
                set_config('app.branch_id', $3, true), set_config('app.customer_id', $4, true),
                set_config('app.user_id', $5, true)`,
        [
          context.role ?? '',
          context.tenantId ?? '',
          context.branchId ?? '',
          context.customerId ?? '',
          context.userId ?? '',
        ],
      );
      return work(manager);
    });
  const rcA1 = { role: 'RECEPTIONIST', tenantId: TENANT_A, branchId: A1, userId: USERS.rcA1.id };
  const updatedRows = (result) => (Array.isArray(result[0]) ? result[0] : result);

  await t.test('row-level security isolates tenants, branches and customers', async () => {
    await reset();
    assert.equal(await consumer.handle(fixture('completed-500k.json')), 'APPLIED');
    const foreign = variantEvent(1, { tenantId: TENANT_B, branchId: B1, customerId: CUSTOMER_2 });
    assert.equal(await consumer.handle(foreign), 'APPLIED');
    const [{ id: invoiceB }] = await admin.query('SELECT id FROM invoice WHERE tenant_id = $1', [
      TENANT_B,
    ]);
    assert.equal(await count('SELECT count(*)::int AS n FROM invoice'), 2);

    const visible = (context, sql, params = []) =>
      inContext(context, async (m) => (await m.query(sql, params))[0].n);
    assert.equal(await visible({}, 'SELECT count(*)::int AS n FROM invoice'), 0, 'no context');
    assert.equal(await visible(rcA1, 'SELECT count(*)::int AS n FROM invoice'), 1);
    assert.equal(
      await visible(rcA1, 'SELECT count(*)::int AS n FROM invoice WHERE id = $1', [invoiceB]),
      0,
    );
    assert.equal(
      await visible(
        { role: 'RECEPTIONIST', tenantId: TENANT_A, branchId: B1 },
        'SELECT count(*)::int AS n FROM invoice',
      ),
      0,
      'branch of another tenant',
    );
    assert.equal(
      await visible(
        { role: 'CUSTOMER', customerId: CUSTOMER_2 },
        'SELECT count(*)::int AS n FROM invoice',
      ),
      1,
    );
    assert.equal(
      await visible(
        { role: 'EVENT_WORKER', tenantId: TENANT_A },
        'SELECT count(*)::int AS n FROM inbox_event',
      ),
      1,
    );

    const settleForeign = await inContext(rcA1, (m) =>
      m.query(`UPDATE invoice SET status = 'PAID', paid_at = now() WHERE id = $1 RETURNING id`, [
        invoiceB,
      ]),
    );
    assert.equal(updatedRows(settleForeign).length, 0, 'cannot settle another tenant invoice');
    await assert.rejects(
      inContext({ role: 'EVENT_WORKER', tenantId: TENANT_A }, (m) =>
        m.query(
          `INSERT INTO inbox_event (tenant_id, event_id, consumer) VALUES ($1, gen_random_uuid(), 'x')`,
          [TENANT_B],
        ),
      ),
      /row-level security/,
    );
    await assert.rejects(
      inContext(rcA1, (m) => m.query('SET LOCAL row_security = off; SELECT count(*) FROM invoice')),
      /row-level security|row_security/,
    );
  });

  await t.test('migration down refuses once data exists; data stays intact', async () => {
    const before = await count('SELECT count(*)::int AS n FROM invoice');
    assert.ok(before > 0);
    await assert.rejects(admin.undoLastMigration({ transaction: 'each' }), /Không thể down/);
    assert.equal(await tableExists('invoice'), 1);
    assert.equal(await count('SELECT count(*)::int AS n FROM invoice'), before);
  });

  await new Promise((resolve) => identity.listen(0, '127.0.0.1', resolve));
  process.env.IDENTITY_URL = `http://127.0.0.1:${identity.address().port}`;
  app = await createPaymentApp();
  await app.listen(0, '127.0.0.1');
  const call = httpClient(`http://127.0.0.1:${app.getHttpServer().address().port}`);
  queue = new Queue(PAYMENT_EVENTS_QUEUE, {
    connection: { host: process.env.REDIS_HOST, port: Number(process.env.REDIS_PORT) },
  });
  let jobSeq = 0;
  const enqueue = (event, options = PRODUCER_RETRY) =>
    queue.add(event.type, event, { jobId: `payment-${event.eventId}-${jobSeq++}`, ...options });
  const invoiceOf = async (appointmentId) =>
    (
      await admin.query(
        `SELECT id, status, total::int AS total, paid_at FROM invoice WHERE appointment_id = $1`,
        [appointmentId],
      )
    )[0];
  const waitForInvoice = (appointmentId) =>
    waitUntil(async () => Boolean(await invoiceOf(appointmentId)), WAIT_MS);
  const finished = async (job) => {
    await waitUntil(async () => ['completed', 'failed'].includes(await job.getState()), WAIT_MS);
    return queue.getJob(job.id);
  };
  const settle = (invoiceId, key, method = 'CASH') =>
    call('POST', `/branches/${A1}/invoices/${invoiceId}/payments`, {
      as: USERS.rcA1,
      body: { method },
      key,
    });
  const transactionsOf = (invoiceId) =>
    count('SELECT count(*)::int AS n FROM payment_transaction WHERE invoice_id = $1', [invoiceId]);

  await t.test(
    'IT06: completed -> invoice -> two cashiers (same and different keys) -> one settlement',
    async () => {
      await reset();
      await enqueue(fixture('completed-500k.json'));
      assert.ok((await waitForInvoice(APPT_500K)) !== null, 'invoice not created from the queue');
      const invoice = await invoiceOf(APPT_500K);
      assert.deepEqual([invoice.status, invoice.total], ['UNPAID', 540000]);

      const attempts = await Promise.all([
        settle(invoice.id, 'it06-cashier-a'),
        settle(invoice.id, 'it06-cashier-b', 'CARD'),
        settle(invoice.id, 'it06-cashier-a'),
      ]);
      const created = attempts.filter((r) => r.status === 201);
      assert.ok(created.length >= 1);
      assert.equal(new Set(created.map((r) => r.body.id)).size, 1, 'one transaction id only');
      for (const r of attempts.filter((x) => x.status !== 201))
        assert.ok(
          ['INVOICE_ALREADY_PAID', 'REQUEST_IN_PROGRESS'].includes(r.body.code),
          r.body.code,
        );
      const winner = created[0].body;
      const winnerKey = winner.method === 'CARD' ? 'it06-cashier-b' : 'it06-cashier-a';
      const loserKey = winner.method === 'CARD' ? 'it06-cashier-a' : 'it06-cashier-b';
      const replay = await settle(invoice.id, winnerKey, winner.method);
      assert.deepEqual([replay.status, replay.body], [201, winner], 'lost response is replayed');
      const late = await settle(invoice.id, loserKey, winner.method === 'CARD' ? 'CASH' : 'CARD');
      assert.deepEqual([late.status, late.body.code], [409, 'INVOICE_ALREADY_PAID']);

      const paid = await invoiceOf(APPT_500K);
      assert.equal(paid.status, 'PAID');
      assert.ok(paid.paid_at, 'paidAt set');
      assert.deepEqual(await admin.query('SELECT amount::int AS amount FROM payment_transaction'), [
        { amount: 540000 },
      ]);

      // At-least-once delivery: the same event delivered again (new job) changes nothing.
      const again = await finished(await enqueue(fixture('completed-500k.json')));
      assert.equal(again.returnvalue, 'DUPLICATE');
      assert.equal(await count('SELECT count(*)::int AS n FROM invoice'), 1);
    },
  );

  // Deliberately continues from IT06: the conflicting event must arrive *after* payment.
  await t.test(
    'IT12: zero-total is PAID without a 0 transaction; conflicting completed after payment is quarantined',
    async () => {
      await enqueue(fixture('completed-zero-total.json'));
      assert.ok((await waitForInvoice(APPT_ZERO)) !== null);
      const zero = await invoiceOf(APPT_ZERO);
      assert.deepEqual([zero.status, zero.total], ['PAID', 0]);
      assert.ok(zero.paid_at);
      assert.equal(await transactionsOf(zero.id), 0);
      const pay = await settle(zero.id, 'it12-zero-key');
      assert.deepEqual([pay.status, pay.body.code], [409, 'INVOICE_ALREADY_PAID']);

      const paid = await invoiceOf(APPT_500K);
      const itemsBefore = await admin.query(
        'SELECT unit_price::int AS p, line_total::int AS t FROM invoice_item WHERE invoice_id = $1',
        [paid.id],
      );
      const conflict = await finished(
        await enqueue(fixture('completed-500k-conflicting-price.json')),
      );
      assert.equal(conflict.returnvalue, 'QUARANTINED');
      assert.equal(
        await count(
          `SELECT count(*)::int AS n FROM dead_letter WHERE error_code = 'INVOICE_CONFLICT'`,
        ),
        1,
      );
      assert.deepEqual(await invoiceOf(APPT_500K), paid, 'paid invoice untouched');
      assert.deepEqual(
        await admin.query(
          'SELECT unit_price::int AS p, line_total::int AS t FROM invoice_item WHERE invoice_id = $1',
          [paid.id],
        ),
        itemsBefore,
      );
      assert.equal(await transactionsOf(paid.id), 1);
    },
  );

  await t.test(
    'crash inside the consumer transaction: rollback, then BullMQ retry applies once',
    async () => {
      const event = variantEvent(2);
      await admin.query(INJECT_FAILURE);
      await admin.query(
        `CREATE TRIGGER test_injected_failure BEFORE INSERT ON invoice_item
         FOR EACH ROW EXECUTE FUNCTION test_injected_failure()`,
      );
      const job = await enqueue(event);
      try {
        const failedOnce = await waitUntil(
          async () => ((await queue.getJob(job.id))?.attemptsMade ?? 0) >= 1,
          WAIT_MS,
        );
        assert.ok(failedOnce !== null, 'first attempt did not fail');
        assert.equal(await invoiceOf(event.aggregateId), undefined, 'no partial invoice');
        assert.equal(
          await count('SELECT count(*)::int AS n FROM inbox_event WHERE event_id = $1', [
            event.eventId,
          ]),
          0,
          'inbox rolled back with the invoice',
        );
      } finally {
        await admin.query('DROP TRIGGER test_injected_failure ON invoice_item');
      }
      assert.ok((await waitForInvoice(event.aggregateId)) !== null, 'retry did not recover');
      const done = await finished(job);
      assert.equal(done.returnvalue, 'APPLIED');
      assert.equal(
        await count('SELECT count(*)::int AS n FROM invoice WHERE appointment_id = $1', [
          event.aggregateId,
        ]),
        1,
      );
      assert.equal(
        await count('SELECT count(*)::int AS n FROM dead_letter WHERE event_id = $1', [
          event.eventId,
        ]),
        0,
      );
    },
  );

  await t.test(
    'poison event: dead letter after the last attempt, later re-drive applies once',
    async () => {
      const event = variantEvent(3);
      await admin.query(
        `CREATE TRIGGER test_injected_failure BEFORE INSERT ON invoice_item
         FOR EACH ROW EXECUTE FUNCTION test_injected_failure()`,
      );
      try {
        const job = await finished(
          await enqueue(event, { attempts: 2, backoff: { type: 'fixed', delay: 100 } }),
        );
        assert.equal(await job.getState(), 'failed');
        assert.equal(job.attemptsMade, 2);
      } finally {
        await admin.query('DROP TRIGGER test_injected_failure ON invoice_item');
      }
      assert.deepEqual(
        await admin.query('SELECT error_code, attempts FROM dead_letter WHERE event_id = $1', [
          event.eventId,
        ]),
        [{ error_code: 'PROCESSING_FAILED', attempts: 2 }],
      );
      assert.equal(await invoiceOf(event.aggregateId), undefined);
      // Operator re-drive after the fix: applied exactly once, a second re-drive is a duplicate.
      assert.equal(await consumer.handle(event), 'APPLIED');
      assert.equal(await consumer.handle(event), 'DUPLICATE');
    },
  );

  await t.test(
    'crash inside the settlement transaction leaves nothing; same key then succeeds',
    async () => {
      const event = variantEvent(6);
      assert.equal(await consumer.handle(event), 'APPLIED');
      const appointmentId = event.aggregateId;
      const invoice = await invoiceOf(appointmentId);
      await admin.query(
        `CREATE TRIGGER test_injected_failure BEFORE INSERT ON audit_log
         FOR EACH ROW EXECUTE FUNCTION test_injected_failure()`,
      );
      let crashed;
      try {
        crashed = await settle(invoice.id, 'crash-key-0001');
      } finally {
        await admin.query('DROP TRIGGER test_injected_failure ON audit_log');
      }
      assert.equal(crashed.status, 503);
      assert.equal(await transactionsOf(invoice.id), 0);
      assert.equal((await invoiceOf(appointmentId)).status, 'UNPAID');
      assert.equal(
        await count(
          `SELECT count(*)::int AS n FROM idempotency_record WHERE key = 'crash-key-0001'`,
        ),
        0,
        'no stuck PENDING idempotency record',
      );
      const retry = await settle(invoice.id, 'crash-key-0001');
      assert.equal(retry.status, 201);
      assert.equal(retry.body.amount, 540000);
      assert.equal(await transactionsOf(invoice.id), 1);
    },
  );

  await t.test(
    'Redis outage: event intake stalls, cashier keeps working, worker resumes, inbox blocks replays',
    async () => {
      const offline = variantEvent(4);
      assert.equal(await consumer.handle(offline), 'APPLIED');
      const unpaid = await invoiceOf(offline.aggregateId);
      // A delayed job becomes due while Redis is down: the app's worker cannot fetch it.
      const after = variantEvent(5);
      await enqueue(after, { ...PRODUCER_RETRY, delay: 1000 });
      redisContainer('pause');
      try {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        assert.equal(await invoiceOf(after.aggregateId), undefined, 'no intake without Redis');
        const health = await call('GET', '/health');
        assert.deepEqual([health.status, health.body.mode], [200, 'business']);
        const paid = await settle(unpaid.id, 'redis-down-0001');
        assert.equal(paid.status, 201, 'settlement runs on PostgreSQL only');
      } finally {
        redisContainer('unpause');
      }
      assert.ok((await waitForInvoice(after.aggregateId)) !== null, 'worker did not resume');
      const replay = await finished(await enqueue(after));
      assert.equal(replay.returnvalue, 'DUPLICATE');
      assert.equal(
        await count('SELECT count(*)::int AS n FROM invoice WHERE appointment_id = $1', [
          after.aggregateId,
        ]),
        1,
      );
    },
  );
});
