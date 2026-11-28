// Cross-service acceptance for catalog (#13): run through `pnpm --filter @spa/catalog-service test:stack`.
// Tests run in file order and share state: login → workforce setup → IT04 → IT02 → holiday → quantities.
// Running one test alone (--test-name-pattern) is not supported.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { addDays, vietnamToday, vietnamTimeToUtc } = require('../dist/domain/catalog');

for (const key of ['IDENTITY_URL', 'CATALOG_URL', 'WORKFORCE_URL', 'BOOKING_URL', 'STACK_NOW'])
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
const ROOM_TYPE = id('61', 1);
const DEVICE_TYPE = id('61', 2);
// Same instant the harness passed to the catalog seed (seed published D, D+1; holiday D+2).
const D = addDays(vietnamToday(new Date(process.env.STACK_NOW)), 1);
const HOLIDAY = addDays(D, 2);
const D3 = addDays(D, 3);
const D4 = addDays(D, 4);
const at = (date, time) => vietnamTimeToUtc(date, time);
const tokens = {};
const state = {};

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
const internal = (service, path) =>
  fetch(`${URLS[service]}${path}`, {
    signal: AbortSignal.timeout(15_000),
    headers: { 'x-internal-token': process.env.INTERNAL_TOKEN },
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
const ok = (response, status, label) =>
  assert.equal(response.status, status, `${label}: ${JSON.stringify(response.body)}`);
const slots = async (date, serviceId) => {
  const response = await call(
    'booking',
    'POST',
    `/public/tenants/${TENANT}/branches/${A1}/available-slots?date=${date}`,
    { body: { items: [{ serviceId }] } },
  );
  ok(response, 200, `slots ${serviceId} ${date}`);
  return response.body.items.map((s) => s.startAt);
};
async function addShift(staffId, branchId, date) {
  ok(
    await call('workforce', 'POST', '/work-shifts', {
      as: 'TO',
      body: { staffId, branchId, date, startAt: at(date, '09:00'), endAt: at(date, '18:00') },
    }),
    201,
    `shift ${branchId} ${date}`,
  );
}
async function publish(service, branchId, date, as = 'TO') {
  ok(
    await call(service, 'POST', `/branches/${branchId}/planning-days`, { as, body: { date } }),
    201,
    `publish ${service} ${branchId} ${date}`,
  );
}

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
  for (const [key, userId, name, phone, rate] of [
    ['lan', id('90', 5), 'KTV Lan', '0901234561', 0.1],
    ['dispatch', id('90', 8), 'KTV Điều động', '0901234562', null],
  ]) {
    const staff = await call('workforce', 'POST', '/staff', {
      as: 'TO',
      body: {
        userId,
        branchId: A1,
        fullName: name,
        phone,
        serviceIds: [MASSAGE, SKIN],
        commissionRate: rate,
      },
    });
    ok(staff, 201, `staff ${key}`);
    state[key] = staff.body.id;
  }
  await addShift(state.lan, A1, D);
  await addShift(state.dispatch, A1, D);
  await addShift(state.lan, A1, D3);
  await addShift(state.lan, A1, HOLIDAY);
  // Dispatch to A2: workforce checks A2 through catalog /internal/branches with the TO JWT.
  await addShift(state.dispatch, A2, addDays(D, 1));
  // A branch catalog does not know: catalog 404 propagated by workforce.
  const ghost = await call('workforce', 'POST', '/work-shifts', {
    as: 'TO',
    body: {
      staffId: state.lan,
      branchId: id('20', 9),
      date: D4,
      startAt: at(D4, '09:00'),
      endAt: at(D4, '18:00'),
    },
  });
  assert.deepEqual([ghost.status, ghost.body.code], [404, 'NOT_FOUND']);
  await publish('workforce', A1, D);
  await publish('workforce', A2, addDays(D, 1));
  const day = await internal(
    'workforce',
    `/internal/branches/${A1}/planning-days/${D}?tenantId=${TENANT}`,
  );
  ok(day, 200, 'workforce snapshot D');
  assert.deepEqual(day.body.staff.map((s) => s.id).sort(), [state.lan, state.dispatch].sort());
});

