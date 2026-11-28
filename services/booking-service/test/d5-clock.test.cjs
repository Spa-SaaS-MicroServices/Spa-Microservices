// D5 / IT04, IT10: real PostgreSQL lock waits must use wall time after acquiring locks.
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { databaseOptions } = require('../dist/infrastructure/database/config');
const { TypeormBookingStore } = require('../dist/infrastructure/database/booking-store');
const { DAY_LOCK_NAMESPACE } = require('../dist/infrastructure/database/occupancy-store');
const { BookingService } = require('../dist/application/booking-service');
const { BookingLifecycleService } = require('../dist/application/lifecycle-service');
const {
  InMemoryCatalogPlanning,
  InMemoryWorkforcePlanning,
  InMemoryIdentity,
} = require('../dist/infrastructure/mock/dependencies');
const { mockCalendar, vnTime } = require('../dist/infrastructure/mock/fixtures');
const { vnDateOf } = require('../dist/domain/time');

if (!/^booking_[a-z0-9_]+_test$/.test(process.env.DB_NAME ?? ''))
  throw new Error('D5 clock integration chỉ chạy trên booking_*_test');

let runtime;
let inspect;
test.before(async () => {
  runtime = new DataSource(databaseOptions('runtime'));
  inspect = new DataSource({
    ...databaseOptions('runtime'),
    username: process.env.DB_INSPECT_USER,
    password: process.env.DB_INSPECT_PASSWORD,
  });
  await runtime.initialize();
  await inspect.initialize();
});
test.after(async () => {
  if (runtime?.isInitialized) await runtime.destroy();
  if (inspect?.isInitialized) await inspect.destroy();
});
const meta = () => ({ key: randomUUID(), requestId: randomUUID() });
const identity = (value) => value;

function fixture() {
  const ids = Object.fromEntries(
    [
      'tenant',
      'branch',
      'customer',
      'customerUser',
      'rc',
      'service',
      'staff',
      'staffUser',
      'room',
      'roomType',
    ].map((name) => [name, randomUUID()]),
  );
  const tenant = {
    id: ids.tenant,
    name: 'Spa kiểm thử thời gian',
    subdomain: `clock-${ids.tenant}`,
    status: 'ACTIVE',
    taxRate: 0.08,
    cancelWindowHours: 2,
  };
  const now = new Date();
  const date = mockCalendar(now).d;
  const branchTenant = new Map([[ids.branch, ids.tenant]]);
  const catalog = new InMemoryCatalogPlanning(
    [
      {
        tenantId: ids.tenant,
        branchId: ids.branch,
        date,
        revision: 1,
        openAt: vnTime(date, '09:00'),
        closeAt: vnTime(date, '18:00'),
        services: [
          {
            id: ids.service,
            name: 'Massage',
            durationMinutes: 60,
            unitPrice: 500000,
            commissionRate: 0.05,
            requirements: [{ resourceTypeId: ids.roomType, quantity: 1 }],
          },
        ],
        resources: [
          {
            id: ids.room,
            tenantId: ids.tenant,
            branchId: ids.branch,
            typeId: ids.roomType,
            name: 'Phòng',
            status: 'AVAILABLE',
            isActive: true,
          },
        ],
      },
    ],
    branchTenant,
  );
  const workforce = new InMemoryWorkforcePlanning(
    [
      {
        tenantId: ids.tenant,
        branchId: ids.branch,
        date,
        revision: 1,
        staff: [
          {
            id: ids.staff,
            userId: ids.staffUser,
            fullName: 'KTV',
            serviceIds: [ids.service],
            commissionRate: 0.1,
            shifts: [{ startAt: vnTime(date, '09:00'), endAt: vnTime(date, '18:00') }],
          },
        ],
      },
    ],
    branchTenant,
  );
  const customer = {
    id: ids.customer,
    fullName: 'Khách kiểm thử',
    phone: '0933000001',
    email: null,
  };
  const deps = {
    store: new TypeormBookingStore(runtime),
    catalog,
    workforce,
    identity: new InMemoryIdentity([tenant], [], [customer], branchTenant),
    access: {},
    clock: { now: () => now },
  };
  const actor = {
    id: ids.customerUser,
    role: 'CUSTOMER',
    tenantId: null,
    branchId: null,
    customerId: ids.customer,
    tenant: null,
    bearerToken: 'clock-test.jwt',
  };
  return {
    ids,
    date,
    actor,
    receptionist: {
      id: ids.rc,
      role: 'RECEPTIONIST',
      tenantId: ids.tenant,
      branchId: ids.branch,
      customerId: null,
      tenant,
      bearerToken: 'clock-counter-test.jwt',
    },
    booking: new BookingService(deps),
    lifecycle: new BookingLifecycleService(deps),
    input: {
      tenantId: ids.tenant,
      branchId: ids.branch,
      date,
      startAt: vnTime(date, '10:00'),
      items: [{ serviceId: ids.service }],
    },
  };
}

