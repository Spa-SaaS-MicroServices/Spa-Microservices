// Contract conformance + IT10 isolation for catalog (T-M2-D5) on the disposable PostgreSQL from run-integration.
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
  const bin = join(__dirname, '..', 'node_modules', '.bin', 'typeorm');
  const run = spawnSync(
    bin,
    ['migration:run', '-d', 'dist/infrastructure/database/data-source.js', '--transaction', 'each'],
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

const { readFileSync } = require('node:fs');
const { parse } = require('yaml');
const { vietnamToday, addDays } = require('../dist/domain/catalog');

const INTERNAL = 'x'.repeat(40);
const spec = parse(
  readFileSync(
    join(__dirname, '..', '..', '..', 'docs', 'contracts', 'catalog-service.openapi.yaml'),
    'utf8',
  ),
);
const schemas = spec.components.schemas;
/** Minimal OpenAPI 3.0 validator (nullable, $ref, additionalProperties=false, formats used here). */
function validate(value, schema, path = '$') {
  if (value === null && schema.nullable) return;
  if (schema.$ref) return validate(value, schemas[schema.$ref.split('/').at(-1)], path);
  if (schema.enum && !schema.enum.includes(value)) throw new Error(`${path}: enum ${value}`);
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error(`${path}: object`);
    for (const key of schema.required ?? [])
      if (!(key in value)) throw new Error(`${path}.${key}: required`);
    for (const [key, field] of Object.entries(value)) {
      if (!schema.properties?.[key]) {
        if (schema.additionalProperties === false) throw new Error(`${path}.${key}: unknown`);
      } else validate(field, schema.properties[key], `${path}.${key}`);
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(value)) throw new Error(`${path}: array`);
    value.forEach((v, i) => validate(v, schema.items, `${path}[${i}]`));
  } else if (schema.type === 'string') {
    if (typeof value !== 'string') throw new Error(`${path}: string`);
    if (value.length < (schema.minLength ?? 0) || value.length > (schema.maxLength ?? Infinity))
      throw new Error(`${path}: length`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value))
      throw new Error(`${path}: pattern`);
    if (
      schema.format === 'uuid' &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
    )
      throw new Error(`${path}: uuid`);
    if (schema.format === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value))
      throw new Error(`${path}: date`);
    if (
      schema.format === 'date-time' &&
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value)
    )
      throw new Error(`${path}: date-time UTC`);
  } else if (['number', 'integer'].includes(schema.type)) {
    if (typeof value !== 'number' || (schema.type === 'integer' && !Number.isInteger(value)))
      throw new Error(`${path}: number`);
    if (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity))
      throw new Error(`${path}: range`);
  } else if (schema.type === 'boolean' && typeof value !== 'boolean')
    throw new Error(`${path}: boolean`);
}
/** Validates a live response against the OpenAPI response schema of method+path template. */
function conforms(method, template, response) {
  const operation = spec.paths[template][method.toLowerCase()];
  const declared = operation.responses[String(response.status)];
  assert.ok(declared, `${method} ${template}: status ${response.status} not declared`);
  validate(
    response.body,
    declared.content['application/json'].schema,
    `${method} ${template} ${response.status}`,
  );
}
async function internal(path, { as, token: internalToken = INTERNAL } = {}) {
  const response = await fetch(`${base}${path}`, {
    headers: {
      ...(internalToken ? { 'x-internal-token': internalToken } : {}),
      ...(as ? { authorization: `Bearer ${token(as)}` } : {}),
    },
  });
  return { status: response.status, body: await response.json() };
}

