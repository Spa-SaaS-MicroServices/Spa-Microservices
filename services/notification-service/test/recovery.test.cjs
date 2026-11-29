// Notification recovery, isolation and migration evidence (T-M5-D5 / IT08) on a fresh
// PostgreSQL 16 + Redis 7 with a scripted local SMTP server. The runner gives this suite
// its own containers.
const test = require('node:test');
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const { Queue } = require('bullmq');
const { databaseOptions } = require('../dist/infrastructure/database/config');
const { PgNotificationStore } = require('../dist/infrastructure/database/notification-store');
const { NotificationConsumer } = require('../dist/application/notification-consumer');
const { EmailDispatcher } = require('../dist/application/dispatcher');
const {
  NOTIFICATION_EVENTS_QUEUE,
  startEventWorker,
} = require('../dist/infrastructure/event-worker');
const { SmtpMailSender } = require('../dist/infrastructure/mail-sender');
const { createNotificationApp } = require('../dist/presentation/app');
const {
  A1,
  A2,
  B1,
  TABLES,
  TENANT_A,
  TENANT_B,
  USERS,
  ajv,
  at,
  fakeSmtp,
  fixture,
  identityStub,
  memoryMail,
  provisionRuntimeRole,
  redisContainer,
  sign,
  validateLogs,
  variantCreated,
  waitUntil,
} = require('./support.cjs');

const WAIT_MS = 30000;
const MINUTE = 60_000;
const PRODUCER_RETRY = { attempts: 5, backoff: { type: 'exponential', delay: 1000 } };
const INJECT_FAILURE = `
  CREATE OR REPLACE FUNCTION test_injected_failure() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'injected failure'; END $$`;
const plus = (iso, ms) => new Date(new Date(iso).getTime() + ms).toISOString();

