// HTTP acceptance for master catalog (T-M2-D2) on the disposable PostgreSQL from run-integration.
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

test('health is business mode; auth required; roles outside contract get 403', async () => {
  assert.deepEqual((await call('GET', '/health')).body, {
    status: 'ok',
    service: 'catalog-service',
    mode: 'business',
  });
  const anonymous = await call('GET', '/branches');
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.body.code, 'UNAUTHENTICATED');
  assert.match(anonymous.body.requestId, /^[0-9a-f-]{36}$/);
  const forged = await fetch(`${base}/branches`, {
    headers: { authorization: `Bearer ${token(users.TO).slice(0, -2)}xx` },
  });
  assert.equal(forged.status, 401);
  for (const as of [users.ST, users.CU])
    assert.equal((await call('GET', '/branches', { as })).status, 403);
  assert.equal((await call('GET', '/service-categories', { as: users.RC })).status, 403);
  identityDown = true;
  try {
    assert.equal((await call('GET', '/branches', { as: users.TO })).status, 503);
  } finally {
    identityDown = false;
  }
});

test('branch list is tenant-scoped; BM only sees own branch; ids outside scope are 404', async () => {
  const to = await call('GET', '/branches?pageSize=100', { as: users.TO });
  assert.equal(to.status, 200);
  assert.ok(to.body.items.every((b) => b.tenantId === A));
  assert.ok(to.body.items.some((b) => b.id === A2));
  const bm = await call('GET', '/branches', { as: users.BM });
  assert.deepEqual(
    bm.body.items.map((b) => b.id),
    [A1],
  );
  assert.equal((await call('GET', `/branches?branchId=${A2}`, { as: users.BM })).status, 404);
  const tob = await call('GET', '/branches', { as: users.TOB });
  assert.deepEqual(
    tob.body.items.map((b) => b.id),
    [id('20', 3)],
  );
  for (const as of [users.TO, users.BM]) {
    const own = await call('GET', `/branches?branchId=${A1}`, { as });
    assert.deepEqual([own.status, own.body.items.map((b) => b.id)], [200, [A1]]);
  }
  assert.equal(
    (await call('GET', `/branches?branchId=${id('20', 3)}`, { as: users.TO })).status,
    404,
  );
  const search = await call('GET', `/branches?q=${encodeURIComponent('quận 3')}`, { as: users.TO });
  assert.deepEqual(
    search.body.items.map((b) => b.id),
    [A2],
  );
  for (const bad of ['page=0', 'pageSize=101', 'foo=1', 'branchId=abc'])
    assert.equal((await call('GET', `/branches?${bad}`, { as: users.TO })).status, 400, bad);
});

test('create branch is idempotent per key and validated against the contract', async () => {
  const key = `branch-${randomUUID()}`;
  const first = await call('POST', '/branches', { as: users.TO, body: branchBody('Idem'), key });
  assert.equal(first.status, 201);
  assert.deepEqual(Object.keys(first.body).sort(), [
    'address',
    'holidays',
    'id',
    'isActive',
    'lat',
    'lng',
    'name',
    'openingHours',
    'tenantId',
  ]);
  const replay = await call('POST', '/branches', { as: users.TO, body: branchBody('Idem'), key });
  assert.deepEqual([replay.status, replay.body.id], [201, first.body.id]);
  const [{ n }] = await inspect.query(`SELECT count(*)::int AS n FROM branch WHERE name = 'Idem'`);
  assert.equal(n, 1);
  const conflict = await call('POST', '/branches', { as: users.TO, body: branchBody('Khác'), key });
  assert.deepEqual([conflict.status, conflict.body.code], [409, 'IDEMPOTENCY_CONFLICT']);
  assert.equal(
    (await call('POST', '/branches', { as: users.TO, body: branchBody(), key: null })).status,
    400,
  );
  assert.equal(
    (await call('POST', '/branches', { as: users.TO, body: { ...branchBody(), x: 1 } })).status,
    400,
  );
  const badHours = await call('POST', '/branches', {
    as: users.TO,
    body: { ...branchBody(), openingHours: [{ dayOfWeek: 1, open: '18:00', close: '09:00' }] },
  });
  assert.equal(badHours.status, 400);
  assert.equal(badHours.body.details[0].field, 'openingHours[0]');
  assert.equal((await call('POST', '/branches', { as: users.BM, body: branchBody() })).status, 403);
  const [audit] = await inspect.query(
    `SELECT tenant_id, actor_id, action FROM audit_log WHERE entity_id = $1`,
    [first.body.id],
  );
  assert.deepEqual(audit, { tenant_id: A, actor_id: users.TO.id, action: 'BRANCH_CREATED' });
});