test('every implemented endpoint answers with the OpenAPI response schema (success and error)', async () => {
  const D = addDays(vietnamToday(), 1);
  const B1 = id('20', 3);
  const cases = [
    ['GET', '/health', '/health', {}],
    ['GET', '/branches', '/branches', { as: users.TO }],
    ['GET', '/service-categories', '/service-categories', { as: users.BM }],
    ['GET', '/resource-types', '/resource-types', { as: users.TO }],
    ['GET', '/services', '/services', { as: users.RC }],
    ['GET', '/resources', '/resources', { as: users.RC }],
    [
      'GET',
      '/services/{serviceId}/resource-requirements',
      `/services/${id('40', 2)}/resource-requirements`,
      { as: users.BM },
    ],
    [
      'GET',
      '/branches/{branchId}/planning-days',
      `/branches/${A1}/planning-days?from=${D}&to=${addDays(D, 1)}`,
      { as: users.TO },
    ],
    ['GET', '/public/tenants/{tenantId}/branches', `/public/tenants/${A}/branches`, {}],
    [
      'GET',
      '/public/tenants/{tenantId}/services',
      `/public/tenants/${A}/services?branchId=${A1}`,
      {},
    ],
    [
      'GET',
      '/public/tenants/{tenantId}/services/{serviceId}',
      `/public/tenants/${A}/services/${id('40', 1)}?branchId=${A1}`,
      {},
    ],
    [
      'POST',
      '/service-categories',
      '/service-categories',
      { as: users.TO, body: { name: `Nhóm ${randomUUID().slice(0, 8)}` } },
    ],
    [
      'POST',
      '/resource-types',
      '/resource-types',
      { as: users.TO, body: { name: `Loại ${randomUUID().slice(0, 8)}` } },
    ],
    [
      'POST',
      '/services',
      '/services',
      { as: users.TO, body: { name: 'Hợp đồng', durationMinutes: 15, basePrice: 0 } },
    ],
    [
      'POST',
      '/branches',
      '/branches',
      { as: users.TO, body: { name: 'Hợp đồng', address: 'X', openingHours: [], holidays: [] } },
    ],
    [
      'POST',
      '/resources',
      '/resources',
      { as: users.BM, body: { branchId: A1, typeId: id('61', 1), name: 'Phòng hợp đồng' } },
    ],
    [
      'PATCH',
      '/resources/{resourceId}/status',
      `/resources/${id('60', 2)}/status`,
      { as: users.BM, body: { status: 'AVAILABLE' } },
    ],
    [
      'POST',
      '/branches/{branchId}/planning-days',
      `/branches/${B1}/planning-days`,
      { as: users.TOB, body: { date: addDays(D, 11) } },
    ],
    // error shapes
    ['GET', '/branches', '/branches', {}],
    ['GET', '/branches', '/branches', { as: users.ST }],
    ['GET', '/branches', '/branches?pageSize=0', { as: users.TO }],
    [
      'PUT',
      '/services/{serviceId}',
      `/services/${id('40', 3)}`,
      { as: users.TO, body: { name: 'X', durationMinutes: 10, basePrice: 1 } },
    ],
    [
      'POST',
      '/branches/{branchId}/planning-days',
      `/branches/${A1}/planning-days`,
      { as: users.TO, body: { date: D } },
    ],
    [
      'POST',
      '/service-categories',
      '/service-categories',
      { as: users.TO, body: { name: 'massage' } },
    ],
  ];
  for (const [method, template, path, options] of cases)
    conforms(method, template, await call(method, path, options));
  conforms(
    'GET',
    '/internal/branches/{branchId}/planning-days/{date}',
    await internal(`/internal/branches/${A1}/planning-days/${D}?tenantId=${A}`),
  );
  conforms(
    'GET',
    '/internal/branches/{branchId}/planning-days/{date}',
    await internal(`/internal/branches/${A1}/planning-days/${addDays(D, 40)}?tenantId=${A}`),
  );
  conforms(
    'GET',
    '/internal/branches/{branchId}',
    await internal(`/internal/branches/${A2}?tenantId=${A}`, { as: users.BM }),
  );
});

async function tenantBChecksum() {
  const rows = await inspect.query(
    `
    SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) AS sum FROM (
      SELECT 'b' || row(b.*)::text AS t FROM branch b WHERE tenant_id = $1
      UNION ALL SELECT 's' || row(s.*)::text FROM service s WHERE tenant_id = $1
      UNION ALL SELECT 'p' || row(p.*)::text FROM service_price p WHERE tenant_id = $1
      UNION ALL SELECT 'r' || row(r.*)::text FROM resource r WHERE tenant_id = $1
      UNION ALL SELECT 'q' || row(q.*)::text FROM service_resource_requirement q WHERE tenant_id = $1
      UNION ALL SELECT 'c' || row(c.*)::text FROM service_category c WHERE tenant_id = $1
      UNION ALL SELECT 't' || row(y.*)::text FROM resource_type y WHERE tenant_id = $1
      UNION ALL SELECT 'd' || row(d.*)::text FROM catalog_planning_day d WHERE tenant_id = $1
    ) x`,
    [B],
  );
  return rows[0].sum;
}