test('notification recovery and isolation (T-M5-D5)', { timeout: 300000 }, async (t) => {
  if (process.env.DB_NAME !== 'notification_recovery_test')
    throw new Error('Recovery suite requires its own disposable notification_recovery_test DB');
  const admin = new DataSource(databaseOptions('migration'));
  const identity = identityStub();
  const smtp = await fakeSmtp();
  let runtime;
  let app;
  let queue;
  let worker;
  t.after(async () => {
    // Never leave Redis paused, even when an assertion failed mid-scenario.
    try {
      redisContainer('unpause');
    } catch {
      /* already running */
    }
    if (worker) await worker.close();
    if (queue) await queue.close();
    if (app) await app.close();
    if (runtime?.isInitialized) await runtime.destroy();
    if (admin.isInitialized) await admin.destroy();
    await smtp.close();
    identity.closeAllConnections();
    await new Promise((resolve) => identity.close(resolve));
  });
  await admin.initialize();
  await provisionRuntimeRole(admin);
  const rows = (sqlText, params = []) => admin.query(sqlText, params);
  const count = async (sqlText, params = []) => (await rows(sqlText, params))[0].n;
  const tableExists = (name) =>
    count(
      `SELECT count(*)::int AS n FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = $1`,
      [name],
    );

  await t.test('migration: fresh up, idempotent re-run, down only while empty', async () => {
    assert.equal(
      (await admin.runMigrations({ transaction: 'each' })).length,
      admin.migrations.length,
    );
    assert.deepEqual(await admin.runMigrations({ transaction: 'each' }), [], 'second run no-op');
    for (const migration of admin.migrations)
      await admin.undoLastMigration({ transaction: 'each' });
    assert.equal(await tableExists('email_request'), 0, 'down removed the schema on an empty DB');
    assert.equal(
      (await admin.runMigrations({ transaction: 'each' })).length,
      admin.migrations.length,
      'up again',
    );
    assert.equal(await tableExists('email_request'), 1);
  });

  runtime = new DataSource(databaseOptions('runtime'));
  await runtime.initialize();
  const store = new PgNotificationStore(runtime);
  const reset = async () => {
    await admin.query(`TRUNCATE ${TABLES}`);
    smtp.state.received.length = 0;
    smtp.state.behaviour = 'accept';
  };
  const consumerAt = (iso) => new NotificationConsumer(store, at(iso));
  const deliver = (event) => consumerAt(event.occurredAt).handle(event);
  const smtpSender = new SmtpMailSender({
    host: '127.0.0.1',
    port: smtp.port,
    secure: false,
    fromAddress: 'no-reply@spa.test',
    fromName: 'Spa',
    connectionTimeoutMs: 500,
    socketTimeoutMs: 500,
    transport: { ignoreTLS: true },
  });
  const dispatchAt = (iso, mail = smtpSender) =>
    new EmailDispatcher(store, mail, at(iso), {
      batchSize: 20,
      leaseMs: MINUTE,
      messageIdDomain: 'spa.test',
    }).runOnce();
  const requestOf = async (appointmentId, template) =>
    (
      await rows(
        `SELECT state, attempts, last_error FROM email_request
          WHERE appointment_id = $1 AND template = $2`,
        [appointmentId, template],
      )
    )[0];
  const logStatuses = async (appointmentId, template) =>
    (
      await rows(
        `SELECT l.status FROM notification_log l JOIN email_request r ON r.id = l.email_request_id
          WHERE r.appointment_id = $1 AND r.template = $2 ORDER BY l.attempt_no`,
        [appointmentId, template],
      )
    ).map((r) => r.status);
  const denied = (sql) => assert.rejects(runtime.query(sql), /permission denied|must be owner/);

  await t.test('runtime role: no bypass, no DDL, request identity and logs immutable', async () => {
    const [role] = await runtime.query(
      'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
    );
    assert.deepEqual(role, { rolsuper: false, rolbypassrls: false });
    await denied('CREATE TABLE evil (id int)');
    await denied('ALTER TABLE email_request DISABLE ROW LEVEL SECURITY');
    for (const column of ['recipient', 'template', 'tenant_id'])
      await denied(`UPDATE email_request SET ${column} = NULL`);
    await denied('UPDATE email_request SET due_at = now()');
    await denied(`UPDATE notification_log SET status = 'SENT'`);
    for (const table of ['email_request', 'notification_log', 'inbox_event', 'dead_letter'])
      await denied(`DELETE FROM ${table}`);
    await denied('TRUNCATE appointment_projection');
    await denied('INSERT INTO typeorm_migrations (timestamp, name) VALUES (1, $$x$$)');
  });

  const inContext = (context, work) =>
    runtime.transaction(async (manager) => {
      await manager.query(
        `SELECT set_config('app.role', $1, true), set_config('app.tenant_id', $2, true),
                set_config('app.branch_id', $3, true)`,
        [context.role ?? '', context.tenantId ?? '', context.branchId ?? ''],
      );
      return work(manager);
    });
  const visible = (context, sql, params = []) =>
    inContext(context, async (m) => (await m.query(sql, params))[0].n);
  const updatedRows = (result) => (Array.isArray(result[0]) ? result[0] : result);
  const tenantBEvent = variantCreated(40, { tenantId: TENANT_B, branchId: B1 });

  await t.test('row-level security isolates tenants, branches and the dispatcher', async () => {
    await reset();
    assert.equal(await deliver(fixture('created-c-v1.json')), 'APPLIED');
    assert.equal(await deliver(tenantBEvent), 'APPLIED');
    await dispatchAt('2026-11-16T03:01:00Z', memoryMail()); // both confirmations SENT
    const all = await count('SELECT count(*)::int AS n FROM email_request');
    assert.equal(all, 6);

    const q = 'SELECT count(*)::int AS n FROM email_request';
    const logs = 'SELECT count(*)::int AS n FROM notification_log';
    assert.equal(await visible({}, q), 0, 'no context');
    assert.equal(await visible({}, logs), 0, 'no context');
    assert.equal(await visible({ role: 'TENANT_OWNER', tenantId: TENANT_A }, q), 3);
    assert.equal(await visible({ role: 'TENANT_OWNER', tenantId: TENANT_B }, logs), 1);
    assert.equal(await visible({ role: 'BRANCH_MANAGER', tenantId: TENANT_A, branchId: A1 }, q), 3);
    assert.equal(await visible({ role: 'BRANCH_MANAGER', tenantId: TENANT_A, branchId: A2 }, q), 0);
    assert.equal(await visible({ role: 'RECEPTIONIST', tenantId: TENANT_A, branchId: A1 }, q), 0);
    assert.equal(
      await visible({ role: 'EVENT_WORKER', tenantId: TENANT_A }, `${q} WHERE tenant_id = $1`, [
        TENANT_B,
      ]),
      0,
    );

    // The dispatcher may only *read* due work (QUEUED/SENDING) across tenants; it cannot write.
    const later = new Date('2026-11-19T08:00:00Z'); // reminder due, appointment not started
    const [reminder] = await store.dueRequests(later, 1);
    assert.ok(await store.claim(reminder.tenantId, reminder.id, later, MINUTE)); // -> SENDING
    const dispatcher = { role: 'EMAIL_DISPATCHER' };
    assert.equal(await visible(dispatcher, `${q} WHERE state = 'QUEUED'`), 3);
    assert.equal(await visible(dispatcher, `${q} WHERE state = 'SENDING'`), 1);
    assert.equal(await visible(dispatcher, `${q} WHERE state = 'SENT'`), 0);
    assert.equal(await visible(dispatcher, q), 4, 'both tenants, only QUEUED/SENDING');
    const touched = await inContext(dispatcher, (m) =>
      m.query(`UPDATE email_request SET attempts = attempts RETURNING id`),
    );
    assert.equal(updatedRows(touched).length, 0);
    await assert.rejects(
      inContext({ role: 'EVENT_WORKER', tenantId: TENANT_A }, (m) =>
        m.query(
          `INSERT INTO inbox_event (tenant_id, event_id, consumer) VALUES ($1, gen_random_uuid(), 'x')`,
          [TENANT_B],
        ),
      ),
      /row-level security/,
    );
    // SENT is terminal: even the worker cannot move it back to QUEUED (no resend by replay).
    await assert.rejects(
      inContext({ role: 'EVENT_WORKER', tenantId: TENANT_A }, (m) =>
        m.query(`UPDATE email_request SET state = 'QUEUED' WHERE state = 'SENT'`),
      ),
      /trạng thái cuối/,
    );
  });

  await t.test('migration down refuses once data exists; data stays intact', async () => {
    const before = await count('SELECT count(*)::int AS n FROM email_request');
    assert.ok(before > 0);
    // The later platform migration is empty here and can be reverted safely.
    // Exercise the original notification migration's populated-data guard.
    for (let i = 1; i < admin.migrations.length; i++)
      await admin.undoLastMigration({ transaction: 'each' });
    await assert.rejects(admin.undoLastMigration({ transaction: 'each' }), /Không thể down/);
    assert.equal(await tableExists('email_request'), 1);
    assert.equal(await count('SELECT count(*)::int AS n FROM email_request'), before);
    assert.equal(
      (await admin.runMigrations({ transaction: 'each' })).length,
      admin.migrations.length - 1,
    );
  });

  await new Promise((resolve) => identity.listen(0, '127.0.0.1', resolve));
  process.env.IDENTITY_URL = `http://127.0.0.1:${identity.address().port}`;
  app = await createNotificationApp({ mail: memoryMail(), worker: false, dispatcher: false });
  await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  const call = async (route, as) => {
    const response = await fetch(`${base}${route}`, {
      headers: as ? { authorization: `Bearer ${sign(as)}` } : {},
    });
    return { status: response.status, body: await response.json() };
  };

  // Uses the two tenants' rows seeded by the row-level security test above.
  await t.test('GET /logs never shows another tenant', async () => {
    const sa = await call('/logs', USERS.sa);
    assert.ok(validateLogs(sa.body), ajv.errorsText(validateLogs.errors));
    assert.equal(sa.body.total, 6);
    const ownerA = await call('/logs', USERS.toA);
    const ownerB = await call('/logs', USERS.toB);
    assert.equal(ownerA.body.total + ownerB.body.total, 6);
    assert.ok(ownerA.body.items.every((i) => i.tenantId === TENANT_A));
    assert.ok(ownerB.body.items.every((i) => i.tenantId === TENANT_B));
    const guessed = await call(`/logs?appointmentId=${tenantBEvent.aggregateId}`, USERS.toA);
    assert.deepEqual([guessed.status, guessed.body.total], [200, 0]);
  });

  // Our own worker with a controllable consumer clock (the app worker uses wall-clock time).
  const clock = {
    iso: '2026-11-16T03:00:00Z',
    now() {
      return new Date(this.iso);
    },
  };
  worker = startEventWorker(new NotificationConsumer(store, clock), {
    host: process.env.REDIS_HOST,
    port: Number(process.env.REDIS_PORT),
  });
  queue = new Queue(NOTIFICATION_EVENTS_QUEUE, {
    connection: { host: process.env.REDIS_HOST, port: Number(process.env.REDIS_PORT) },
  });
  let jobSeq = 0;
  const enqueue = (event, options = PRODUCER_RETRY) =>
    queue.add(event.type, event, {
      jobId: `notification-${event.eventId}-${jobSeq++}`,
      ...options,
    });
  const finished = async (job) => {
    await waitUntil(async () => ['completed', 'failed'].includes(await job.getState()), WAIT_MS);
    return queue.getJob(job.id);
  };
  const outcome = async (event) => (await finished(await enqueue(event))).returnvalue;

  await t.test(
    'IT08: out-of-order events via BullMQ, SMTP down then up -> only the cancellation, once',
    async () => {
      await reset();
      const appointment = fixture('created-a-v1.json').aggregateId;
      clock.iso = '2026-11-18T03:00:00Z';
      await smtp.stop();
      try {
        assert.deepEqual(
          [
            await outcome(fixture('cancelled-a-v3.json')),
            await outcome(fixture('created-a-v1.json')),
            await outcome(fixture('rescheduled-a-v2.json')),
          ],
          ['APPLIED', 'STALE', 'STALE'],
        );
        assert.deepEqual(
          (await rows('SELECT template FROM email_request')).map((r) => r.template),
          ['appointment-cancelled'],
          'latest version wins: no confirmation or reminders for a cancelled appointment',
        );
        const t0 = '2026-11-18T03:01:00Z';
        await dispatchAt(t0); // SMTP down: connection refused is a definite non-delivery
        assert.deepEqual(await requestOf(appointment, 'appointment-cancelled'), {
          state: 'QUEUED',
          attempts: 1,
          last_error: 'SMTP_CONNECT_FAILED',
        });
      } finally {
        await smtp.start();
      }
      await dispatchAt(plus('2026-11-18T03:01:00Z', 30_000)); // still inside the 1-minute backoff
      assert.equal(smtp.state.received.length, 0);
      await dispatchAt(plus('2026-11-18T03:01:00Z', 2 * MINUTE));
      assert.equal(smtp.state.received.length, 1);
      assert.deepEqual(await requestOf(appointment, 'appointment-cancelled'), {
        state: 'SENT',
        attempts: 2,
        last_error: null,
      });
      assert.deepEqual(await logStatuses(appointment, 'appointment-cancelled'), ['FAILED', 'SENT']);
      await dispatchAt('2026-11-21T04:00:00Z');
      assert.equal(smtp.state.received.length, 1, 'nothing else is ever sent');
    },
  );

  await t.test(
    'IT08: in-order created -> SMTP down -> rescheduled: old reminders superseded, new sent once',
    async () => {
      await reset();
      const appointment = fixture('created-a-v1.json').aggregateId;
      const remindersOf = (version) =>
        rows(
          `SELECT template, state, last_error FROM email_request
            WHERE appointment_id = $1 AND schedule_version = $2 AND template LIKE '%reminder%'
            ORDER BY template`,
          [appointment, version],
        );
      clock.iso = '2026-11-16T03:00:00Z';
      assert.equal(await outcome(fixture('created-a-v1.json')), 'APPLIED');
      assert.equal((await remindersOf(1)).length, 2, 'v1 reminders queued');
      await smtp.stop();
      try {
        await dispatchAt('2026-11-16T03:01:00Z'); // confirmation attempt fails: SMTP down
        clock.iso = '2026-11-17T03:00:00Z';
        assert.equal(await outcome(fixture('rescheduled-a-v2.json')), 'APPLIED');
      } finally {
        await smtp.start();
      }
      assert.deepEqual(
        (await remindersOf(1)).map((r) => [r.state, r.last_error]),
        [
          ['SKIPPED', 'SUPERSEDED'],
          ['SKIPPED', 'SUPERSEDED'],
        ],
      );
      // Walk through every old and new reminder time; each send is to SMTP that is up again.
      for (const iso of [
        '2026-11-17T03:05:00Z', // confirmation retry
        '2026-11-19T03:30:00Z', // old 24h reminder time (v1, superseded)
        '2026-11-20T02:30:00Z', // old 1h reminder time (v1, superseded)
        '2026-11-20T03:30:00Z', // new 24h reminder (v2)
        '2026-11-21T02:30:00Z', // new 1h reminder (v2)
        '2026-11-22T00:00:00Z',
      ])
        await dispatchAt(iso);
      assert.deepEqual(
        await rows(
          `SELECT template, schedule_version, state FROM email_request
            WHERE state = 'SENT' ORDER BY due_at`,
        ),
        [
          { template: 'appointment-confirmation', schedule_version: 1, state: 'SENT' },
          { template: 'appointment-reminder-24h', schedule_version: 2, state: 'SENT' },
          { template: 'appointment-reminder-1h', schedule_version: 2, state: 'SENT' },
        ],
      );
      assert.equal(smtp.state.received.length, 3, 'each email delivered exactly once to SMTP');
      assert.deepEqual(await logStatuses(appointment, 'appointment-confirmation'), [
        'FAILED',
        'SENT',
      ]);
    },
  );

  await t.test(
    'IT08: SMTP down for good -> 5 attempts with backoff, then FAILED, no resend',
    async () => {
      await reset();
      const event = variantCreated(10);
      assert.equal(await deliver(event), 'APPLIED');
      const t0 = '2026-11-16T03:01:00Z';
      await smtp.stop();
      try {
        for (const minutes of [0, 1, 3, 7, 15, 60]) await dispatchAt(plus(t0, minutes * MINUTE));
      } finally {
        await smtp.start();
      }
      assert.deepEqual(await requestOf(event.aggregateId, 'appointment-confirmation'), {
        state: 'FAILED',
        attempts: 5,
        last_error: 'SMTP_CONNECT_FAILED',
      });
      assert.deepEqual(
        await logStatuses(event.aggregateId, 'appointment-confirmation'),
        Array(5).fill('FAILED'),
      );
      await dispatchAt(plus(t0, 120 * MINUTE));
      assert.equal(smtp.state.received.length, 0, 'a FAILED email is not resent when SMTP returns');
    },
  );

  await t.test('IT08: SMTP timeout after DATA -> UNKNOWN, never resent automatically', async () => {
    await reset();
    const event = variantCreated(11);
    assert.equal(await deliver(event), 'APPLIED');
    smtp.state.behaviour = 'hang-after-data';
    await dispatchAt('2026-11-16T03:01:00Z');
    smtp.state.behaviour = 'accept';
    assert.equal(smtp.state.received.length, 1, 'the server did receive the message');
    assert.equal((await requestOf(event.aggregateId, 'appointment-confirmation')).state, 'FAILED');
    assert.deepEqual(await logStatuses(event.aggregateId, 'appointment-confirmation'), ['UNKNOWN']);
    await dispatchAt('2026-11-16T05:00:00Z');
    assert.equal(
      smtp.state.received.length,
      1,
      'no automatic resend (at-least-once is not promised twice)',
    );
  });

  const requestsFor = (appointmentId) =>
    count('SELECT count(*)::int AS n FROM email_request WHERE appointment_id = $1', [
      appointmentId,
    ]);

  await t.test(
    'crash inside the consumer transaction: rollback, then BullMQ retry applies once',
    async () => {
      await reset();
      clock.iso = '2026-11-16T03:00:00Z';
      const event = variantCreated(30);
      await admin.query(INJECT_FAILURE);
      await admin.query(
        `CREATE TRIGGER test_injected_failure BEFORE INSERT ON email_request
         FOR EACH ROW EXECUTE FUNCTION test_injected_failure()`,
      );
      const job = await enqueue(event);
      try {
        const failedOnce = await waitUntil(
          async () => ((await queue.getJob(job.id))?.attemptsMade ?? 0) >= 1,
          WAIT_MS,
        );
        assert.ok(failedOnce !== null, 'first attempt did not fail');
        assert.equal(await requestsFor(event.aggregateId), 0);
        assert.equal(
          await count('SELECT count(*)::int AS n FROM inbox_event WHERE event_id = $1', [
            event.eventId,
          ]),
          0,
          'inbox rolled back with the requests',
        );
        assert.equal(
          await count(
            'SELECT count(*)::int AS n FROM appointment_projection WHERE appointment_id = $1',
            [event.aggregateId],
          ),
          0,
          'projection rolled back too',
        );
      } finally {
        await admin.query('DROP TRIGGER test_injected_failure ON email_request');
      }
      assert.equal((await finished(job)).returnvalue, 'APPLIED');
      assert.equal(await requestsFor(event.aggregateId), 3);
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
      const event = variantCreated(31);
      await admin.query(
        `CREATE TRIGGER test_injected_failure BEFORE INSERT ON email_request
         FOR EACH ROW EXECUTE FUNCTION test_injected_failure()`,
      );
      try {
        const job = await finished(
          await enqueue(event, { attempts: 2, backoff: { type: 'fixed', delay: 100 } }),
        );
        assert.equal(await job.getState(), 'failed');
        assert.equal(job.attemptsMade, 2);
      } finally {
        await admin.query('DROP TRIGGER test_injected_failure ON email_request');
      }
      assert.deepEqual(
        await rows('SELECT error_code, attempts FROM dead_letter WHERE event_id = $1', [
          event.eventId,
        ]),
        [{ error_code: 'PROCESSING_FAILED', attempts: 2 }],
      );
      assert.equal(await requestsFor(event.aggregateId), 0);
      // Operator re-drive after the fix: applied exactly once, a second re-drive is a duplicate.
      assert.equal(await deliver(event), 'APPLIED');
      assert.equal(await deliver(event), 'DUPLICATE');
      assert.equal(await requestsFor(event.aggregateId), 3);
    },
  );

  await t.test(
    'Redis outage: event intake stalls, due email still sent from the DB, worker resumes',
    async () => {
      await reset();
      clock.iso = '2026-11-16T03:00:00Z';
      const queued = variantCreated(20);
      assert.equal(await deliver(queued), 'APPLIED'); // already persisted before the outage
      // A delayed job becomes due while Redis is down: the worker cannot fetch it.
      const stalled = variantCreated(21);
      await enqueue(stalled, { ...PRODUCER_RETRY, delay: 1000 });
      redisContainer('pause');
      try {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        assert.equal(await requestsFor(stalled.aggregateId), 0, 'no intake without Redis');
        await dispatchAt('2026-11-16T03:01:00Z');
        assert.equal(smtp.state.received.length, 1, 'due email sent from the DB during the outage');
        assert.equal(
          (await requestOf(queued.aggregateId, 'appointment-confirmation')).state,
          'SENT',
        );
      } finally {
        redisContainer('unpause');
      }
      const resumed = await waitUntil(
        async () => (await requestsFor(stalled.aggregateId)) === 3,
        WAIT_MS,
      );
      assert.ok(resumed !== null, 'worker processed the stalled job after Redis came back');
      assert.equal(await outcome(stalled), 'DUPLICATE', 'inbox blocks the redelivery');
      assert.equal(await requestsFor(stalled.aggregateId), 3);
    },
  );
});