test('IT04: booking plans from catalog types; the single room is the only thing blocking 09:00', async () => {
  // Positive control: both services are bookable at 09:00 before anything is held.
  assert.ok((await slots(D, MASSAGE)).includes(at(D, '09:00')));
  assert.ok((await slots(D, SKIN)).includes(at(D, '09:00')));
  const hold = await call('booking', 'POST', '/me/slot-holds', {
    as: 'CU',
    body: {
      tenantId: TENANT,
      branchId: A1,
      date: D,
      startAt: at(D, '09:00'),
      items: [{ serviceId: SKIN }],
    },
  });
  ok(hold, 201, 'hold skin care');
  const item = hold.body.items[0];
  assert.deepEqual(
    [...item.resourceIds].sort(),
    [ROOM, DEVICE].sort(),
    'room + device from catalog snapshot',
  );
  assert.equal(item.unitPrice, 300000);
  // A second staff member is still free at 09:00, so only the occupied room can remove it;
  // 10:00 (after the 45-minute skin care) must still be offered.
  const after = await slots(D, MASSAGE);
  assert.ok(!after.includes(at(D, '09:00')), 'room occupied by hold is not offered');
  assert.ok(after.includes(at(D, '10:00')), 'massage bookable again once the room is free');
  const counter = await call('booking', 'POST', `/branches/${A1}/appointments`, {
    as: 'RC',
    body: {
      customerId: id('30', 2),
      customerPhone: '0901234567',
      date: D,
      startAt: at(D, '09:00'),
      items: [
        { serviceId: MASSAGE, staffId: item.staffId === state.lan ? state.dispatch : state.lan },
      ],
    },
  });
  ok(counter, 409, 'counter booking with a free staff member on the occupied room');
  assert.equal(counter.body.code, 'SLOT_TAKEN');
  const confirmed = await call('booking', 'POST', '/me/appointments', {
    as: 'CU',
    body: { holdId: hold.body.id },
  });
  ok(confirmed, 201, 'confirm hold');
  assert.equal(confirmed.body.status, 'CONFIRMED');
});

test('IT02: price change after publish keeps the published price; newly published day uses new price', async () => {
  const listed = await call('catalog', 'GET', '/services?q=Massage', { as: 'TO' });
  const massage = listed.body.items.find((s) => s.id === MASSAGE);
  ok(
    await call('catalog', 'PUT', `/services/${MASSAGE}`, {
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
    }),
    200,
    'price change',
  );
  const oldDay = await call('booking', 'POST', '/me/slot-holds', {
    as: 'CU',
    body: {
      tenantId: TENANT,
      branchId: A1,
      date: D,
      startAt: at(D, '14:00'),
      items: [{ serviceId: MASSAGE }],
    },
  });
  ok(oldDay, 201, 'hold on day published before the change');
  assert.equal(oldDay.body.items[0].unitPrice, 500000);
  // Workforce D+3 published first, so this 409 can only come from catalog.
  await publish('workforce', A1, D3);
  const unpublished = await call(
    'booking',
    'POST',
    `/public/tenants/${TENANT}/branches/${A1}/available-slots?date=${D3}`,
    { body: { items: [{ serviceId: MASSAGE }] } },
  );
  assert.deepEqual(
    [unpublished.status, unpublished.body.code],
    [409, 'PLANNING_DAY_NOT_PUBLISHED'],
  );
  await publish('catalog', A1, D3, 'BM');
  const newDay = await call('booking', 'POST', '/me/slot-holds', {
    as: 'CU',
    body: {
      tenantId: TENANT,
      branchId: A1,
      date: D3,
      startAt: at(D3, '10:00'),
      items: [{ serviceId: MASSAGE }],
    },
  });
  ok(newDay, 201, 'hold on newly published day');
  assert.equal(newDay.body.items[0].unitPrice, 550000);
});

