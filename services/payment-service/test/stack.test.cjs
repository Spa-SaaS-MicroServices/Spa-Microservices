// Cross-service acceptance for checkout (#34): run through `pnpm --filter @spa/payment-service test:stack`.
// Real booking outbox → BullMQ → payment/notification workers, real identity JWT, scripted SMTP.
// Tests run in file order and share state (login → staff/shifts → IT06 → IT08 → SENT → IT09);
// running one test alone (--test-name-pattern) is not supported.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { Client } = require('pg');

const REQUIRED = [
  'IDENTITY_URL',
  'CATALOG_URL',
  'WORKFORCE_URL',
  'BOOKING_URL',
  'PAYMENT_URL',
  'NOTIFICATION_URL',
  'SMTP_CONTROL_URL',
  'REDIS_CONTAINER',
  'STACK_NOW',
];
for (const key of REQUIRED)
  if (!process.env[key]) throw new Error(`Chạy qua test:stack (thiếu ${key})`);
const URLS = {
  identity: process.env.IDENTITY_URL,
  catalog: process.env.CATALOG_URL,
  workforce: process.env.WORKFORCE_URL,
  booking: process.env.BOOKING_URL,
  payment: process.env.PAYMENT_URL,
  notification: process.env.NOTIFICATION_URL,
};
const id = (prefix, n) => `${prefix}000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TENANT = id('10', 1);
const A1 = id('20', 1);
const MASSAGE = id('40', 1);
const MASSAGE_PRICE = 500000;
const VAT = 40000; // identity seed: tenant taxRate 0.08
const INVOICE_SLA_MS = 5000; // AC #34: invoice ≤ 5 s after checkout while healthy
const POLL_MS = 200;
const EVENT_WAIT_MS = 15_000;
const RETRY_BASE_MS = 60_000; // notification-store: first SMTP retry after 60 s
const SMTP_SOCKET_TIMEOUT_MS = 20_000; // mail-sender default: hang after DATA → UNKNOWN
const OUTBOX_MAX_BACKOFF_MS = 30_000; // booking dispatcher ceiling
const SETTLE_MS = 3000; // time for a duplicate delivery to land before counting side effects

// ---- time (Asia/Ho_Chi_Minh is UTC+7, no DST) -------------------------------------------------
const VN_OFFSET_MS = 7 * 3_600_000;
const vietnamDate = (instant) =>
  new Date(instant.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
const addDays = (date, days) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const at = (date, time) => new Date(`${date}T${time}:00+07:00`).toISOString();
// Catalog seed published D and D+1 (D = tomorrow from STACK_NOW); D+2 is a holiday.
const D = addDays(vietnamDate(new Date(process.env.STACK_NOW)), 1);
const D3 = addDays(D, 3);
const D4 = addDays(D, 4);

const tokens = {};
const state = {};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function call(service, method, path, { as, body, key = randomUUID() } = {}) {
  const response = await fetch(`${URLS[service]}${path}`, {
    method,
    signal: AbortSignal.timeout(15_000),
    headers: {
      ...(as ? { authorization: `Bearer ${tokens[as]}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(method !== 'GET' && as ? { 'idempotency-key': key } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
const ok = (response, status, label) =>
  assert.equal(response.status, status, `${label}: ${JSON.stringify(response.body)}`);

async function smtp(action, method = 'POST') {
  const response = await fetch(`${process.env.SMTP_CONTROL_URL}/${action}`, { method });
  assert.equal(response.status, 200, `smtp ${action}`);
  return (await response.json()).value;
}
/** Email request ids the SMTP server got DATA for (one entry per message). */
const smtpReceived = () => smtp('received', 'GET');
const deliveries = async (emailId) =>
  (await smtpReceived()).filter((received) => received === emailId).length;

/** Polls until `probe` returns a truthy value; fails with the label after `timeoutMs`. */
async function until(label, probe, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Hết thời gian chờ: ${label}`);
    await wait(POLL_MS);
  }
}

async function inspect(database, sql, params = []) {
  const db = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: 'postgres',
    password: process.env.DB_INSPECT_PASSWORD,
    database,
  });
  await db.connect();
  try {
    return (await db.query(sql, params)).rows;
  } finally {
    await db.end();
  }
}

// ---- booking flow helpers ----------------------------------------------------------------------
async function book(date, time) {
  const hold = await call('booking', 'POST', '/me/slot-holds', {
    as: 'CU',
    body: {
      tenantId: TENANT,
      branchId: A1,
      date,
      startAt: at(date, time),
      items: [{ serviceId: MASSAGE }],
    },
  });
  ok(hold, 201, `hold ${date} ${time}`);
  const confirmed = await call('booking', 'POST', '/me/appointments', {
    as: 'CU',
    body: { holdId: hold.body.id },
  });
  ok(confirmed, 201, `confirm ${date} ${time}`);
  return confirmed.body;
}

/** Front desk: check-in → each item IN_PROGRESS → DONE → check-out (HTTP 202). */
async function complete(appointment) {
  const base = `/branches/${A1}/appointments/${appointment.id}`;
  ok(await call('booking', 'POST', `${base}/check-in`, { as: 'RC', body: {} }), 200, 'check-in');
  for (const item of appointment.items)
    for (const status of ['IN_PROGRESS', 'DONE'])
      ok(
        await call('booking', 'PATCH', `${base}/items/${item.id}/status`, {
          as: 'RC',
          body: { status },
        }),
        200,
        `item ${status}`,
      );
  const checkout = await call('booking', 'POST', `${base}/check-out`, { as: 'RC', body: {} });
  ok(checkout, 202, 'check-out');
  return Date.now();
}

async function invoicesOf(appointmentId) {
  const response = await call(
    'payment',
    'GET',
    `/branches/${A1}/invoices?appointmentId=${appointmentId}`,
    { as: 'RC' },
  );
  ok(response, 200, 'invoices by appointment');
  return response.body.items;
}
const firstInvoice = async (appointmentId) => (await invoicesOf(appointmentId))[0] ?? null;

async function emailsOf(appointmentId) {
  const response = await call('notification', 'GET', `/logs?appointmentId=${appointmentId}`, {
    as: 'BM',
  });
  ok(response, 200, 'email logs');
  return response.body.items;
}
const byTemplate = (emails, template) => emails.filter((e) => e.template === template);
const emailOf = async (appointmentId, template) =>
  byTemplate(await emailsOf(appointmentId), template)[0] ?? null;
const statesOf = async (appointmentId, template) =>
  byTemplate(await emailsOf(appointmentId), template)
    .map((e) => e.status)
    .sort();

const sendLog = (appointmentId, template) =>
  inspect(
    'notification_db',
    `SELECT l.status, l.attempt_no, l.error_code, l.sent_at
       FROM notification_log l JOIN email_request r ON r.id = l.email_request_id
      WHERE r.appointment_id = $1 AND r.template = $2 ORDER BY l.attempt_no`,
    [appointmentId, template],
  );

function redis(action) {
  const result = spawnSync('docker', [action, process.env.REDIS_CONTAINER], { encoding: 'utf8' });
  assert.equal(result.status, 0, `docker ${action} redis: ${result.stderr}`);
}

// ---- setup -------------------------------------------------------------------------------------
test.before(async () => {
  const accounts = {
    TO: ['owner@annhien.vn', 'ADMIN'],
    BM: ['manager.q1@annhien.vn', 'ADMIN'],
    RC: ['letan.q1@annhien.vn', 'ADMIN'],
    CU: ['khach@example.com', 'CUSTOMER'],
  };
  for (const [role, [email, portal]] of Object.entries(accounts)) {
    const login = await call('identity', 'POST', '/auth/login', {
      body: { email, password: 'Matkhau123', portal },
    });
    ok(login, 200, `login ${role}`);
    tokens[role] = login.body.accessToken;
  }
});

test('setup: staff, shifts and published planning days through real catalog/workforce', async () => {
  for (const [key, userId, name, phone] of [
    ['lan', id('90', 5), 'KTV Lan', '0901234561'],
    ['dispatch', id('90', 8), 'KTV Điều động', '0901234562'],
  ]) {
    const staff = await call('workforce', 'POST', '/staff', {
      as: 'TO',
      body: {
        userId,
        branchId: A1,
        fullName: name,
        phone,
        serviceIds: [MASSAGE],
        commissionRate: 0.1,
      },
    });
    ok(staff, 201, `staff ${key}`);
    state[key] = staff.body.id;
  }
  for (const date of [D, D3, D4]) {
    for (const staffId of [state.lan, state.dispatch])
      ok(
        await call('workforce', 'POST', '/work-shifts', {
          as: 'TO',
          body: {
            staffId,
            branchId: A1,
            date,
            startAt: at(date, '09:00'),
            endAt: at(date, '18:00'),
          },
        }),
        201,
        `shift ${date}`,
      );
    ok(
      await call('workforce', 'POST', `/branches/${A1}/planning-days`, {
        as: 'TO',
        body: { date },
      }),
      201,
      `publish workforce ${date}`,
    );
  }
  // D is published by the catalog seed; D+3/D+4 are published here.
  for (const date of [D3, D4])
    ok(
      await call('catalog', 'POST', `/branches/${A1}/planning-days`, { as: 'BM', body: { date } }),
      201,
      `publish catalog ${date}`,
    );
});

// ---- IT06 --------------------------------------------------------------------------------------
test('IT06: completed → one invoice within 5 s; cashier twice (same/different key) → one settlement', async () => {
  const appointment = await book(D, '09:00');
  assert.equal(appointment.status, 'CONFIRMED');
  const checkedOutAt = await complete(appointment);
  const invoice = await until(
    'invoice after checkout',
    () => firstInvoice(appointment.id),
    INVOICE_SLA_MS,
  );
  const latencyMs = Date.now() - checkedOutAt;
  console.log(`IT06 invoice latency: ${latencyMs} ms (SLA ${INVOICE_SLA_MS} ms)`);
  assert.ok(latencyMs <= INVOICE_SLA_MS);
  assert.equal(invoice.status, 'UNPAID');
  assert.deepEqual(
    [invoice.subtotal, invoice.taxAmount, invoice.total, invoice.amountDue],
    [MASSAGE_PRICE, VAT, MASSAGE_PRICE + VAT, MASSAGE_PRICE + VAT],
  );
  assert.equal(invoice.paidAt, null);

  const path = `/branches/${A1}/invoices/${invoice.id}/payments`;
  const key = randomUUID();
  const first = await call('payment', 'POST', path, { as: 'RC', key, body: { method: 'CASH' } });
  ok(first, 201, 'first settlement');
  assert.equal(first.body.amount, MASSAGE_PRICE + VAT);
  const replay = await call('payment', 'POST', path, { as: 'RC', key, body: { method: 'CASH' } });
  ok(replay, 201, 'same key replays the stored response');
  assert.equal(replay.body.id, first.body.id);
  const second = await call('payment', 'POST', path, { as: 'RC', body: { method: 'CARD' } });
  assert.deepEqual([second.status, second.body.code], [409, 'INVOICE_ALREADY_PAID']);

  const paid = await firstInvoice(appointment.id);
  assert.equal(paid.status, 'PAID');
  assert.ok(paid.paidAt, 'paidAt is set');
  const [money] = await inspect(
    'payment_db',
    `SELECT (SELECT count(*)::int FROM invoice WHERE appointment_id = $1) AS invoices,
            (SELECT count(*)::int FROM payment_transaction WHERE invoice_id = $2) AS settlements,
            (SELECT coalesce(sum(amount), 0)::int FROM payment_transaction
              WHERE invoice_id = $2) AS amount`,
    [appointment.id, invoice.id],
  );
  assert.deepEqual(money, { invoices: 1, settlements: 1, amount: MASSAGE_PRICE + VAT });
});

// ---- IT08 --------------------------------------------------------------------------------------
test('IT08: created → rescheduled → cancelled with SMTP down; reminders superseded, retry sends', async () => {
  const appointment = await book(D3, '10:00');
  await until(
    'confirmation SENT',
    async () => (await emailOf(appointment.id, 'appointment-confirmation'))?.status === 'SENT',
    EVENT_WAIT_MS,
  );
  const confirmation = await emailOf(appointment.id, 'appointment-confirmation');
  assert.equal(await deliveries(confirmation.id), 1, 'confirmation reached the SMTP server once');
  for (const template of ['appointment-reminder-24h', 'appointment-reminder-1h'])
    assert.deepEqual(await statesOf(appointment.id, template), ['QUEUED']);

  const rescheduled = await call('booking', 'PUT', `/me/appointments/${appointment.id}`, {
    as: 'CU',
    body: {
      items: [{ serviceId: MASSAGE }],
      date: D4,
      startAt: at(D4, '11:00'),
      reason: 'Khách đổi lịch (IT08)',
    },
  });
  ok(rescheduled, 200, 'reschedule');
  await until(
    'old reminders superseded, new ones queued',
    async () =>
      (await statesOf(appointment.id, 'appointment-reminder-24h')).join() === 'QUEUED,SKIPPED',
    EVENT_WAIT_MS,
  );
  assert.deepEqual(await statesOf(appointment.id, 'appointment-reminder-1h'), [
    'QUEUED',
    'SKIPPED',
  ]);
  assert.deepEqual(
    await statesOf(appointment.id, 'appointment-confirmation'),
    ['SENT'],
    'no new confirmation on reschedule',
  );

  await smtp('stop');
  try {
    const cancelled = await call('booking', 'POST', `/me/appointments/${appointment.id}/cancel`, {
      as: 'CU',
      body: { reason: 'Khách bận (IT08)' },
    });
    ok(cancelled, 200, 'cancel');
    const failed = await until(
      'cancellation attempt 1 failed while SMTP is down',
      async () => {
        const email = await emailOf(appointment.id, 'appointment-cancelled');
        return email?.attempts === 1 && email.status === 'QUEUED' && email.lastError ? email : null;
      },
      EVENT_WAIT_MS,
    );
    assert.equal(failed.lastError, 'SMTP_CONNECT_FAILED');
  } finally {
    await smtp('start');
  }
  const sent = await until(
    'cancellation SENT on retry after SMTP returns',
    async () => {
      const email = await emailOf(appointment.id, 'appointment-cancelled');
      return email?.status === 'SENT' ? email : null;
    },
    RETRY_BASE_MS + EVENT_WAIT_MS,
  );
  assert.equal(sent.attempts, 2);
  assert.equal(await deliveries(sent.id), 1, 'cancellation delivered exactly once');
  for (const template of ['appointment-reminder-24h', 'appointment-reminder-1h'])
    assert.deepEqual(
      await statesOf(appointment.id, template),
      ['SKIPPED', 'SKIPPED'],
      `${template}: nothing left to send after cancel`,
    );
  const log = await sendLog(appointment.id, 'appointment-cancelled');
  assert.deepEqual(
    log.map((l) => [l.status, l.attempt_no, l.error_code]),
    [
      ['FAILED', 1, 'SMTP_CONNECT_FAILED'],
      ['SENT', 2, null],
    ],
  );
});

// ---- SENT only after the adapter succeeds ------------------------------------------------------
test('email is SENT only after the SMTP adapter accepts; a hang after DATA is UNKNOWN, never SENT', async () => {
  await smtp('hang');
  let appointment;
  try {
    appointment = await book(D, '14:00');
    const email = await until(
      'confirmation resolved as FAILED/UNKNOWN',
      async () => {
        const row = await emailOf(appointment.id, 'appointment-confirmation');
        return row?.status === 'FAILED' ? row : null;
      },
      SMTP_SOCKET_TIMEOUT_MS + EVENT_WAIT_MS,
    );
    assert.equal(email.attempts, 1, 'no automatic resend after an ambiguous timeout');
  } finally {
    await smtp('accept');
  }
  const confirmation = await emailOf(appointment.id, 'appointment-confirmation');
  assert.equal(await deliveries(confirmation.id), 1, 'the server got the data, never acknowledged');
  const log = await sendLog(appointment.id, 'appointment-confirmation');
  assert.deepEqual(
    log.map((l) => [l.status, l.sent_at]),
    [['UNKNOWN', null]],
  );
  // Whole run: every SENT log row carries sent_at and its email reached the SMTP server.
  const sentRows = await inspect(
    'notification_db',
    `SELECT email_request_id::text AS id, sent_at FROM notification_log WHERE status = 'SENT'`,
  );
  assert.ok(sentRows.length > 0, 'positive control: some emails were SENT during the run');
  assert.ok(
    sentRows.every((row) => row.sent_at),
    'SENT rows carry sent_at',
  );
  const received = new Set(await smtpReceived());
  const unseen = sentRows.filter((row) => !received.has(row.id)).map((row) => row.id);
  assert.deepEqual(unseen, [], 'SENT without the SMTP server receiving the message');
});

// ---- IT09 --------------------------------------------------------------------------------------
test('IT09: Redis down after booking commits → outbox keeps events; replay creates each side effect once', async () => {
  const appointment = await book(D, '11:00');
  await until(
    'confirmation SENT before the outage',
    async () => (await emailOf(appointment.id, 'appointment-confirmation'))?.status === 'SENT',
    EVENT_WAIT_MS,
  );
  const undelivered = () =>
    inspect(
      'booking_db',
      `SELECT event_type FROM outbox_event
        WHERE (payload->'appointment'->>'id' = $1 OR payload->>'appointmentId' = $1)
          AND jsonb_array_length(delivered_destinations) < jsonb_array_length(destinations)`,
      [appointment.id],
    );
  redis('pause');
  try {
    await complete(appointment);
    await wait(SETTLE_MS);
    const pending = (await undelivered()).map((r) => r.event_type);
    assert.ok(
      pending.includes('appointment.completed.v1'),
      `completed event kept in outbox while Redis is down: ${pending}`,
    );
    assert.deepEqual(await invoicesOf(appointment.id), []);
  } finally {
    redis('unpause');
  }
  const invoice = await until(
    'invoice after Redis returns',
    () => firstInvoice(appointment.id),
    OUTBOX_MAX_BACKOFF_MS + EVENT_WAIT_MS,
  );
  assert.equal(invoice.total, MASSAGE_PRICE + VAT);
  await until(
    'outbox fully delivered',
    async () => (await undelivered()).length === 0,
    OUTBOX_MAX_BACKOFF_MS + EVENT_WAIT_MS,
  );
  await wait(SETTLE_MS);
  const [money] = await inspect(
    'payment_db',
    `SELECT (SELECT count(*)::int FROM invoice WHERE appointment_id = $1) AS invoices,
            (SELECT count(*)::int FROM dead_letter) AS dead`,
    [appointment.id],
  );
  assert.deepEqual(money, { invoices: 1, dead: 0 });
  const [commission] = await inspect(
    'workforce_db',
    `SELECT count(*)::int AS records FROM commission_record WHERE appointment_item_id = $1`,
    [appointment.items[0].id],
  );
  assert.equal(commission.records, 1, 'one commission record for the completed item');
  const [workforceDead] = await inspect(
    'workforce_db',
    `SELECT count(*)::int AS dead FROM dead_letter`,
  );
  assert.equal(workforceDead.dead, 0);
  assert.deepEqual(await statesOf(appointment.id, 'appointment-confirmation'), ['SENT']);
  const confirmation = await emailOf(appointment.id, 'appointment-confirmation');
  assert.equal(await deliveries(confirmation.id), 1, 'replay did not resend the confirmation');
  const [mail] = await inspect(
    'notification_db',
    `SELECT (SELECT status FROM appointment_projection WHERE appointment_id = $1) AS projection,
            (SELECT count(*)::int FROM dead_letter) AS dead`,
    [appointment.id],
  );
  assert.deepEqual(mail, { projection: 'COMPLETED', dead: 0 });
});