test('BM edits only own branch; hiding a branch is TO-only', async () => {
  const own = await call('PUT', `/branches/${A1}`, {
    as: users.BM,
    body: {
      ...branchBody('An Nhiên Quận 1'),
      openingHours: [
        { dayOfWeek: 0, open: '09:00', close: '18:00' },
        { dayOfWeek: 1, open: '09:00', close: '18:00' },
        { dayOfWeek: 2, open: '09:00', close: '18:00' },
        { dayOfWeek: 3, open: '09:00', close: '18:00' },
        { dayOfWeek: 4, open: '09:00', close: '18:00' },
        { dayOfWeek: 5, open: '09:00', close: '18:00' },
        { dayOfWeek: 6, open: '09:00', close: '18:00' },
      ],
    },
  });
  assert.equal(own.status, 200);
  assert.equal(own.body.lat, 10.77);
  assert.equal(
    (await call('PUT', `/branches/${A2}`, { as: users.BM, body: branchBody() })).status,
    404,
  );
  assert.equal(
    (await call('PUT', `/branches/${id('20', 3)}`, { as: users.TO, body: branchBody() })).status,
    404,
  );
  assert.equal(
    (await call('PATCH', `/branches/${A1}/active`, { as: users.BM, body: { isActive: false } }))
      .status,
    403,
  );
  const created = await call('POST', '/branches', { as: users.TO, body: branchBody('Sẽ ẩn') });
  const hidden = await call('PATCH', `/branches/${created.body.id}/active`, {
    as: users.TO,
    body: { isActive: false },
  });
  assert.deepEqual([hidden.status, hidden.body.isActive], [200, false]);
});

test('categories/resource types: unique name per tenant, TO-only writes', async () => {
  const dup = await call('POST', '/service-categories', {
    as: users.TO,
    body: { name: ' massage ' },
  });
  assert.deepEqual([dup.status, dup.body.code], [409, 'CONFLICT']);
  const other = await call('POST', '/service-categories', {
    as: users.TOB,
    body: { name: 'Chăm sóc da' },
  });
  assert.equal(other.status, 201, 'same name allowed in another tenant');
  const type = await call('POST', '/resource-types', { as: users.TO, body: { name: 'Giường' } });
  assert.equal(type.status, 201);
  assert.deepEqual(Object.keys(type.body).sort(), ['id', 'isActive', 'name']);
  assert.equal(
    (await call('POST', '/resource-types', { as: users.BM, body: { name: 'X' } })).status,
    403,
  );
  const renamed = await call('PUT', `/resource-types/${type.body.id}`, {
    as: users.TO,
    body: { name: 'Giường đôi' },
  });
  assert.equal(renamed.body.name, 'Giường đôi');
  assert.equal(
    (await call('PUT', `/resource-types/${type.body.id}`, { as: users.TOB, body: { name: 'Y' } }))
      .status,
    404,
  );
  const bmList = await call('GET', '/resource-types?pageSize=100', { as: users.BM });
  assert.ok(bmList.body.items.some((t) => t.id === type.body.id));
});

