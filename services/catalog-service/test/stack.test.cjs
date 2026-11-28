// Cross-service acceptance for catalog (#13): run through `pnpm --filter @spa/catalog-service test:stack`.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { addDays, vietnamToday, vietnamTimeToUtc } = require('../dist/domain/catalog');

for (const key of ['IDENTITY_URL', 'CATALOG_URL', 'WORKFORCE_URL', 'BOOKING_URL'])
  if (!process.env[key]) throw new Error(`Chạy qua test:stack (thiếu ${key})`);
const URLS = {
  identity: process.env.IDENTITY_URL,
  catalog: process.env.CATALOG_URL,
  workforce: process.env.WORKFORCE_URL,
  booking: process.env.BOOKING_URL,
};
const id = (prefix, n) => `${prefix}000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TENANT = id('10', 1);
const A1 = id('20', 1);
const A2 = id('20', 2);
const MASSAGE = id('40', 1);
const SKIN = id('40', 2);
const ROOM = id('60', 1);
const DEVICE = id('60', 2);
const D = addDays(vietnamToday(), 1);
const D3 = addDays(D, 3);
const tokens = {};
const state = {};

async function call(service, method, path, { as, body, key = randomUUID() } = {}) {
  const response = await fetch(`${URLS[service]}${path}`, {
    method,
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
const shift = (date) => ({
  date,
  startAt: vietnamTimeToUtc(date, '09:00'),
  endAt: vietnamTimeToUtc(date, '18:00'),
});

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

test('real identity JWT is accepted by catalog with live access-context and RBAC', async () => {
  const branches = await call('catalog', 'GET', '/branches?pageSize=100', { as: 'TO' });
  ok(branches, 200, 'TO branches');
  assert.deepEqual(branches.body.items.map((b) => b.id).sort(), [A1, A2]);
  ok(await call('catalog', 'GET', '/branches', { as: 'CU' }), 403, 'customer');
  const bm = await call('catalog', 'GET', '/branches', { as: 'BM' });
  assert.deepEqual(
    bm.body.items.map((b) => b.id),
    [A1],
  );
  const pub = await call('catalog', 'GET', `/public/tenants/${TENANT}/services?branchId=${A1}`);
  ok(pub, 200, 'public services via identity directory');
  assert.ok(pub.body.items.some((s) => s.id === MASSAGE && s.basePrice === 500000));
});

test('IT03 wiring: workforce staff/shift/publish validate branches through real catalog', async () => {
  const staff = await call('workforce', 'POST', '/staff', {
    as: 'TO',
    body: {
      userId: id('90', 5),
      branchId: A1,
      fullName: 'KTV Lan',
      phone: '0901234561',
      serviceIds: [MASSAGE, SKIN],
      commissionRate: 0.1,
    },
  });
  ok(staff, 201, 'staff A1');
  const dispatch = await call('workforce', 'POST', '/staff', {
    as: 'TO',
    body: {
      userId: id('90', 8),
      branchId: A1,
      fullName: 'KTV Điều động',
      phone: '0901234562',
      serviceIds: [MASSAGE, SKIN],
      commissionRate: null,
    },
  });
  ok(dispatch, 201, 'staff dispatch');
  state.lan = staff.body.id;
  state.dispatch = dispatch.body.id;
  for (const [staffId, branchId, date] of [
    [state.lan, A1, D],
    [state.dispatch, A1, D],
    [state.lan, A1, D3],
    // Dispatch to A2 the next day: workforce checks A2 via catalog /internal/branches with the TO JWT.
    [state.dispatch, A2, addDays(D, 1)],
  ])
    ok(
      await call('workforce', 'POST', '/work-shifts', {
        as: 'TO',
        body: { staffId, branchId, ...shift(date) },
      }),
      201,
      `shift ${branchId} ${date}`,
    );
  // A branch unknown to catalog is rejected by workforce (real catalog 404 propagated).
  const ghost = await call('workforce', 'POST', '/work-shifts', {
    as: 'TO',
    body: { staffId: state.lan, branchId: id('20', 9), ...shift(addDays(D, 2)) },
  });
  assert.ok([400, 404].includes(ghost.status), `ghost branch → ${ghost.status}`);
  for (const [branchId, date] of [
    [A1, D],
    [A2, addDays(D, 1)],
  ])
    ok(
      await call('workforce', 'POST', `/branches/${branchId}/planning-days`, {
        as: 'TO',
        body: { date },
      }),
      201,
      `publish workforce ${branchId} ${date}`,
    );
});

test('IT04: booking plans with catalog types/quantities; shared room blocks a second booking', async () => {
  const slots = await call(
    'booking',
    'POST',
    `/public/tenants/${TENANT}/branches/${A1}/available-slots?date=${D}`,
    {
      body: { items: [{ serviceId: SKIN }] },
    },
  );
  ok(slots, 200, 'slots skin care');
  assert.ok(slots.body.items.length > 0, 'skin care (room + device) has slots');
  const start = slots.body.items[0].startAt;
  assert.equal(start, vietnamTimeToUtc(D, '09:00'));
  const hold = await call('booking', 'POST', '/me/slot-holds', {
    as: 'CU',
    body: { tenantId: TENANT, branchId: A1, date: D, startAt: start, items: [{ serviceId: SKIN }] },
  });
  ok(hold, 201, 'hold skin care');
  const item = hold.body.items[0];
  assert.deepEqual(
    [...item.resourceIds].sort(),
    [ROOM, DEVICE].sort(),
    'room + device from catalog snapshot',
  );
  assert.equal(item.unitPrice, 300000);
  state.hold = hold.body.id;
  // Two staff are free at 09:00 but only one room exists: a massage at the same time must fail.
  const after = await call(
    'booking',
    'POST',
    `/public/tenants/${TENANT}/branches/${A1}/available-slots?date=${D}`,
    {
      body: { items: [{ serviceId: MASSAGE }] },
    },
  );
  ok(after, 200, 'slots massage after hold');
  assert.ok(
    !after.body.items.some((s) => s.startAt === start),
    'room occupied by hold is not offered',
  );
  const counter = await call('booking', 'POST', `/branches/${A1}/appointments`, {
    as: 'RC',
    body: {
      customerId: id('30', 2),
      customerPhone: '0901234567',
      date: D,
      startAt: start,
      items: [{ serviceId: MASSAGE }],
    },
  });
  ok(counter, 409, 'counter booking on occupied room');
  assert.equal(counter.body.code, 'SLOT_TAKEN');
  const confirmed = await call('booking', 'POST', '/me/appointments', {
    as: 'CU',
    body: { holdId: state.hold },
  });
  ok(confirmed, 201, 'confirm hold');
  assert.equal(confirmed.body.status, 'CONFIRMED');
});

test('IT02: price change after publish keeps booked/published price; newly published day uses new price', async () => {
  const service = await call('catalog', 'GET', '/services?q=Massage', { as: 'TO' });
  const massage = service.body.items.find((s) => s.id === MASSAGE);
  const update = await call('catalog', 'PUT', `/services/${MASSAGE}`, {
    as: 'TO',
    body: {
      categoryId: massage.categoryId,
      name: massage.name,
      description: massage.description,
      durationMinutes: massage.durationMinutes,
      basePrice: 550000,
      commissionRate: massage.commissionRate,
      imageUrl: massage.imageUrl,
    },
  });
  ok(update, 200, 'price change');
  // D was published before the change: booking still quotes the snapshot price.
  const oldDay = await call('booking', 'POST', '/me/slot-holds', {
    as: 'CU',
    body: {
      tenantId: TENANT,
      branchId: A1,
      date: D,
      startAt: vietnamTimeToUtc(D, '14:00'),
      items: [{ serviceId: MASSAGE }],
    },
  });
  ok(oldDay, 201, 'hold on published day');
  assert.equal(oldDay.body.items[0].unitPrice, 500000);
  // D+3 is not published yet in catalog: booking refuses instead of guessing.
  const unpublished = await call(
    'booking',
    'POST',
    `/public/tenants/${TENANT}/branches/${A1}/available-slots?date=${D3}`,
    {
      body: { items: [{ serviceId: MASSAGE }] },
    },
  );
  ok(unpublished, 409, 'unpublished day');
  assert.equal(unpublished.body.code, 'PLANNING_DAY_NOT_PUBLISHED');
  ok(
    await call('catalog', 'POST', `/branches/${A1}/planning-days`, {
      as: 'BM',
      body: { date: D3 },
    }),
    201,
    'catalog publish D+3',
  );
  ok(
    await call('workforce', 'POST', `/branches/${A1}/planning-days`, {
      as: 'TO',
      body: { date: D3 },
    }),
    201,
    'workforce publish D+3',
  );
  const newDay = await call('booking', 'POST', '/me/slot-holds', {
    as: 'CU',
    body: {
      tenantId: TENANT,
      branchId: A1,
      date: D3,
      startAt: vietnamTimeToUtc(D3, '10:00'),
      items: [{ serviceId: MASSAGE }],
    },
  });
  ok(newDay, 201, 'hold on newly published day');
  assert.equal(newDay.body.items[0].unitPrice, 550000);
});

test('holiday published by catalog yields no slots in booking; snapshots stay revision 1', async () => {
  const holiday = addDays(D, 2);
  ok(
    await call('catalog', 'POST', `/branches/${A1}/planning-days`, {
      as: 'TO',
      body: { date: holiday },
    }),
    201,
    'catalog holiday',
  );
  ok(
    await call('workforce', 'POST', `/branches/${A1}/planning-days`, {
      as: 'TO',
      body: { date: holiday },
    }),
    201,
    'workforce holiday',
  );
  const slots = await call(
    'booking',
    'POST',
    `/public/tenants/${TENANT}/branches/${A1}/available-slots?date=${holiday}`,
    {
      body: { items: [{ serviceId: MASSAGE }] },
    },
  );
  ok(slots, 200, 'holiday slots');
  assert.deepEqual(slots.body.items, []);
  const days = await call('catalog', 'GET', `/branches/${A1}/planning-days?from=${D}&to=${D3}`, {
    as: 'TO',
  });
  assert.ok(days.body.items.every((d) => d.revision === 1));
  // Seeded catalog data is deterministic: fixed IDs, same snapshot JSON as booking stored.
  const db = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: 'postgres',
    password: process.env.DB_INSPECT_PASSWORD,
    database: 'booking_db',
  });
  await db.connect();
  try {
    const [stored] = (
      await db.query(
        `SELECT catalog_data FROM planning_snapshot WHERE branch_id = $1 AND local_date = $2`,
        [A1, D],
      )
    ).rows;
    const live = await fetch(
      `${URLS.catalog}/internal/branches/${A1}/planning-days/${D}?tenantId=${TENANT}`,
      { headers: { 'x-internal-token': process.env.INTERNAL_TOKEN } },
    ).then((r) => r.json());
    assert.deepEqual(
      stored.catalog_data,
      live,
      'booking stored the immutable catalog snapshot verbatim',
    );
  } finally {
    await db.end();
  }
});
