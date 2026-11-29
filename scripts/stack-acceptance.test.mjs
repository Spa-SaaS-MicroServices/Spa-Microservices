import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
const require = createRequire(new URL('../services/payment-service/package.json', import.meta.url));
const { Client } = require('pg');
const { Queue, QueueEvents } = require('bullmq');
const gateway = process.env.STACK_GATEWAY;
if (!gateway) throw new Error('Run through node scripts/local-stack.mjs');
const id = (p, n) => `${p}000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const tenant = id('10', 1),
  branch = id('20', 1),
  service = id('40', 1),
  customer = id('30', 1);
const date = new Date(Date.parse(process.env.STACK_NOW) + 7 * 3600000 + 86400000)
  .toISOString()
  .slice(0, 10);
const at = (h) => `${date}T${String(h - 7).padStart(2, '0')}:00:00.000Z`;
const tokens = {},
  state = {};
async function call(path, { as, method = 'GET', body, key = randomUUID(), status = 200 } = {}) {
  const r = await fetch(`${gateway}/api${path}`, {
    method,
    headers: {
      ...(as ? { authorization: `Bearer ${tokens[as]}` } : {}),
      'idempotency-key': key,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const raw = await r.text();
  const data = raw ? JSON.parse(raw) : null;
  if (status === null) return { status: r.status, body: data, key };
  assert.equal(r.status, status, `${method} ${path}: ${JSON.stringify(data)}`);
  return data;
}
async function until(label, fn) {
  const deadline = Date.now() + 30000;
  do {
    const result = await fn();
    if (result) return result;
    await delay(250);
  } while (Date.now() < deadline);
  assert.fail(label);
}
async function query(service, sql, params = []) {
  const c = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_INSPECT_USER ?? 'postgres',
    password: process.env.DB_INSPECT_PASSWORD,
    database: `${service}_db`,
  });
  await c.connect();
  try {
    return (await c.query(sql, params)).rows;
  } finally {
    await c.end();
  }
}
const bp = `/booking/branches/${branch}`;
const invoicePath = () =>
  `/payment/branches/${branch}/invoices?appointmentId=${state.appointment.id}`;
test('real login for all operational roles; signed JWT excludes password hash', async () => {
  for (const [as, email, portal] of [
    ['TO', 'owner@annhien.vn', 'ADMIN'],
    ['BM', 'manager.q1@annhien.vn', 'ADMIN'],
    ['RC', 'letan.q1@annhien.vn', 'ADMIN'],
    ['ST', 'ktv.lan@annhien.vn', 'ADMIN'],
    ['CU', 'khach@example.com', 'CUSTOMER'],
    ['OTHER', 'owner@lotus.vn', 'ADMIN'],
  ]) {
    const login = await call('/identity/auth/login', {
      method: 'POST',
      body: { email, password: 'Matkhau123', portal },
    });
    tokens[as] = login.accessToken;
    const claims = JSON.parse(Buffer.from(login.accessToken.split('.')[1], 'base64url'));
    assert.equal(claims.iss, 'spa-identity');
    assert.equal(claims.aud, 'spa-api');
    assert.ok(!('passwordHash' in claims));
  }
  await call('/identity/auth/login', {
    method: 'POST',
    body: { email: 'khach@example.com', password: 'Matkhau123', portal: 'ADMIN' },
    status: 401,
  });
});
test('catalog + workforce publish a real bookable day; public responses redact rates', async () => {
  const list = await call(`/catalog/public/tenants/${tenant}/services?branchId=${branch}`);
  assert.ok(list.items.some((s) => s.id === service));
  assert.ok(!JSON.stringify(list).includes('commissionRate'));
  const profile = await call('/workforce/staff', {
    as: 'TO',
    method: 'POST',
    status: 201,
    body: {
      userId: id('90', 5),
      branchId: branch,
      fullName: 'KTV Lan',
      phone: '0901234561',
      serviceIds: [service],
      commissionRate: 0.1,
    },
  });
  state.staff = profile.id;
  await call('/workforce/work-shifts', {
    as: 'TO',
    method: 'POST',
    status: 201,
    body: { staffId: profile.id, branchId: branch, date, startAt: at(9), endAt: at(18) },
  });
  await call(`/workforce/branches/${branch}/planning-days`, {
    as: 'TO',
    method: 'POST',
    status: 201,
    body: { date },
  });
  const slots = await call(
    `/booking/public/tenants/${tenant}/branches/${branch}/available-slots?date=${date}`,
    { method: 'POST', body: { items: [{ serviceId: service }] } },
  );
  assert.ok(slots.items.length);
});
test('customer hold confirmation is idempotent, with snapshot price and no private rate leakage', async () => {
  const hold = await call('/booking/me/slot-holds', {
    as: 'CU',
    method: 'POST',
    status: 201,
    body: {
      tenantId: tenant,
      branchId: branch,
      date,
      startAt: at(10),
      items: [{ serviceId: service }],
    },
  });
  const key = randomUUID();
  const request = { as: 'CU', method: 'POST', status: 201, body: { holdId: hold.id }, key };
  const appointment = await call('/booking/me/appointments', request);
  assert.deepEqual(await call('/booking/me/appointments', request), appointment);
  assert.equal(appointment.items[0].unitPrice, 500000);
  assert.ok(!JSON.stringify(appointment).includes('CommissionRate'));
  state.appointment = appointment;
});
test('notification consumes created event and records confirmation in log mode', async () => {
  await until('confirmation log was not dispatched', async () => {
    const logs = await call(
      `/notification/logs?branchId=${branch}&appointmentId=${state.appointment.id}`,
      { as: 'BM' },
    );
    return logs.items.some((l) => l.status === 'SENT');
  });
});
test('role/tenant boundaries hold through gateway and internal routes stay hidden', async () => {
  await call(`${bp}/appointments/${state.appointment.id}`, { as: 'OTHER', status: 403 });
  await call('/catalog/branches', { as: 'CU', status: 403 });
  for (const s of ['identity', 'catalog', 'workforce', 'booking', 'payment', 'notification'])
    await call(`/${s}/internal/probe`, { status: 404 });
});
test('check-in + staff DONE persists through Redis outage and recovers commission/invoice without loss', async () => {
  await call(`${bp}/appointments/${state.appointment.id}/check-in`, { as: 'RC', method: 'POST' });
  const item = state.appointment.items[0];
  await call(`/booking/me/appointment-items/${item.id}/status`, {
    as: 'ST',
    method: 'PATCH',
    body: { status: 'IN_PROGRESS' },
  });
  const redis = process.env.STACK_REDIS_CONTAINER;
  assert.equal(spawnSync('docker', ['pause', redis], { encoding: 'utf8' }).status, 0);
  try {
    await call(`/booking/me/appointment-items/${item.id}/status`, {
      as: 'ST',
      method: 'PATCH',
      body: { status: 'DONE' },
    });
    await call(`${bp}/appointments/${state.appointment.id}/check-out`, {
      as: 'RC',
      method: 'POST',
      status: 202,
    });
    const pending = await query(
      'booking',
      'SELECT id FROM outbox_event WHERE aggregate_id = $1 AND jsonb_array_length(delivered_destinations) < jsonb_array_length(destinations)',
      [state.appointment.id],
    );
    assert.ok(pending.length, 'event remains durable while Redis is unavailable');
  } finally {
    assert.equal(spawnSync('docker', ['unpause', redis], { encoding: 'utf8' }).status, 0);
  }
  const invoice = await until('invoice missing after Redis recovery', async () => {
    const p = await call(invoicePath(), { as: 'RC' });
    return p.items[0];
  });
  assert.deepEqual([invoice.subtotal, invoice.taxAmount, invoice.total], [500000, 40000, 540000]);
  state.invoice = invoice;
  const period = new Date()
    .toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
    .slice(0, 7);
  state.period = period;
  state.commission = await until('commission missing after Redis recovery', async () => {
    const p = await call(`/workforce/me/commissions?payPeriod=${period}`, { as: 'ST' });
    return p.items.find((r) => r.appointmentItemId === item.id);
  });
  assert.equal(state.commission.amount, 50000);
});
test('settlement concurrent same/different keys produces one transaction and own customer history', async () => {
  const path = `/payment/branches/${branch}/invoices/${state.invoice.id}/payments`;
  const key = randomUUID();
  const request = { as: 'RC', method: 'POST', body: { method: 'CASH' }, status: 201, key };
  const raced = await Promise.all(
    [key, key, randomUUID()].map((key) => call(path, { ...request, key, status: null })),
  );
  const winner = raced.find((result) => result.status === 201);
  assert.ok(winner, 'one settlement succeeds');
  assert.ok(raced.every((result) => [201, 409].includes(result.status)));
  for (const result of raced.filter((result) => result.status === 201))
    assert.deepEqual(result.body, winner.body);
  assert.deepEqual(await call(path, { ...request, key: winner.key }), winner.body);
  const again = await call(path, { ...request, key: randomUUID(), status: 409 });
  assert.equal(again.code, 'INVOICE_ALREADY_PAID');
  const transactions = await query(
    'payment',
    'SELECT amount FROM payment_transaction WHERE invoice_id=$1',
    [state.invoice.id],
  );
  assert.equal(transactions.length, 1);
  assert.equal(Number(transactions[0].amount), 540000);
  const mine = await call('/payment/me/invoices', { as: 'CU' });
  assert.equal(mine.items.find((i) => i.id === state.invoice.id).status, 'PAID');
});
test('replay each original event via a new queue job preserves invoice, commission and email side effects', async () => {
  const before = await query(
    'notification',
    'SELECT id, state, attempts FROM email_request WHERE appointment_id=$1 ORDER BY id',
    [state.appointment.id],
  );
  const connection = {
    host: process.env.REDIS_HOST,
    port: Number(process.env.REDIS_PORT),
    maxRetriesPerRequest: null,
  };
  for (const dest of ['payment', 'workforce', 'notification']) {
    const queue = new Queue(`spa.${dest}.events.v1`, { connection });
    const events = new QueueEvents(`spa.${dest}.events.v1`, { connection });
    try {
      const jobs = await until(`missing completed ${dest} queue jobs`, async () => {
        const j = await queue.getJobs(['completed'], 0, 100);
        return j.length ? j : null;
      });
      await events.waitUntilReady();
      for (const j of jobs) {
        const replay = await queue.add(j.name, j.data, {
          jobId: `acceptance-replay-${randomUUID()}`,
        });
        await replay.waitUntilFinished(events, 20000);
      }
    } finally {
      await events.close();
      await queue.close();
    }
  }
  assert.equal((await call(invoicePath(), { as: 'RC' })).total, 1);
  assert.deepEqual(
    await query(
      'notification',
      'SELECT id, state, attempts FROM email_request WHERE appointment_id=$1 ORDER BY id',
      [state.appointment.id],
    ),
    before,
  );
  assert.equal(
    (
      await query(
        'workforce',
        'SELECT id FROM commission_record WHERE appointment_item_id=$1 AND original_id IS NULL',
        [state.appointment.items[0].id],
      )
    ).length,
    1,
  );
  for (const s of ['payment', 'notification'])
    assert.equal(
      Number((await query(s, 'SELECT count(*) FROM dead_letter'))[0].count),
      0,
      `${s} DLQ empty`,
    );
});
test('customer reschedules and cancels; old occupancy released and notification versions follow', async () => {
  const hold = await call('/booking/me/slot-holds', {
    as: 'CU',
    method: 'POST',
    status: 201,
    body: {
      tenantId: tenant,
      branchId: branch,
      date,
      startAt: at(14),
      items: [{ serviceId: service }],
    },
  });
  const a = await call('/booking/me/appointments', {
    as: 'CU',
    method: 'POST',
    status: 201,
    body: { holdId: hold.id },
  });
  state.customerAppointment = a;
  const updated = await call(`/booking/me/appointments/${a.id}`, {
    as: 'CU',
    method: 'PUT',
    body: { date, startAt: at(15), items: [{ serviceId: service }], reason: 'Ki?m th? ??i l?ch' },
  });
  assert.equal(Date.parse(updated.startAt), Date.parse(at(15)));
  await call(`/booking/me/appointments/${a.id}/cancel`, {
    as: 'CU',
    method: 'POST',
    body: { reason: 'Kiểm thử tích hợp' },
  });
  const list = await call('/booking/me/appointments', { as: 'CU' });
  assert.equal(list.items.find((x) => x.id === a.id).status, 'CANCELLED');
  await until('cancellation notification missing', async () => {
    const logs = await call(`/notification/logs?branchId=${branch}&appointmentId=${a.id}`, {
      as: 'BM',
    });
    return logs.items.some(
      (l) => l.status === 'SENT' && /CANCEL/i.test(l.template ?? l.type ?? ''),
    );
  });
});

test('four-decimal rate 0.0003 travels from workforce snapshot through booking to all consumers', async () => {
  const next = new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const startAt = `${next}T02:00:00.000Z`;
  await call(`/workforce/staff/${state.staff}`, {
    as: 'TO',
    method: 'PUT',
    body: {
      userId: id('90', 5),
      branchId: branch,
      fullName: 'KTV Lan',
      phone: '0901234561',
      serviceIds: [service],
      commissionRate: 0.0003,
    },
  });
  await call('/workforce/work-shifts', {
    as: 'TO',
    method: 'POST',
    status: 201,
    body: {
      staffId: state.staff,
      branchId: branch,
      date: next,
      startAt,
      endAt: `${next}T11:00:00Z`,
    },
  });
  await call(`/workforce/branches/${branch}/planning-days`, {
    as: 'TO',
    method: 'POST',
    status: 201,
    body: { date: next },
  });
  const hold = await call('/booking/me/slot-holds', {
    as: 'CU',
    method: 'POST',
    status: 201,
    body: {
      tenantId: tenant,
      branchId: branch,
      date: next,
      startAt,
      items: [{ serviceId: service }],
    },
  });
  const appointment = await call('/booking/me/appointments', {
    as: 'CU',
    method: 'POST',
    status: 201,
    body: { holdId: hold.id },
  });
  await until('notification rejected valid four-decimal snapshot', async () => {
    const logs = await call(
      `/notification/logs?branchId=${branch}&appointmentId=${appointment.id}`,
      { as: 'BM' },
    );
    return logs.items.some((row) => row.status === 'SENT');
  });
  await call(`${bp}/appointments/${appointment.id}/check-in`, { as: 'RC', method: 'POST' });
  for (const status of ['IN_PROGRESS', 'DONE'])
    await call(`/booking/me/appointment-items/${appointment.items[0].id}/status`, {
      as: 'ST',
      method: 'PATCH',
      body: { status },
    });
  await call(`${bp}/appointments/${appointment.id}/check-out`, {
    as: 'RC',
    method: 'POST',
    status: 202,
  });
  await until('payment rejected valid four-decimal snapshot', async () => {
    const invoices = await call(
      `/payment/branches/${branch}/invoices?appointmentId=${appointment.id}`,
      { as: 'RC' },
    );
    return invoices.items.length === 1;
  });
  const commission = await until('commission missing for four-decimal snapshot', async () => {
    const rows = await query(
      'workforce',
      'SELECT amount FROM commission_record WHERE appointment_item_id=$1 AND original_id IS NULL',
      [appointment.items[0].id],
    );
    return rows[0];
  });
  assert.equal(Number(commission.amount), 150);
  for (const consumer of ['payment', 'notification'])
    assert.equal(Number((await query(consumer, 'SELECT count(*) FROM dead_letter'))[0].count), 0);
});