test('IT10 catalog: every tenant-A role guessing tenant-B ids gets 403/404 and tenant B data is unchanged', async () => {
  const B1 = id('20', 3);
  const serviceB = id('40', 3);
  const resourceB = id('60', 4);
  const typeB = id('61', 3);
  const categoryB = id('41', 3);
  const D = addDays(vietnamToday(), 1);
  const before = await tenantBChecksum();
  const branchBody = { name: 'Chiếm', address: 'X', openingHours: [], holidays: [] };
  const probes = [
    ['PUT', `/branches/${B1}`, branchBody],
    ['PATCH', `/branches/${B1}/active`, { isActive: false }],
    ['GET', `/branches?branchId=${B1}`],
    ['PUT', `/services/${serviceB}`, { name: 'X', durationMinutes: 10, basePrice: 1 }],
    ['PATCH', `/services/${serviceB}/active`, { isActive: false }],
    ['GET', `/services/${serviceB}/resource-requirements`],
    ['PUT', `/services/${serviceB}/resource-requirements`, { items: [] }],
    ['PUT', `/resources/${resourceB}`, { branchId: B1, typeId: typeB, name: 'X' }],
    ['PATCH', `/resources/${resourceB}/status`, { status: 'MAINTENANCE' }],
    ['PATCH', `/resources/${resourceB}/active`, { isActive: false }],
    ['PUT', `/resource-types/${typeB}`, { name: 'X' }],
    ['PATCH', `/service-categories/${categoryB}/active`, { isActive: false }],
    ['POST', '/resources', { branchId: B1, typeId: typeB, name: 'X' }],
    ['POST', '/services', { name: 'X', durationMinutes: 10, basePrice: 1, categoryId: categoryB }],
    ['POST', `/branches/${B1}/planning-days`, { date: addDays(D, 12) }],
    ['GET', `/branches/${B1}/planning-days?from=${D}&to=${D}`],
    ['GET', `/resources?branchId=${B1}`],
  ];
  for (const role of ['CU', 'ST', 'RC', 'BM', 'TO']) {
    for (const [method, path, body] of probes) {
      const response = await call(method, path, { as: users[role], body });
      assert.ok(
        [403, 404].includes(response.status),
        `${role} ${method} ${path} → ${response.status}`,
      );
      assert.ok(
        !JSON.stringify(response.body).includes('Lotus'),
        'no tenant B data leaks in errors',
      );
    }
    const internalBranch = await internal(`/internal/branches/${B1}?tenantId=${A}`, {
      as: users[role],
    });
    assert.ok(
      [403, 404].includes(internalBranch.status),
      `${role} internal branch → ${internalBranch.status}`,
    );
    const snapshot = await internal(`/internal/branches/${B1}/planning-days/${D}?tenantId=${A}`, {
      as: users[role],
    });
    assert.equal(snapshot.status, 404, `${role} internal snapshot`);
  }
  // Tenant-B lists never include tenant A rows and vice versa.
  for (const path of [
    '/branches',
    '/services',
    '/resources',
    '/resource-types',
    '/service-categories',
  ]) {
    const a = await call('GET', `${path}?pageSize=100`, { as: users.TO });
    const b = await call('GET', `${path}?pageSize=100`, { as: users.TOB });
    const aIds = new Set(a.body.items.map((x) => x.id));
    assert.ok(
      b.body.items.every((x) => !aIds.has(x.id)),
      path,
    );
  }
  const publicCross = await call('GET', `/public/tenants/${A}/services/${serviceB}?branchId=${A1}`);
  assert.equal(publicCross.status, 404);
  assert.equal(await tenantBChecksum(), before);
});

test('multiple requirements reach the published snapshot with quantities booking needs', async () => {
  const skin = id('40', 2);
  const items = [
    { resourceTypeId: id('61', 1), quantity: 2 },
    { resourceTypeId: id('61', 2), quantity: 1 },
  ];
  assert.equal(
    (
      await call('PUT', `/services/${skin}/resource-requirements`, {
        as: users.TO,
        body: { items },
      })
    ).status,
    200,
  );
  const date = addDays(vietnamToday(), 13);
  assert.equal(
    (await call('POST', `/branches/${A1}/planning-days`, { as: users.TO, body: { date } })).status,
    201,
  );
  const snapshot = await internal(`/internal/branches/${A1}/planning-days/${date}?tenantId=${A}`);
  conforms('GET', '/internal/branches/{branchId}/planning-days/{date}', snapshot);
  const service = snapshot.body.services.find((s) => s.id === skin);
  assert.deepEqual(service.requirements, items);
  // Every required type is resolvable to concrete resources of the same branch in the snapshot.
  for (const requirement of service.requirements)
    assert.ok(
      snapshot.body.resources.some(
        (r) => r.typeId === requirement.resourceTypeId && r.branchId === A1,
      ),
    );
  // Restore fixture shape: one room + one device.
  await call('PUT', `/services/${skin}/resource-requirements`, {
    as: users.TO,
    body: { items: items.map((i) => ({ ...i, quantity: 1 })) },
  });
});