test('price change opens a new period and never rewrites the published snapshot', async () => {
  const massage = id('40', 1);
  const [before] = await inspect.query(
    `SELECT snapshot FROM catalog_planning_day WHERE branch_id = $1 ORDER BY local_date LIMIT 1`,
    [A1],
  );
  const body = {
    categoryId: id('41', 1),
    name: 'Massage thư giãn 60 phút',
    description: 'Massage toàn thân với tinh dầu.',
    durationMinutes: 60,
    basePrice: 550000,
    commissionRate: 0.05,
    imageUrl: null,
  };
  const updated = await call('PUT', `/services/${massage}`, { as: users.TO, body });
  assert.deepEqual([updated.status, updated.body.basePrice], [200, 550000]);
  const prices = await inspect.query(
    `SELECT amount::int AS amount, effective_to IS NULL AS open FROM service_price
     WHERE service_id = $1 ORDER BY effective_from`,
    [massage],
  );
  assert.deepEqual(prices, [
    { amount: 500000, open: false },
    { amount: 550000, open: true },
  ]);
  const [after] = await inspect.query(
    `SELECT snapshot FROM catalog_planning_day WHERE branch_id = $1 ORDER BY local_date LIMIT 1`,
    [A1],
  );
  assert.deepEqual(after.snapshot, before.snapshot);
  assert.equal(after.snapshot.services.find((s) => s.id === massage).unitPrice, 500000);
  // Same price again: no new period.
  await call('PUT', `/services/${massage}`, { as: users.TO, body });
  const [{ n }] = await inspect.query(
    `SELECT count(*)::int AS n FROM service_price WHERE service_id = $1`,
    [massage],
  );
  assert.equal(n, 2);
  const rc = await call('GET', '/services?q=massage', { as: users.RC });
  assert.equal(rc.status, 200);
  assert.equal(rc.body.items.find((s) => s.id === massage).basePrice, 550000);
  assert.equal((await call('PUT', `/services/${massage}`, { as: users.TOB, body })).status, 404);
  assert.equal((await call('PUT', `/services/${massage}`, { as: users.BM, body })).status, 403);
});

test('create service validates BR05 and category ownership', async () => {
  const body = { name: 'Gội đầu', durationMinutes: 30, basePrice: 120000 };
  const created = await call('POST', '/services', { as: users.TO, body });
  assert.equal(created.status, 201);
  assert.deepEqual(
    [
      created.body.categoryId,
      created.body.description,
      created.body.commissionRate,
      created.body.isActive,
    ],
    [null, null, null, true],
  );
  for (const bad of [
    { durationMinutes: 601 },
    { basePrice: 1.5 },
    { commissionRate: 0.12345 },
    { basePrice: -1 },
  ])
    assert.equal(
      (await call('POST', '/services', { as: users.TO, body: { ...body, ...bad } })).status,
      400,
    );
  const foreign = await call('POST', '/services', {
    as: users.TO,
    body: { ...body, categoryId: id('41', 3) },
  });
  assert.equal(foreign.status, 404);
  const hidden = await call('PATCH', `/services/${created.body.id}/active`, {
    as: users.TO,
    body: { isActive: false },
  });
  assert.equal(hidden.body.isActive, false);
});

test('requirements: BM may replace, types must belong to tenant, quantities 1..20', async () => {
  const skin = id('40', 2);
  const put = await call('PUT', `/services/${skin}/resource-requirements`, {
    as: users.BM,
    body: { items: [{ resourceTypeId: id('61', 1), quantity: 2 }] },
  });
  assert.deepEqual(put.body, { items: [{ resourceTypeId: id('61', 1), quantity: 2 }] });
  const get = await call('GET', `/services/${skin}/resource-requirements`, { as: users.TO });
  assert.deepEqual(get.body, put.body);
  const foreign = await call('PUT', `/services/${skin}/resource-requirements`, {
    as: users.TO,
    body: { items: [{ resourceTypeId: id('61', 3), quantity: 1 }] },
  });
  assert.equal(foreign.status, 404);
  const dup = await call('PUT', `/services/${skin}/resource-requirements`, {
    as: users.TO,
    body: {
      items: [
        { resourceTypeId: id('61', 1), quantity: 1 },
        { resourceTypeId: id('61', 1), quantity: 2 },
      ],
    },
  });
  assert.equal(dup.status, 400);
  assert.equal(
    (await call('GET', `/services/${skin}/resource-requirements`, { as: users.RC })).status,
    403,
  );
  // restore fixture shape for later suites
  await call('PUT', `/services/${skin}/resource-requirements`, {
    as: users.TO,
    body: {
      items: [
        { resourceTypeId: id('61', 1), quantity: 1 },
        { resourceTypeId: id('61', 2), quantity: 1 },
      ],
    },
  });
});

