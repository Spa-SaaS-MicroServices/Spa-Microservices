// Notification acceptance on real PostgreSQL/Redis (T-M5-D3 / IT08): consumer, dispatcher, /logs.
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
const { PgNotificationStore } = require('../dist/infrastructure/database/notification-store');
const { NotificationConsumer } = require('../dist/application/notification-consumer');
const { EmailDispatcher } = require('../dist/application/dispatcher');
const { NOTIFICATION_EVENTS_QUEUE } = require('../dist/infrastructure/event-worker');
const { createNotificationApp } = require('../dist/presentation/app');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const rootRequire = createRequire(path.join(ROOT, 'package.json'));
const YAML = rootRequire('yaml');
const Ajv = rootRequire('ajv');
const ajv = new Ajv({ strict: false, allErrors: true });
rootRequire('ajv-formats')(ajv);
const spec = YAML.parse(
  readFileSync(path.join(ROOT, 'docs', 'contracts', 'notification-service.openapi.yaml'), 'utf8'),
);
const logsSchema = spec.paths['/logs'].get.responses['200'].content['application/json'].schema;
const validateLogs = ajv.compile({ ...logsSchema, components: spec.components });
const FIXTURES = path.join(__dirname, 'fixtures', 'events');
const fixture = (name) => JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf8'));
const cases = fixture('cases.json');

