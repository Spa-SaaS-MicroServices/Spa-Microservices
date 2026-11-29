// HTTP acceptance for publish/internal/public catalog (T-M2-D3) on the disposable PostgreSQL from run-integration.
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac, randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const { DataSource } = require('typeorm');
const { databaseOptions } = require('../dist/infrastructure/database/config');
const { seedCatalog, id } = require('../dist/infrastructure/database/seed');
const { createCatalogApp } = require('../dist/presentation/app');
const { CatalogError } = require('../dist/domain/catalog');

if (!/^catalog_[a-z0-9_]+_test$/.test(process.env.DB_NAME ?? ''))
  throw new Error('HTTP test chỉ chạy trên catalog_*_test');

const SECRET = 'catalog-http-test-secret-0123456789abcdef';
const A = id('10', 1);
const B = id('10', 2);
const A1 = id('20', 1);
const A2 = id('20', 2);
const users = {
  TO: { id: id('90', 2), role: 'TENANT_OWNER', tenantId: A, branchId: null },
  BM: { id: id('90', 3), role: 'BRANCH_MANAGER', tenantId: A, branchId: A1 },
  RC: { id: id('90', 4), role: 'RECEPTIONIST', tenantId: A, branchId: A1 },
  ST: { id: id('90', 5), role: 'STAFF', tenantId: A, branchId: A1 },
  CU: { id: id('90', 6), role: 'CUSTOMER', tenantId: null, branchId: null },
  TOB: { id: id('90', 7), role: 'TENANT_OWNER', tenantId: B, branchId: null },
};
const tenantStatus = { [A]: 'ACTIVE', [B]: 'ACTIVE' };
let identityDown = false;
const identity = {
  async accessContext(userId) {
    if (identityDown) throw new CatalogError(503, 'DEPENDENCY_UNAVAILABLE', 'down');
    const user = Object.values(users).find((u) => u.id === userId);
    if (!user) throw new CatalogError(401, 'UNAUTHENTICATED', 'x');
    return {
      user: { ...user, customerId: user.role === 'CUSTOMER' ? id('30', 1) : null, tokenVersion: 1 },
      tenant: user.tenantId ? { id: user.tenantId, status: tenantStatus[user.tenantId] } : null,
      isActive: true,
    };
  },
  async tenant(tenantId) {
    if (!tenantStatus[tenantId]) throw new CatalogError(404, 'NOT_FOUND', 'Không tìm thấy spa');
    return { id: tenantId, status: tenantStatus[tenantId] };
  },
};

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function token(user) {
  const header = b64({ alg: 'HS256', typ: 'JWT' });
  const payload = b64({
    sub: user.id,
    role: user.role,
    tenantId: user.tenantId,
    branchId: user.branchId,
    customerId: user.role === 'CUSTOMER' ? id('30', 1) : null,
    tokenVersion: 1,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 900,
  });
  const signature = createHmac('sha256', SECRET).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

let app;
let base;
let inspect;
async function call(method, path, { as, body, key = randomUUID(), headers = {} } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(as ? { authorization: `Bearer ${token(as)}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(method !== 'GET' && key ? { 'idempotency-key': key } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
const branchBody = (name = 'Chi nhánh mới') => ({
  name,
  address: '1 Nguyễn Huệ, Quận 1',
  lat: 10.77,
  lng: 106.7,
  openingHours: [{ dayOfWeek: 1, open: '09:00', close: '18:00' }],
  holidays: ['2030-01-01'],
});

test.before(async () => {
  const bin = require.resolve('typeorm/cli.js');
  const run = spawnSync(
    process.execPath,
    [
      bin,
      'migration:run',
      '-d',
      'dist/infrastructure/database/data-source.js',
      '--transaction',
      'each',
    ],
    { cwd: join(__dirname, '..'), encoding: 'utf8', env: process.env },
  );
  assert.equal(run.status, 0, run.stderr);
  const seedSource = new DataSource(databaseOptions('migration'));
  await seedSource.initialize();
  await seedCatalog(seedSource);
  await seedSource.destroy();
  inspect = new DataSource({
    ...databaseOptions('migration'),
    username: process.env.DB_INSPECT_USER,
    password: process.env.DB_INSPECT_PASSWORD,
  });
  await inspect.initialize();
  app = await createCatalogApp({
    identity,
    env: { ...process.env, JWT_SECRET: SECRET, INTERNAL_TOKEN: 'x'.repeat(40) },
  });
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
});
test.after(async () => {
  await app?.close();
  await inspect?.destroy();
});

const { vietnamToday, addDays } = require('../dist/domain/catalog');
const INTERNAL = 'x'.repeat(40);
const D = addDays(vietnamToday(), 1);
async function internal(path, { token: internalToken = INTERNAL, as } = {}) {
  const response = await fetch(`${base}${path}`, {
    headers: {
      ...(internalToken ? { 'x-internal-token': internalToken } : {}),
      ...(as ? { authorization: `Bearer ${token(as)}` } : {}),
    },
  });
  return { status: response.status, body: await response.json() };
}
const snapshotPath = (branchId, date, tenantId = A) =>
  `/internal/branches/${branchId}/planning-days/${date}?tenantId=${tenantId}`;

test('publish is idempotent per key, immutable per day and rejects other actors/dates', async () => {
  const date = addDays(D, 3);
  const key = `publish-${randomUUID()}`;
  const first = await call('POST', `/branches/${A1}/planning-days`, {
    as: users.TO,
    body: { date },
    key,
  });
  assert.equal(first.status, 201);
  assert.deepEqual(Object.keys(first.body).sort(), ['branchId', 'date', 'publishedAt', 'revision']);
  assert.deepEqual([first.body.branchId, first.body.date, first.body.revision], [A1, date, 1]);
  const replay = await call('POST', `/branches/${A1}/planning-days`, {
    as: users.TO,
    body: { date },
    key,
  });
  assert.deepEqual([replay.status, replay.body], [201, first.body]);
  const again = await call('POST', `/branches/${A1}/planning-days`, {
    as: users.BM,
    body: { date },
  });
  assert.deepEqual([again.status, again.body.code], [409, 'PLANNING_DAY_PUBLISHED']);
  assert.equal(
    (await call('POST', `/branches/${A2}/planning-days`, { as: users.BM, body: { date } })).status,
    404,
  );
  assert.equal(
    (await call('POST', `/branches/${A1}/planning-days`, { as: users.RC, body: { date } })).status,
    403,
  );
  assert.equal(
    (
      await call('POST', `/branches/${A1}/planning-days`, {
        as: users.TO,
        body: { date: addDays(vietnamToday(), -1) },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call('POST', `/branches/${A1}/planning-days`, {
        as: users.TO,
        body: { date: '2026-02-30' },
      })
    ).status,
    400,
  );
  assert.equal(
    (await call('POST', `/branches/${A1}/planning-days`, { as: users.TO, body: { date, x: 1 } }))
      .status,
    400,
  );
  assert.equal(
    (await call('POST', `/branches/${id('20', 3)}/planning-days`, { as: users.TO, body: { date } }))
      .status,
    404,
  );
  tenantStatus[A] = 'SUSPENDED';
  try {
    const suspended = await call('POST', `/branches/${A1}/planning-days`, {
      as: users.TO,
      body: { date: addDays(D, 9) },
    });
    assert.equal(suspended.body.code, 'TENANT_SUSPENDED');
  } finally {
    tenantStatus[A] = 'ACTIVE';
  }
});

test('concurrent publishes of one branch-day create exactly one snapshot', async () => {
  const date = addDays(D, 4);
  const results = await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      call('POST', `/branches/${A1}/planning-days`, {
        as: i % 2 ? users.BM : users.TO,
        body: { date },
      }),
    ),
  );
  assert.equal(
    results.filter((r) => r.status === 201).length,
    1,
    JSON.stringify(results.map((r) => r.body)),
  );
  assert.ok(
    results
      .filter((r) => r.status !== 201)
      .every((r) => r.status === 409 && r.body.code === 'PLANNING_DAY_PUBLISHED'),
    JSON.stringify(results.map((r) => r.body)),
  );
  const [{ n }] = await inspect.query(
    `SELECT count(*)::int AS n FROM catalog_planning_day WHERE branch_id = $1 AND local_date = $2`,
    [A1, date],
  );
  assert.equal(n, 1);
  // Same key fired concurrently: one write; others replay 201 or report REQUEST_IN_PROGRESS.
  const key = `same-${randomUUID()}`;
  const sameDate = addDays(D, 6);
  const same = await Promise.all(
    Array.from({ length: 8 }, () =>
      call('POST', `/branches/${A2}/planning-days`, {
        as: users.TO,
        body: { date: sameDate },
        key,
      }),
    ),
  );
  const created = same.filter((r) => r.status === 201);
  assert.ok(created.length >= 1, JSON.stringify(same));
  assert.ok(created.every((r) => r.body.publishedAt === created[0].body.publishedAt));
  assert.ok(
    same.every((r) => r.status === 201 || r.body.code === 'REQUEST_IN_PROGRESS'),
    JSON.stringify(same),
  );
  const [{ m }] = await inspect.query(
    `SELECT count(*)::int AS m FROM catalog_planning_day WHERE branch_id = $1 AND local_date = $2`,
    [A2, sameDate],
  );
  assert.equal(m, 1);
});

test('IT02: price change after publish keeps old snapshot; next published day uses new price; holiday closed', async () => {
  const massage = id('40', 1);
  const before = await internal(snapshotPath(A1, D));
  assert.equal(before.status, 200);
  const oldPrice = before.body.services.find((s) => s.id === massage).unitPrice;
  const newPrice = oldPrice + 10000;
  const update = await call('PUT', `/services/${massage}`, {
    as: users.TO,
    body: {
      categoryId: id('41', 1),
      name: 'Massage thư giãn 60 phút',
      description: null,
      durationMinutes: 60,
      basePrice: newPrice,
      commissionRate: 0.05,
      imageUrl: null,
    },
  });
  assert.equal(update.status, 200);
  const after = await internal(snapshotPath(A1, D));
  assert.deepEqual(after.body, before.body);
  const nextDay = addDays(D, 5);
  assert.equal(
    (await call('POST', `/branches/${A1}/planning-days`, { as: users.TO, body: { date: nextDay } }))
      .status,
    201,
  );
  const next = await internal(snapshotPath(A1, nextDay));
  assert.equal(next.body.services.find((s) => s.id === massage).unitPrice, newPrice);
  // D+2 is the seeded holiday: published snapshot has no opening window → no slots.
  const holiday = addDays(D, 2);
  const everyDay = [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
    dayOfWeek,
    open: '09:00',
    close: '18:00',
  }));
  const reset = await call('PUT', `/branches/${A1}`, {
    as: users.TO,
    body: {
      name: 'An Nhiên Quận 1',
      address: '12 Lê Lợi, Quận 1, TP.HCM',
      openingHours: everyDay,
      holidays: [holiday],
    },
  });
  assert.equal(reset.status, 200);
  assert.equal(
    (await call('POST', `/branches/${A1}/planning-days`, { as: users.TO, body: { date: holiday } }))
      .status,
    201,
  );
  const closed = await internal(snapshotPath(A1, holiday));
  assert.deepEqual([closed.body.openAt, closed.body.closeAt], [null, null]);
});

test('internal planning-day: token required, unpublished 409, other tenant 404, contract shape', async () => {
  assert.equal((await internal(snapshotPath(A1, D), { token: null })).status, 401);
  assert.equal((await internal(snapshotPath(A1, D), { token: 'z'.repeat(40) })).status, 401);
  const unpublished = await internal(snapshotPath(A1, addDays(D, 30)));
  assert.deepEqual(
    [unpublished.status, unpublished.body.code],
    [409, 'PLANNING_DAY_NOT_PUBLISHED'],
  );
  assert.equal((await internal(snapshotPath(A1, D, B))).status, 404);
  assert.equal((await internal(`/internal/branches/${A1}/planning-days/${D}`)).status, 400);
  const ok = await internal(snapshotPath(A1, D));
  assert.deepEqual(Object.keys(ok.body).sort(), [
    'branchId',
    'closeAt',
    'date',
    'openAt',
    'resources',
    'revision',
    'services',
    'tenantId',
  ]);
  assert.ok(ok.body.services.every((s) => 'commissionRate' in s && Array.isArray(s.requirements)));
  assert.ok(ok.body.resources.every((r) => r.branchId === A1 && r.tenantId === A));
});

test('internal branch lookup for workforce: token + TO/BM JWT of the same tenant', async () => {
  const path = (branchId, tenantId = A) => `/internal/branches/${branchId}?tenantId=${tenantId}`;
  const to = await internal(path(A1), { as: users.TO });
  assert.deepEqual([to.status, to.body.id, to.body.tenantId], [200, A1, A]);
  const dispatch = await internal(path(A2), { as: users.BM });
  assert.equal(dispatch.status, 200, 'BM reads dispatch branch of same tenant');
  assert.equal((await internal(path(A1, B), { as: users.TO })).status, 404);
  assert.equal((await internal(path(id('20', 3), A), { as: users.TO })).status, 404);
  assert.equal((await internal(path(A1), { as: users.RC })).status, 403);
  assert.equal((await internal(path(A1))).status, 401);
  assert.equal((await internal(path(A1), { as: users.TO, token: null })).status, 401);
});

test('list published days by range for TO/BM own branch', async () => {
  const list = await call('GET', `/branches/${A1}/planning-days?from=${D}&to=${addDays(D, 5)}`, {
    as: users.BM,
  });
  assert.equal(list.status, 200);
  const dates = list.body.items.map((d) => d.date);
  assert.ok(dates.includes(D) && dates.includes(addDays(D, 3)));
  assert.equal(
    (await call('GET', `/branches/${A2}/planning-days?from=${D}&to=${D}`, { as: users.BM })).status,
    404,
  );
  assert.equal(
    (await call('GET', `/branches/${A1}/planning-days?from=${D}`, { as: users.TO })).status,
    400,
  );
  assert.equal(
    (
      await call('GET', `/branches/${A1}/planning-days?from=${addDays(D, 1)}&to=${D}`, {
        as: users.TO,
      })
    ).status,
    400,
  );
  assert.equal(
    (await call('GET', `/branches/${A1}/planning-days?from=${D}&to=${D}`, { as: users.RC })).status,
    403,
  );
});

test('public storefront: directory tenant only, active branches/services, no commission fields', async () => {
  const hidden = await call('POST', '/branches', {
    as: users.TO,
    body: { name: 'Ẩn công khai', address: 'X', openingHours: [], holidays: [] },
  });
  await call('PATCH', `/branches/${hidden.body.id}/active`, {
    as: users.TO,
    body: { isActive: false },
  });
  const branches = await call('GET', `/public/tenants/${A}/branches?pageSize=100`);
  assert.equal(branches.status, 200);
  assert.ok(branches.body.items.every((b) => b.isActive && b.tenantId === A));
  assert.ok(!branches.body.items.some((b) => b.id === hidden.body.id));
  assert.equal((await call('GET', `/public/tenants/${id('10', 9)}/branches`)).status, 404);

  const services = await call('GET', `/public/tenants/${A}/services?branchId=${A1}&pageSize=100`);
  assert.equal(services.status, 200);
  assert.ok(services.body.items.length >= 2);
  assert.ok(services.body.items.every((s) => s.isActive && !('commissionRate' in s)));
  assert.deepEqual(Object.keys(services.body.items[0]).sort(), [
    'basePrice',
    'categoryId',
    'description',
    'durationMinutes',
    'id',
    'imageUrl',
    'isActive',
    'name',
    'tenantId',
  ]);
  const search = await call(
    'GET',
    `/public/tenants/${A}/services?branchId=${A1}&q=${encodeURIComponent('chăm sóc')}`,
  );
  assert.deepEqual(
    search.body.items.map((s) => s.id),
    [id('40', 2)],
  );
  assert.equal((await call('GET', `/public/tenants/${A}/services`)).status, 400);
  assert.equal(
    (await call('GET', `/public/tenants/${A}/services?branchId=${id('20', 3)}`)).status,
    404,
  );
  assert.equal(
    (await call('GET', `/public/tenants/${A}/services?branchId=${hidden.body.id}`)).status,
    404,
  );

  const detail = await call('GET', `/public/tenants/${A}/services/${id('40', 1)}?branchId=${A1}`);
  assert.equal(detail.status, 200);
  assert.ok(!('commissionRate' in detail.body));
  assert.equal(
    (await call('GET', `/public/tenants/${B}/services/${id('40', 1)}?branchId=${id('20', 3)}`))
      .status,
    404,
  );
  const extra = await call('POST', '/services', {
    as: users.TO,
    body: { name: 'Sắp ẩn', durationMinutes: 30, basePrice: 1000 },
  });
  await call('PATCH', `/services/${extra.body.id}/active`, {
    as: users.TO,
    body: { isActive: false },
  });
  assert.equal(
    (await call('GET', `/public/tenants/${A}/services/${extra.body.id}?branchId=${A1}`)).status,
    404,
  );
  const listed = await call('GET', `/public/tenants/${A}/services?branchId=${A1}&pageSize=100`);
  assert.ok(!listed.body.items.some((s) => s.id === extra.body.id));
});

test('review fixes: forwarded staff JWT must match tenant; replay after date passes; public status', async () => {
  const response = await fetch(`${base}${snapshotPath(A1, D, A)}`, {
    headers: { 'x-internal-token': INTERNAL, authorization: `Bearer ${token(users.TOB)}` },
  });
  assert.equal(response.status, 404);
  const customer = await fetch(`${base}${snapshotPath(A1, D, A)}`, {
    headers: { 'x-internal-token': INTERNAL, authorization: `Bearer ${token(users.CU)}` },
  });
  assert.equal(customer.status, 200, 'customer booking has no tenant in JWT');
  // A publish replayed with the same key after its date passed returns the stored 201.
  const key = `late-${randomUUID()}`;
  const date = addDays(D, 7);
  const first = await call('POST', `/branches/${A2}/planning-days`, {
    as: users.TO,
    body: { date },
    key,
  });
  assert.equal(first.status, 201);
  const later = await createCatalogApp({
    identity,
    clock: { now: () => new Date(Date.now() + 30 * 86400_000) },
    env: { ...process.env, JWT_SECRET: SECRET, INTERNAL_TOKEN: INTERNAL },
  });
  await later.listen(0, '127.0.0.1');
  try {
    const replay = await fetch(
      `http://127.0.0.1:${later.getHttpServer().address().port}/branches/${A2}/planning-days`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token(users.TO)}`,
          'content-type': 'application/json',
          'idempotency-key': key,
        },
        body: JSON.stringify({ date }),
      },
    );
    assert.deepEqual([replay.status, await replay.json()], [201, first.body]);
  } finally {
    await later.close();
  }
  const pending = {
    ...identity,
    tenant: async (tenantId) => ({ id: tenantId, status: 'PENDING' }),
  };
  const strict = await createCatalogApp({
    identity: pending,
    env: { ...process.env, JWT_SECRET: SECRET, INTERNAL_TOKEN: INTERNAL },
  });
  await strict.listen(0, '127.0.0.1');
  try {
    const res = await fetch(
      `http://127.0.0.1:${strict.getHttpServer().address().port}/public/tenants/${A}/branches`,
    );
    assert.equal(res.status, 404);
  } finally {
    await strict.close();
  }
});