async function blockDay(t, tenantId, date) {
  const blocker = inspect.createQueryRunner();
  await blocker.connect();
  await blocker.startTransaction();
  await blocker.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2))', [
    DAY_LOCK_NAMESPACE,
    `${tenantId}:${date}`,
  ]);
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    await blocker.rollbackTransaction();
    await blocker.release();
  };
  t.after(release);
  return release;
}

async function waitForBlockedTransaction() {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const [row] = await inspect.query(
      `SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() AND usename='booking_app' AND wait_event='advisory' AND query LIKE '%pg_advisory_xact_lock%'`,
    );
    if (row.count > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('Booking transaction did not reach the held day lock');
}

async function afterInstant(instant) {
  // A bounded wait in PostgreSQL keeps the test aligned with the same clock as production.
  await inspect.query(
    `SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM ($1::timestamptz - clock_timestamp()))) + 0.05)`,
    [instant],
  );
}

test('a hold created after waiting receives its full ten-minute TTL and passes the persisted TTL constraint', async (t) => {
  const f = fixture();
  const release = await blockDay(t, f.ids.tenant, f.date);
  const pending = f.booking.createHold(f.actor, f.input, meta(), identity);
  const settled = pending.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  await waitForBlockedTransaction();
  await inspect.query('SELECT pg_sleep(0.25)');
  const [{ now }] = await inspect.query('SELECT clock_timestamp() AS now');
  await release();
  const outcome = await settled;
  if (outcome.error) throw outcome.error;
  const hold = outcome.value.body;
  assert.ok(hold.expiresAt.getTime() >= now.getTime() + 600000 - 2, 'TTL begins after the wait');
  const [stored] = await inspect.query('SELECT created_at, expires_at FROM slot_hold WHERE id=$1', [
    hold.id,
  ]);
  assert.equal(stored.expires_at.getTime() - stored.created_at.getTime(), 600000);
});

test('a hold that expires while confirmation waits cannot be consumed or create appointment/history/outbox effects', async (t) => {
  const f = fixture();
  const hold = (await f.booking.createHold(f.actor, f.input, meta(), identity)).body;
  const [[{ expiry }]] = await inspect.query(
    `UPDATE slot_hold SET expires_at=clock_timestamp()+interval '2 seconds' WHERE id=$1 RETURNING expires_at AS expiry`,
    [hold.id],
  );
  await inspect.query('UPDATE occupancy SET expires_at=$2 WHERE hold_id=$1', [hold.id, expiry]);
  const release = await blockDay(t, f.ids.tenant, f.date);
  const pending = f.booking.bookHold(f.actor, { holdId: hold.id }, meta(), identity);
  const settled = pending.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  await waitForBlockedTransaction();
  await afterInstant(expiry);
  await release();
  const result = await settled;
  assert.equal(result.error?.code, 'SLOT_HOLD_EXPIRED', JSON.stringify(result.value));
  assert.equal(result.error?.status, 409);
  const [row] = await inspect.query(
    `SELECT consumed_at, (SELECT count(*)::int FROM appointment WHERE tenant_id=$2) AS appointments, (SELECT count(*)::int FROM appointment_status_history WHERE tenant_id=$2) AS history, (SELECT count(*)::int FROM outbox_event WHERE tenant_id=$2) AS outbox FROM slot_hold WHERE id=$1`,
    [hold.id, f.ids.tenant],
  );
  assert.deepEqual(row, { consumed_at: null, appointments: 0, history: 0, outbox: 0 });
});

test('successful check-in records history and audit timestamps after its real lock wait', async (t) => {
  const f = fixture();
  const hold = (await f.booking.createHold(f.actor, f.input, meta(), identity)).body;
  const appointment = (await f.booking.bookHold(f.actor, { holdId: hold.id }, meta(), identity))
    .body;
  const release = await blockDay(t, f.ids.tenant, f.date);
  const request = meta();
  const pending = f.lifecycle.checkIn(
    f.receptionist,
    f.ids.branch,
    appointment.id,
    request,
    identity,
  );
  const settled = pending.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  await waitForBlockedTransaction();
  await inspect.query('SELECT pg_sleep(0.25)');
  const [{ now: releaseFloor }] = await inspect.query('SELECT clock_timestamp() AS now');
  await release();
  const result = await settled;
  if (result.error) throw result.error;
  assert.equal(result.value.body.status, 'IN_PROGRESS');
  const [history] = await inspect.query(
    `SELECT created_at FROM appointment_status_history WHERE appointment_id=$1 AND change_kind='CHECKED_IN'`,
    [appointment.id],
  );
  const [audit] = await inspect.query(
    'SELECT created_at FROM audit_log WHERE entity_id=$1 AND request_id=$2',
    [appointment.id, request.requestId],
  );
  assert.ok(history, 'check-in history is recorded');
  assert.ok(audit, 'check-in audit is recorded');
  assert.ok(history.created_at.getTime() >= releaseFloor.getTime(), 'history uses post-lock time');
  assert.ok(audit.created_at.getTime() >= releaseFloor.getTime(), 'audit uses post-lock time');
});

for (const operation of ['cancel', 'reschedule']) {
  test(`customer ${operation} rechecks the two-hour cutoff after a real PostgreSQL lock wait`, async (t) => {
    const f = fixture();
    const hold = (await f.booking.createHold(f.actor, f.input, meta(), identity)).body;
    const appointment = (await f.booking.bookHold(f.actor, { holdId: hold.id }, meta(), identity))
      .body;
    // Move only this disposable appointment's cutoff near the real clock so the test need not wait hours.
    const [[{ start_at: startAt }]] = await inspect.query(
      `UPDATE appointment SET start_at=clock_timestamp()+interval '2 hours 2 seconds', end_at=clock_timestamp()+interval '3 hours 2 seconds' WHERE id=$1 RETURNING start_at`,
      [appointment.id],
    );
    const cutoff = new Date(startAt.getTime() - 2 * 3600000);
    const release = await blockDay(t, f.ids.tenant, vnDateOf(startAt));
    const pending =
      operation === 'cancel'
        ? f.lifecycle.cancel(
            f.actor,
            appointment.id,
            { cause: 'CUSTOMER', reason: 'Khách hủy' },
            meta(),
            identity,
          )
        : f.lifecycle.reschedule(
            f.actor,
            appointment.id,
            {
              date: f.date,
              startAt: vnTime(f.date, '13:00'),
              items: f.input.items,
              reason: 'Khách đổi giờ',
            },
            meta(),
            identity,
          );
    const settled = pending.then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    await waitForBlockedTransaction();
    await afterInstant(cutoff);
    await release();
    const result = await settled;
    assert.equal(result.error?.code, 'CANCELLATION_WINDOW_CLOSED', JSON.stringify(result.value));
    assert.equal(result.error?.status, 403);
    const [row] = await inspect.query(
      `SELECT status, version, (SELECT count(*)::int FROM appointment_status_history WHERE appointment_id=$1) AS history, (SELECT count(*)::int FROM outbox_event WHERE aggregate_id=$1) AS outbox, (SELECT count(*)::int FROM occupancy WHERE tenant_id=$2 AND item_id IS NOT NULL AND released_at IS NULL) AS active FROM appointment WHERE id=$1`,
      [appointment.id, f.ids.tenant],
    );
    assert.deepEqual(row, { status: 'CONFIRMED', version: 1, history: 1, outbox: 1, active: 2 });
  });
}