test('catalog holiday closes the day even though a staff member has a shift', async () => {
  await publish('catalog', A1, HOLIDAY);
  await publish('workforce', A1, HOLIDAY);
  const snapshot = await internal(
    'catalog',
    `/internal/branches/${A1}/planning-days/${HOLIDAY}?tenantId=${TENANT}`,
  );
  ok(snapshot, 200, 'catalog holiday snapshot');
  assert.deepEqual([snapshot.body.openAt, snapshot.body.closeAt], [null, null]);
  const staffed = await internal(
    'workforce',
    `/internal/branches/${A1}/planning-days/${HOLIDAY}?tenantId=${TENANT}`,
  );
  assert.ok(
    staffed.body.staff.some((s) => s.id === state.lan && s.shifts.length === 1),
    'Lan works that day',
  );
  assert.deepEqual(await slots(HOLIDAY, MASSAGE), []);
  const days = await call('catalog', 'GET', `/branches/${A1}/planning-days?from=${D}&to=${D3}`, {
    as: 'TO',
  });
  assert.deepEqual(
    days.body.items.map((d) => [d.date, d.revision]).sort(),
    [D, addDays(D, 1), HOLIDAY, D3].map((date) => [date, 1]),
  );
  // Booking keeps a lossless copy of the catalog snapshot; D is unchanged by the price edit.
  const db = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: 'postgres',
    password: process.env.DB_INSPECT_PASSWORD,
    database: 'booking_db',
  });
  await db.connect();
  try {
    const { rows } = await db.query(
      `SELECT catalog_data FROM planning_snapshot WHERE branch_id = $1 AND local_date = $2`,
      [A1, D],
    );
    const live = await internal(
      'catalog',
      `/internal/branches/${A1}/planning-days/${D}?tenantId=${TENANT}`,
    );
    assert.deepEqual(rows[0].catalog_data, live.body);
    assert.equal(live.body.services.find((s) => s.id === MASSAGE).unitPrice, 500000);
  } finally {
    await db.end();
  }
});

test('IT04 quantities: a service needing 2 rooms takes both and blocks the second staff member', async () => {
  const requirements = (roomQuantity) => ({
    items: [{ resourceTypeId: ROOM_TYPE, quantity: roomQuantity }],
  });
  ok(
    await call('catalog', 'PUT', `/services/${MASSAGE}/resource-requirements`, {
      as: 'TO',
      body: requirements(2),
    }),
    200,
    'massage needs 2 rooms',
  );
  const room2 = await call('catalog', 'POST', '/resources', {
    as: 'BM',
    body: { branchId: A1, typeId: ROOM_TYPE, name: 'Phòng 102' },
  });
  ok(room2, 201, 'second room');
  try {
    await addShift(state.lan, A1, D4);
    await addShift(state.dispatch, A1, D4);
    await publish('catalog', A1, D4);
    await publish('workforce', A1, D4);
    const snapshot = await internal(
      'catalog',
      `/internal/branches/${A1}/planning-days/${D4}?tenantId=${TENANT}`,
    );
    assert.deepEqual(snapshot.body.services.find((s) => s.id === MASSAGE).requirements, [
      { resourceTypeId: ROOM_TYPE, quantity: 2 },
    ]);
    assert.ok((await slots(D4, MASSAGE)).includes(at(D4, '09:00')), 'bookable with two rooms');
    const hold = await call('booking', 'POST', '/me/slot-holds', {
      as: 'CU',
      body: {
        tenantId: TENANT,
        branchId: A1,
        date: D4,
        startAt: at(D4, '09:00'),
        items: [{ serviceId: MASSAGE }],
      },
    });
    ok(hold, 201, 'hold massage with 2 rooms');
    assert.deepEqual([...hold.body.items[0].resourceIds].sort(), [ROOM, room2.body.id].sort());
    // A staff member is still free but no room is left: 09:00 disappears, counter booking 409.
    assert.ok(!(await slots(D4, MASSAGE)).includes(at(D4, '09:00')));
    const counter = await call('booking', 'POST', `/branches/${A1}/appointments`, {
      as: 'RC',
      body: {
        customerId: id('30', 2),
        customerPhone: '0901234567',
        date: D4,
        startAt: at(D4, '09:00'),
        items: [{ serviceId: SKIN }],
      },
    });
    assert.deepEqual([counter.status, counter.body.code], [409, 'SLOT_TAKEN']);
    // Skin care needs a room and a device; the device is free, so only the rooms block it.
    assert.ok(snapshot.body.resources.some((r) => r.id === DEVICE && r.typeId === DEVICE_TYPE));
  } finally {
    await call('catalog', 'PUT', `/services/${MASSAGE}/resource-requirements`, {
      as: 'TO',
      body: requirements(1),
    });
  }
});