const TENANT_A = '10000000-0000-4000-8000-000000000001';
const A1 = '20000000-0000-4000-8000-000000000001';
const A2 = '20000000-0000-4000-8000-000000000002';
const user = (n, role, tenantId, branchId) => ({
  id: `90000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  email: `u${n}@example.com`,
  role,
  tenantId,
  branchId,
  customerId: null,
  tokenVersion: 1,
});
const USERS = {
  sa: user(1, 'SUPER_ADMIN', null, null),
  toA: user(2, 'TENANT_OWNER', TENANT_A, null),
  bmA1: user(3, 'BRANCH_MANAGER', TENANT_A, A1),
  bmA2: user(10, 'BRANCH_MANAGER', TENANT_A, A2),
  rcA1: user(4, 'RECEPTIONIST', TENANT_A, A1),
};
const TENANT = {
  id: TENANT_A,
  name: 'An Nhiên',
  subdomain: 'annhien',
  status: 'ACTIVE',
  taxRate: 0.08,
  cancelWindowHours: 2,
};
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
function sign(u) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ ...u, sub: u.id, iat: now, exp: now + 900 })}`;
  return `${body}.${createHmac('sha256', process.env.JWT_SECRET).update(body).digest('base64url')}`;
}
const TABLES = 'notification_log, email_request, appointment_projection, inbox_event, dead_letter';
const at = (iso) => ({ now: () => new Date(iso) });
const EFFECT = (row) =>
  row.state === 'QUEUED'
    ? 'QUEUED'
    : row.last_error === 'NO_RECIPIENT'
      ? 'SKIPPED_NO_RECIPIENT'
      : 'SUPERSEDED_IF_NOT_SENT';

function memoryMail(result = { kind: 'ACCEPTED' }) {
  const sent = [];
  return {
    sent,
    result,
    async send(message) {
      sent.push(message);
      return typeof this.result === 'function' ? this.result(message) : this.result;
    },
  };
}

test('notification PostgreSQL/Redis/HTTP acceptance', { timeout: 180000 }, async (t) => {
  if (!/^notification_.+_test$/.test(process.env.DB_NAME ?? ''))
    throw new Error('Needs own *_test DB');
  const admin = new DataSource(databaseOptions('migration'));
  let runtime;
  let app;
  let queue;
  const identity = http.createServer((req, res) => {
    const match = /^\/internal\/access-context\/([0-9a-f-]+)$/.exec(req.url);
    const caller = match && Object.values(USERS).find((u) => u.id === match[1]);
    const ok = caller && req.headers['x-internal-token'] === process.env.INTERNAL_TOKEN;
    res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify(
        ok
          ? { user: caller, tenant: caller.tenantId ? TENANT : null, isActive: true }
          : { code: 'UNAUTHENTICATED', message: 'x', requestId: USERS.sa.id },
      ),
    );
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
    `SELECT format('CREATE ROLE notification_app LOGIN PASSWORD %L NOSUPERUSER NOBYPASSRLS', $1::text) AS sql`,
    [process.env.DB_PASSWORD],
  );
  await admin.query(sql);
  await admin.query('GRANT USAGE ON SCHEMA public TO notification_app');
  await admin.query(
    'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO notification_app',
  );
  await admin.runMigrations({ transaction: 'each' });
  runtime = new DataSource(databaseOptions('runtime'));
  await runtime.initialize();
  const store = new PgNotificationStore(runtime);
  const reset = () => admin.query(`TRUNCATE ${TABLES}`);
  const rows = (sqlText, params = []) => admin.query(sqlText, params);

  for (const c of cases) {
    await t.test(`${c.id} on PostgreSQL with runtime role: ${c.title}`, async () => {
      await reset();
      const outcomes = [];
      for (const name of c.deliveries) {
        const event = fixture(name);
        outcomes.push(await new NotificationConsumer(store, at(event.occurredAt)).handle(event));
      }
      assert.deepEqual(outcomes, c.outcomes);
      const letters = await rows('SELECT error_code FROM dead_letter');
      assert.deepEqual(
        letters.map((l) => l.error_code),
        c.quarantineCode ? [c.quarantineCode] : [],
      );
      const requests = await rows(
        `SELECT template, schedule_version, due_at, state, last_error FROM email_request
          ORDER BY schedule_version, template`,
      );
      const actual = requests.map((r) => ({
        template: r.template,
        scheduleVersion: r.schedule_version,
        dueAt: r.due_at.toISOString().replace('.000', ''),
        effect: EFFECT(r),
      }));
      const expected = [...(c.emails ?? [])].sort((a, b) =>
        `${a.scheduleVersion}${a.template}`.localeCompare(`${b.scheduleVersion}${b.template}`),
      );
      assert.deepEqual(actual, expected);
      const skipped = requests.filter((r) => r.state === 'SKIPPED').length;
      const skipLogs = await rows(
        `SELECT count(*)::int AS n FROM notification_log WHERE status = 'SKIPPED'`,
      );
      assert.equal(skipLogs[0].n, skipped, 'every SKIPPED request is logged');
    });
  }

  const dispatcher = (mail, iso) =>
    new EmailDispatcher(store, mail, at(iso), {
      batchSize: 20,
      leaseMs: 60000,
      messageIdDomain: 'spa.test',
    });
  const deliver = async (name) => {
    const event = fixture(name);
    return new NotificationConsumer(store, at(event.occurredAt)).handle(event);
  };
  const stateOf = async (template) =>
    (
      await rows('SELECT state, attempts, last_error FROM email_request WHERE template = $1', [
        template,
      ])
    )[0];

  await t.test('dispatcher sends only due rows once, logs SENT, never resends', async () => {
    await reset();
    await deliver('created-a-v1.json');
    const mail = memoryMail();
    await dispatcher(mail, '2026-11-19T03:30:00Z').runOnce(); // confirmation + 24h due, 1h not
    assert.deepEqual(mail.sent.map((m) => m.subject.split(' APT')[0]).sort(), [
      'Nhắc lịch hẹn ngày mai',
      'Xác nhận lịch hẹn',
    ]);
    assert.match(mail.sent[0].messageId, /^<[0-9a-f-]+@spa\.test>$/);
    await dispatcher(mail, '2026-11-19T03:31:00Z').runOnce();
    assert.equal(mail.sent.length, 2);
    assert.equal((await stateOf('appointment-reminder-1h')).state, 'QUEUED');
    const sentLogs = await rows(
      `SELECT count(*)::int AS n FROM notification_log WHERE status = 'SENT' AND sent_at IS NOT NULL`,
    );
    assert.equal(sentLogs[0].n, 2);
  });

  await t.test('two dispatchers racing deliver each email exactly once', async () => {
    await reset();
    await deliver('created-c-v1.json');
    const mail = memoryMail();
    await Promise.all([1, 2, 3].map(() => dispatcher(mail, '2026-11-16T03:01:00Z').runOnce()));
    assert.equal(mail.sent.length, 1);
  });

  await t.test(
    'a reminder older than the projection is skipped at send time, not sent',
    async () => {
      await reset();
      await deliver('created-d-v1.json');
      await admin.query(`UPDATE appointment_projection SET schedule_version = 9`);
      const mail = memoryMail();
      await dispatcher(mail, '2026-11-19T09:30:00Z').runOnce();
      assert.deepEqual(
        mail.sent.map((m) => m.subject.split(' APT')[0]),
        ['Xác nhận lịch hẹn'],
      );
      assert.deepEqual(await stateOf('appointment-reminder-24h'), {
        state: 'SKIPPED',
        attempts: 0,
        last_error: 'SUPERSEDED',
      });
    },
  );

  await t.test(
    'UNKNOWN (ambiguous timeout) -> FAILED with UNKNOWN log, no automatic resend',
    async () => {
      await reset();
      await deliver('created-c-v1.json');
      const mail = memoryMail({ kind: 'UNKNOWN', errorCode: 'ETIMEDOUT' });
      await dispatcher(mail, '2026-11-16T03:01:00Z').runOnce();
      await dispatcher(mail, '2026-11-17T03:01:00Z').runOnce();
      assert.equal(mail.sent.filter((m) => m.subject.startsWith('Xác nhận')).length, 1);
      assert.deepEqual(await stateOf('appointment-confirmation'), {
        state: 'FAILED',
        attempts: 1,
        last_error: 'ETIMEDOUT',
      });
      const [log] = await rows(
        `SELECT l.status, l.error_code FROM notification_log l JOIN email_request r ON r.id = l.email_request_id
        WHERE r.template = 'appointment-confirmation'`,
      );
      assert.deepEqual(log, { status: 'UNKNOWN', error_code: 'ETIMEDOUT' });
    },
  );

  await t.test('REJECTED retries with backoff, then succeeds', async () => {
    await reset();
    await deliver('created-c-v1.json');
    const mail = memoryMail({ kind: 'REJECTED', errorCode: 'SMTP_421' });
    await dispatcher(mail, '2026-11-16T03:01:00Z').runOnce();
    await dispatcher(mail, '2026-11-16T03:01:30Z').runOnce(); // still inside 60s backoff
    assert.equal(mail.sent.length, 1);
    assert.equal((await stateOf('appointment-confirmation')).state, 'QUEUED');
    mail.result = { kind: 'ACCEPTED' };
    await dispatcher(mail, '2026-11-16T03:03:00Z').runOnce();
    assert.equal(mail.sent.length, 2);
    assert.deepEqual(await stateOf('appointment-confirmation'), {
      state: 'SENT',
      attempts: 2,
      last_error: null,
    });
  });

  await t.test(
    'reminder that becomes due only after the appointment started is EXPIRED',
    async () => {
      await reset();
      await deliver('created-d-v1.json'); // starts 2026-11-20T09:00Z
      const mail = memoryMail();
      await dispatcher(mail, '2026-11-20T09:30:00Z').runOnce(); // outage: everything overdue
      assert.deepEqual(
        mail.sent.map((m) => m.subject.split(' APT')[0]),
        ['Xác nhận lịch hẹn'],
      );
      for (const template of ['appointment-reminder-24h', 'appointment-reminder-1h'])
        assert.deepEqual(await stateOf(template), {
          state: 'SKIPPED',
          attempts: 0,
          last_error: 'EXPIRED',
        });
    },
  );

  await t.test('permanent SMTP 5xx fails at once without retries', async () => {
    await reset();
    await deliver('created-c-v1.json');
    const mail = memoryMail({ kind: 'REJECTED', errorCode: 'SMTP_550' });
    await dispatcher(mail, '2026-11-16T03:01:00Z').runOnce();
    await dispatcher(mail, '2026-11-16T04:01:00Z').runOnce();
    assert.equal(mail.sent.length, 1);
    assert.deepEqual(await stateOf('appointment-confirmation'), {
      state: 'FAILED',
      attempts: 1,
      last_error: 'SMTP_550',
    });
  });

  await t.test(
    'crash after claim (lease expired) resolves to UNKNOWN without resending',
    async () => {
      await reset();
      await deliver('created-c-v1.json');
      const [due] = await store.dueRequests(new Date('2026-11-16T03:01:00Z'), 1);
      assert.ok(await store.claim(due.tenantId, due.id, new Date('2026-11-16T03:01:00Z'), 60000));
      const mail = memoryMail();
      await dispatcher(mail, '2026-11-16T03:05:00Z').runOnce();
      assert.equal(mail.sent.length, 0);
      assert.deepEqual(await stateOf('appointment-confirmation'), {
        state: 'FAILED',
        attempts: 1,
        last_error: 'LEASE_EXPIRED',
      });
    },
  );

  await new Promise((resolve) => identity.listen(0, '127.0.0.1', resolve));
  process.env.IDENTITY_URL = `http://127.0.0.1:${identity.address().port}`;
  app = await createNotificationApp({ mail: memoryMail(), dispatcher: false });
  await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  const call = async (route, as) => {
    const response = await fetch(`${base}${route}`, {
      headers: as ? { authorization: `Bearer ${sign(as)}` } : {},
    });
    return { status: response.status, body: await response.json() };
  };

  await t.test('BullMQ worker consumes appointment events into email requests', async () => {
    await reset();
    queue = new Queue(NOTIFICATION_EVENTS_QUEUE, {
      connection: { host: process.env.REDIS_HOST, port: Number(process.env.REDIS_PORT) },
    });
    const event = fixture('created-b-v1-no-email.json');
    await queue.add(event.type, event, { jobId: `notification-${event.eventId}`, attempts: 5 });
    let count = 0;
    for (let i = 0; i < 300 && count === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      count = (await rows('SELECT count(*)::int AS n FROM email_request'))[0].n;
    }
    assert.ok(count > 0, 'worker did not consume the event');
  });

  await t.test(
    'GET /logs follows the contract (recipient null allowed) and role scope',
    async () => {
      await reset();
      await deliver('created-a-v1.json');
      await deliver('created-b-v1-no-email.json');
      const sa = await call('/logs', USERS.sa);
      assert.equal(sa.status, 200);
      assert.ok(validateLogs(sa.body), ajv.errorsText(validateLogs.errors));
      assert.ok(sa.body.items.some((i) => i.recipient === null && i.status === 'SKIPPED'));
      const total = sa.body.total;
      assert.equal((await call('/logs', USERS.toA)).body.total, total);
      assert.equal((await call('/logs', USERS.bmA1)).body.total, total);
      assert.equal((await call('/logs', USERS.bmA2)).body.total, 0);
      assert.equal((await call(`/logs?branchId=${A1}`, USERS.bmA2)).status, 403);
      assert.equal((await call('/logs', USERS.rcA1)).status, 403);
      assert.equal((await call('/logs')).status, 401);
      const one = await call(
        `/logs?appointmentId=${fixture('created-a-v1.json').aggregateId}`,
        USERS.toA,
      );
      assert.equal(one.body.total, 3);
      for (const q of ['?foo=1', '?page=0x10', '?branchId=x'])
        assert.equal((await call(`/logs${q}`, USERS.toA)).status, 400, q);
      assert.deepEqual((await call('/health')).body, {
        status: 'ok',
        service: 'notification-service',
        mode: 'business',
      });
    },
  );
});