test('resources: BM CRUD within own branch, RC read-only own branch, status master only', async () => {
  const created = await call('POST', '/resources', {
    as: users.BM,
    body: { branchId: A1, typeId: id('61', 1), name: 'Phòng 102' },
  });
  assert.deepEqual(
    [created.status, created.body.status, created.body.isActive],
    [201, 'AVAILABLE', true],
  );
  assert.equal(
    (
      await call('POST', '/resources', {
        as: users.BM,
        body: { branchId: A2, typeId: id('61', 1), name: 'X' },
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await call('POST', '/resources', {
        as: users.TO,
        body: { branchId: A1, typeId: id('61', 3), name: 'X' },
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await call('PUT', `/resources/${id('60', 3)}`, {
        as: users.BM,
        body: { branchId: A1, typeId: id('61', 1), name: 'X' },
      })
    ).status,
    404,
  );
  const maintenance = await call('PATCH', `/resources/${created.body.id}/status`, {
    as: users.BM,
    body: { status: 'MAINTENANCE' },
  });
  assert.equal(maintenance.body.status, 'MAINTENANCE');
  assert.equal(
    (
      await call('PATCH', `/resources/${created.body.id}/status`, {
        as: users.BM,
        body: { status: 'IN_USE' },
      })
    ).status,
    400,
  );
  const rc = await call('GET', '/resources?pageSize=100', { as: users.RC });
  assert.equal(rc.status, 200);
  assert.ok(rc.body.items.length >= 2 && rc.body.items.every((r) => r.branchId === A1));
  assert.equal((await call('GET', `/resources?branchId=${A2}`, { as: users.RC })).status, 404);
  assert.equal(
    (
      await call('PATCH', `/resources/${created.body.id}/active`, {
        as: users.RC,
        body: { isActive: false },
      })
    ).status,
    403,
  );
  const hidden = await call('PATCH', `/resources/${created.body.id}/active`, {
    as: users.TO,
    body: { isActive: false },
  });
  assert.equal(hidden.body.isActive, false);
});

test('suspended tenant can read but every master write is 403 TENANT_SUSPENDED', async () => {
  tenantStatus[A] = 'SUSPENDED';
  try {
    assert.equal((await call('GET', '/services', { as: users.TO })).status, 200);
    const write = await call('POST', '/service-categories', {
      as: users.TO,
      body: { name: 'Mới' },
    });
    assert.deepEqual([write.status, write.body.code], [403, 'TENANT_SUSPENDED']);
    const bm = await call('PATCH', `/resources/${id('60', 1)}/status`, {
      as: users.BM,
      body: { status: 'MAINTENANCE' },
    });
    assert.equal(bm.body.code, 'TENANT_SUSPENDED');
  } finally {
    tenantStatus[A] = 'ACTIVE';
  }
});

test('review fixes: auth before query validation, canonical idempotency hash, key reuse on other target', async () => {
  assert.equal((await call('GET', '/branches?pageSize=500')).status, 401);
  const key = `req-${randomUUID()}`;
  const skin = id('40', 2);
  const items = [
    { resourceTypeId: id('61', 2), quantity: 1 },
    { resourceTypeId: id('61', 1), quantity: 1 },
  ];
  const first = await call('PUT', `/services/${skin}/resource-requirements`, {
    as: users.TO,
    body: { items },
    key,
  });
  assert.equal(first.status, 200);
  // Same meaning, different key/array order → replay, not IDEMPOTENCY_CONFLICT.
  const reordered = await call('PUT', `/services/${skin}/resource-requirements`, {
    as: users.TO,
    body: {
      items: [...items]
        .reverse()
        .map((i) => ({ quantity: i.quantity, resourceTypeId: i.resourceTypeId })),
    },
    key,
  });
  assert.deepEqual([reordered.status, reordered.body], [200, first.body]);
  // Same key on another service → conflict instead of a second write.
  const other = await call('PUT', `/services/${id('40', 1)}/resource-requirements`, {
    as: users.TO,
    body: { items },
    key,
  });
  assert.deepEqual([other.status, other.body.code], [409, 'IDEMPOTENCY_CONFLICT']);
});

test('price change from an instance whose clock lags still opens a later period', async () => {
  const lagging = await createCatalogApp({
    identity,
    clock: { now: () => new Date(Date.now() - 3600_000) },
    env: { ...process.env, JWT_SECRET: SECRET, INTERNAL_TOKEN: 'x'.repeat(40) },
  });
  await lagging.listen(0, '127.0.0.1');
  const laggingBase = `http://127.0.0.1:${lagging.getHttpServer().address().port}`;
  try {
    const service = id('40', 1);
    const body = {
      categoryId: id('41', 1),
      name: 'Massage thư giãn 60 phút',
      description: 'Massage toàn thân với tinh dầu.',
      durationMinutes: 60,
      basePrice: 560000,
      commissionRate: 0.05,
      imageUrl: null,
    };
    const response = await fetch(`${laggingBase}/services/${service}`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${token(users.TO)}`,
        'content-type': 'application/json',
        'idempotency-key': randomUUID(),
      },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).basePrice, 560000);
    const current = await call('GET', '/services?q=massage', { as: users.TO });
    assert.equal(current.body.items.find((s) => s.id === service).basePrice, 560000);
    const [{ open }] = await inspect.query(
      `SELECT count(*)::int AS open FROM service_price WHERE service_id = $1 AND effective_to IS NULL`,
      [service],
    );
    assert.equal(open, 1);
  } finally {
    await lagging.close();
  }
});

test('identity 403 TENANT_SUSPENDED is passed through, other 403 stay FORBIDDEN', async () => {
  const http = require('node:http');
  const { HttpIdentity, IdentityClient } = require('../dist/infrastructure/http/identity');
  let code = 'TENANT_SUSPENDED';
  const server = http.createServer((req, res) => {
    res.writeHead(403, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ code, message: 'x', requestId: randomUUID() }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const client = new IdentityClient(`http://127.0.0.1:${server.address().port}`, 'y'.repeat(40));
  const adapter = new HttpIdentity(client);
  try {
    await assert.rejects(adapter.accessContext(users.BM.id, { requestId: randomUUID() }), {
      code: 'TENANT_SUSPENDED',
      status: 403,
    });
    code = 'FORBIDDEN';
    await assert.rejects(adapter.accessContext(users.BM.id, { requestId: randomUUID() }), {
      code: 'FORBIDDEN',
    });
  } finally {
    server.close();
  }
});

test('names: resource unique per branch (case-insensitive, hidden included), service unique per tenant', async () => {
  // Seed: 'Phòng 101' ở A1, 'Phòng 201' ở A2; dịch vụ 'Massage thư giãn 60 phút'.
  const room = id('61', 1);
  const dup = await call('POST', '/resources', {
    as: users.BM,
    body: { branchId: A1, typeId: room, name: ' phòng 101 ' },
  });
  assert.deepEqual([dup.status, dup.body.code], [409, 'CONFLICT']);
  assert.match(dup.body.message, /chi nhánh này/);
  const otherBranch = await call('POST', '/resources', {
    as: users.TO,
    body: { branchId: A2, typeId: room, name: 'Phòng 101' },
  });
  assert.equal(otherBranch.status, 201, 'same name allowed in another branch');
  const otherTenant = await call('POST', '/resources', {
    as: users.TOB,
    body: { branchId: id('20', 3), typeId: id('61', 3), name: 'Phòng 101' },
  });
  assert.equal(otherTenant.status, 201, 'same name allowed in another tenant');

  const temp = await call('POST', '/resources', {
    as: users.BM,
    body: { branchId: A1, typeId: room, name: 'Phòng tạm' },
  });
  assert.equal(temp.status, 201);
  // Sửa giữ nguyên tên của chính nó vẫn được; đổi sang tên đã có thì 409.
  const same = await call('PUT', `/resources/${temp.body.id}`, {
    as: users.BM,
    body: { branchId: A1, typeId: room, name: 'PHÒNG TẠM' },
  });
  assert.equal(same.status, 200);
  const clash = await call('PUT', `/resources/${temp.body.id}`, {
    as: users.BM,
    body: { branchId: A1, typeId: room, name: 'Phòng 101' },
  });
  assert.equal(clash.status, 409);
  // Tài nguyên đã ẩn vẫn giữ tên: hiện lại cái cũ thay vì tạo trùng.
  await call('PATCH', `/resources/${temp.body.id}/active`, {
    as: users.BM,
    body: { isActive: false },
  });
  const overHidden = await call('POST', '/resources', {
    as: users.BM,
    body: { branchId: A1, typeId: room, name: 'Phòng tạm' },
  });
  assert.equal(overHidden.status, 409);
  // Chuyển sang chi nhánh có tên trùng cũng bị chặn.
  const move = await call('PUT', `/resources/${otherBranch.body.id}`, {
    as: users.TO,
    body: { branchId: A1, typeId: room, name: 'Phòng 101' },
  });
  assert.equal(move.status, 409);

  const svcDup = await call('POST', '/services', {
    as: users.TO,
    body: { name: 'MASSAGE THƯ GIÃN 60 PHÚT', durationMinutes: 60, basePrice: 1 },
  });
  assert.deepEqual([svcDup.status, svcDup.body.code], [409, 'CONFLICT']);
  assert.match(svcDup.body.message, /Tên dịch vụ/);
  const svcOtherTenant = await call('POST', '/services', {
    as: users.TOB,
    body: { name: 'Massage thư giãn 60 phút', durationMinutes: 60, basePrice: 1 },
  });
  assert.equal(svcOtherTenant.status, 201, 'same service name allowed in another tenant');
  // Bản ghi lỗi không để lại audit hay idempotency DONE (transaction rollback).
  const [{ rows }] = await inspect.query(
    `SELECT count(*)::int AS rows FROM resource WHERE tenant_id = $1 AND branch_id = $2
       AND lower(name) = 'phòng 101'`,
    [A, A1],
  );
  assert.equal(rows, 1);
  for (const r of [otherBranch.body.id])
    await call('PATCH', `/resources/${r}/active`, { as: users.TO, body: { isActive: false } });
  await call('PATCH', `/services/${svcOtherTenant.body.id}/active`, {
    as: users.TOB,
    body: { isActive: false },
  });
});

test('names: two concurrent creates with the same resource name → exactly one 201', async () => {
  const body = { branchId: A1, typeId: id('61', 1), name: 'Phòng đồng thời' };
  const results = await Promise.all(
    Array.from({ length: 6 }, () => call('POST', '/resources', { as: users.TO, body })),
  );
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [201, 409, 409, 409, 409, 409]);
  const winner = results.find((r) => r.status === 201);
  await call('PATCH', `/resources/${winner.body.id}/active`, {
    as: users.TO,
    body: { isActive: false },
  });
});

test('hidden resource type / branch / category cannot receive new links; existing links stay editable', async () => {
  const type = await call('POST', '/resource-types', { as: users.TO, body: { name: 'Bồn ngâm' } });
  const branch = await call('POST', '/branches', { as: users.TO, body: branchBody('Sắp tạm ẩn') });
  const category = await call('POST', '/service-categories', {
    as: users.TO,
    body: { name: 'Nhóm sắp ẩn' },
  });
  assert.deepEqual([type.status, branch.status, category.status], [201, 201, 201]);
  const tub = await call('POST', '/resources', {
    as: users.TO,
    body: { branchId: A1, typeId: type.body.id, name: 'Bồn 1' },
  });
  const inBranch = await call('POST', '/resources', {
    as: users.TO,
    body: { branchId: branch.body.id, typeId: id('61', 1), name: 'Phòng chi nhánh ẩn' },
  });
  const svcBody = (name, categoryId) => ({
    name,
    durationMinutes: 30,
    basePrice: 100000,
    categoryId,
  });
  const inCategory = await call('POST', '/services', {
    as: users.TO,
    body: svcBody('Dịch vụ trong nhóm sắp ẩn', category.body.id),
  });
  const plain = await call('POST', '/services', {
    as: users.TO,
    body: svcBody('Dịch vụ không nhóm', null),
  });
  const reqs = await call('PUT', `/services/${inCategory.body.id}/resource-requirements`, {
    as: users.TO,
    body: { items: [{ resourceTypeId: type.body.id, quantity: 1 }] },
  });
  assert.deepEqual(
    [tub.status, inBranch.status, inCategory.status, plain.status, reqs.status],
    [201, 201, 201, 201, 200],
  );

  for (const [path, target] of [
    ['resource-types', type.body.id],
    ['branches', branch.body.id],
    ['service-categories', category.body.id],
  ])
    assert.equal(
      (
        await call('PATCH', `/${path}/${target}/active`, {
          as: users.TO,
          body: { isActive: false },
        })
      ).status,
      200,
    );

  // Gắn mới → 409 với mã riêng.
  const newOfType = await call('POST', '/resources', {
    as: users.TO,
    body: { branchId: A1, typeId: type.body.id, name: 'Bồn 2' },
  });
  assert.deepEqual([newOfType.status, newOfType.body.code], [409, 'RESOURCE_TYPE_INACTIVE']);
  const newInBranch = await call('POST', '/resources', {
    as: users.TO,
    body: { branchId: branch.body.id, typeId: id('61', 1), name: 'Phòng mới' },
  });
  assert.deepEqual([newInBranch.status, newInBranch.body.code], [409, 'BRANCH_INACTIVE']);
  const moveToHidden = await call('PUT', `/resources/${tub.body.id}`, {
    as: users.TO,
    body: { branchId: branch.body.id, typeId: type.body.id, name: 'Bồn 1' },
  });
  assert.equal(moveToHidden.body.code, 'BRANCH_INACTIVE');
  const switchType = await call('PUT', `/resources/${id('60', 1)}`, {
    as: users.TO,
    body: { branchId: A1, typeId: type.body.id, name: 'Phòng 101' },
  });
  assert.equal(switchType.body.code, 'RESOURCE_TYPE_INACTIVE');
  const newService = await call('POST', '/services', {
    as: users.TO,
    body: svcBody('Dịch vụ vào nhóm ẩn', category.body.id),
  });
  assert.deepEqual([newService.status, newService.body.code], [409, 'CATEGORY_INACTIVE']);
  const moveService = await call('PUT', `/services/${plain.body.id}`, {
    as: users.TO,
    body: svcBody('Dịch vụ không nhóm', category.body.id),
  });
  assert.equal(moveService.body.code, 'CATEGORY_INACTIVE');
  const addHiddenType = await call('PUT', `/services/${plain.body.id}/resource-requirements`, {
    as: users.TO,
    body: { items: [{ resourceTypeId: type.body.id, quantity: 1 }] },
  });
  assert.deepEqual(
    [addHiddenType.status, addHiddenType.body.code],
    [409, 'RESOURCE_TYPE_INACTIVE'],
  );

  // Giữ nguyên liên kết cũ thì vẫn sửa được.
  const renameTub = await call('PUT', `/resources/${tub.body.id}`, {
    as: users.TO,
    body: { branchId: A1, typeId: type.body.id, name: 'Bồn 1 (cũ)' },
  });
  assert.equal(renameTub.status, 200);
  const renameInBranch = await call('PUT', `/resources/${inBranch.body.id}`, {
    as: users.TO,
    body: { branchId: branch.body.id, typeId: id('61', 1), name: 'Phòng chi nhánh ẩn 2' },
  });
  assert.equal(renameInBranch.status, 200);
  const keepCategory = await call('PUT', `/services/${inCategory.body.id}`, {
    as: users.TO,
    body: svcBody('Dịch vụ trong nhóm sắp ẩn', category.body.id),
  });
  assert.equal(keepCategory.status, 200);
  const keepRequirement = await call(
    'PUT',
    `/services/${inCategory.body.id}/resource-requirements`,
    {
      as: users.TO,
      body: {
        items: [
          { resourceTypeId: type.body.id, quantity: 2 },
          { resourceTypeId: id('61', 1), quantity: 1 },
        ],
      },
    },
  );
  assert.equal(keepRequirement.status, 200);
  // Loại khác tenant vẫn là 404 (không lộ tồn tại), trước cả kiểm tra ẩn.
  const foreign = await call('POST', '/resources', {
    as: users.TO,
    body: { branchId: A1, typeId: id('61', 3), name: 'X ngoại' },
  });
  assert.equal(foreign.status, 404);

  // Không để dịch vụ/tài nguyên thử nghiệm lọt vào snapshot của các suite sau.
  for (const s of [inCategory.body.id, plain.body.id])
    await call('PATCH', `/services/${s}/active`, { as: users.TO, body: { isActive: false } });
  await call('PATCH', `/resources/${tub.body.id}/active`, {
    as: users.TO,
    body: { isActive: false },
  });
});
