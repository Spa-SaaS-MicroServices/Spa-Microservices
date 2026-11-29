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

const { readFileSync } = require('node:fs');
const { parse } = require('yaml');
const { vietnamToday, addDays } = require('../dist/domain/catalog');

const INTERNAL = 'x'.repeat(40);
const D = addDays(vietnamToday(), 1);
const B1 = id('20', 3);
const spec = parse(
  readFileSync(
    join(__dirname, '..', '..', '..', 'docs', 'contracts', 'catalog-service.openapi.yaml'),
    'utf8',
  ),
);
const schemas = spec.components.schemas;
const HANDLED = new Set([
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'nullable',
  'enum',
  '$ref',
  'format',
  'pattern',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'multipleOf',
  'maxItems',
  'minItems',
  'example',
  'description',
  'default',
]);
/** Minimal OpenAPI 3.0 validator; any keyword it does not understand fails loudly. */
function validate(value, schema, path = '$') {
  for (const key of Object.keys(schema))
    if (!HANDLED.has(key)) throw new Error(`${path}: validator does not support "${key}"`);
  if (value === null && schema.nullable) return;
  if (schema.$ref) return validate(value, schemas[schema.$ref.split('/').at(-1)], path);
  if (!schema.type) throw new Error(`${path}: schema without type`);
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
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity))
      throw new Error(`${path}: array length`);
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
    if (schema.format === 'uri' && !/^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(value))
      throw new Error(`${path}: uri`);
  } else if (['number', 'integer'].includes(schema.type)) {
    if (typeof value !== 'number' || (schema.type === 'integer' && !Number.isInteger(value)))
      throw new Error(`${path}: number`);
    if (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity))
      throw new Error(`${path}: range`);
    if (
      schema.multipleOf &&
      Math.abs(Math.round(value / schema.multipleOf) * schema.multipleOf - value) > 1e-9
    )
      throw new Error(`${path}: multipleOf ${schema.multipleOf}`);
  } else if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') throw new Error(`${path}: boolean`);
  } else throw new Error(`${path}: unsupported type ${schema.type}`);
}
/** Asserts the expected status, then the body against that status's OpenAPI schema. */
function conforms(method, template, response, expected) {
  const label = `${method} ${template}`;
  assert.equal(response.status, expected, `${label}: ${JSON.stringify(response.body)}`);
  const declared = spec.paths[template][method.toLowerCase()].responses[String(expected)];
  assert.ok(declared, `${label}: status ${expected} not declared`);
  validate(response.body, declared.content['application/json'].schema, `${label} ${expected}`);
  if (expected >= 400) assert.match(response.body.code, /^[A-Z_]+$/);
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

test('validator self-check: catches the keywords the contract relies on', () => {
  assert.throws(
    () => validate(0.12345, schemas.ServiceInput.properties.commissionRate),
    /multipleOf/,
  );
  assert.throws(() => validate('not a url', schemas.ServiceInput.properties.imageUrl), /uri/);
  assert.throws(() => validate({ name: 'x', extra: 1 }, schemas.NamedInput), /unknown/);
  assert.throws(() => validate({}, { oneOf: [] }), /does not support/);
  validate(null, schemas.ServiceInput.properties.commissionRate);
});

test('every implemented endpoint answers with the expected status and OpenAPI schema', async () => {
  const fresh = (prefix) => `${prefix} ${randomUUID().slice(0, 8)}`;
  const created = {};
  const steps = [
    ['GET', '/health', '/health', {}, 200],
    ['GET', '/branches', `/branches?branchId=${A1}`, { as: users.BM }, 200],
    ['GET', '/service-categories', '/service-categories', { as: users.BM }, 200],
    ['GET', '/resource-types', '/resource-types', { as: users.TO }, 200],
    ['GET', '/services', '/services', { as: users.RC }, 200],
    ['GET', '/resources', '/resources', { as: users.RC }, 200],
    [
      'GET',
      '/services/{serviceId}/resource-requirements',
      `/services/${id('40', 2)}/resource-requirements`,
      { as: users.BM },
      200,
    ],
    [
      'GET',
      '/branches/{branchId}/planning-days',
      `/branches/${A1}/planning-days?from=${D}&to=${addDays(D, 1)}`,
      { as: users.TO },
      200,
    ],
    ['GET', '/public/tenants/{tenantId}/branches', `/public/tenants/${A}/branches`, {}, 200],
    [
      'GET',
      '/public/tenants/{tenantId}/services',
      `/public/tenants/${A}/services?branchId=${A1}`,
      {},
      200,
    ],
    [
      'GET',
      '/public/tenants/{tenantId}/services/{serviceId}',
      `/public/tenants/${A}/services/${id('40', 1)}?branchId=${A1}`,
      {},
      200,
    ],
    [
      'POST',
      '/service-categories',
      '/service-categories',
      { as: users.TO, body: { name: fresh('Nhóm') } },
      201,
      'category',
    ],
    [
      'POST',
      '/resource-types',
      '/resource-types',
      { as: users.TO, body: { name: fresh('Loại') } },
      201,
      'type',
    ],
    [
      'POST',
      '/services',
      '/services',
      {
        as: users.TO,
        body: {
          name: 'Hợp đồng',
          durationMinutes: 15,
          basePrice: 0,
          commissionRate: 0.1234,
          imageUrl: 'https://cdn.example.com/a.jpg',
        },
      },
      201,
      'service',
    ],
    [
      'POST',
      '/branches',
      '/branches',
      {
        as: users.TO,
        body: {
          name: 'Hợp đồng',
          address: 'X',
          lat: 10.5,
          lng: 106.25,
          openingHours: [{ dayOfWeek: 1, open: '09:00', close: '18:00' }],
          holidays: [],
        },
      },
      201,
      'branch',
    ],
    [
      'POST',
      '/resources',
      '/resources',
      { as: users.BM, body: { branchId: A1, typeId: id('61', 1), name: 'Phòng hợp đồng' } },
      201,
      'resource',
    ],
  ];
  for (const [method, template, path, options, expected, save] of steps) {
    const response = await call(method, path, options);
    conforms(method, template, response, expected);
    if (save) created[save] = response.body.id;
  }
  const writes = [
    [
      'PUT',
      '/branches/{branchId}',
      `/branches/${created.branch}`,
      { name: 'HĐ 2', address: 'Y', openingHours: [], holidays: ['2030-01-01'] },
    ],
    [
      'PATCH',
      '/branches/{branchId}/active',
      `/branches/${created.branch}/active`,
      { isActive: false },
    ],
    [
      'PUT',
      '/service-categories/{categoryId}',
      `/service-categories/${created.category}`,
      { name: fresh('Nhóm') },
    ],
    [
      'PATCH',
      '/service-categories/{categoryId}/active',
      `/service-categories/${created.category}/active`,
      { isActive: false },
    ],
    ['PUT', '/resource-types/{typeId}', `/resource-types/${created.type}`, { name: fresh('Loại') }],
    [
      'PATCH',
      '/resource-types/{typeId}/active',
      `/resource-types/${created.type}/active`,
      { isActive: false },
    ],
    [
      'PUT',
      '/services/{serviceId}',
      `/services/${created.service}`,
      {
        name: 'HĐ',
        durationMinutes: 30,
        basePrice: 1000,
        categoryId: null,
        description: null,
        commissionRate: null,
        imageUrl: null,
      },
    ],
    [
      'PATCH',
      '/services/{serviceId}/active',
      `/services/${created.service}/active`,
      { isActive: false },
    ],
    [
      'PUT',
      '/services/{serviceId}/resource-requirements',
      `/services/${created.service}/resource-requirements`,
      { items: [{ resourceTypeId: id('61', 1), quantity: 3 }] },
    ],
    [
      'PUT',
      '/resources/{resourceId}',
      `/resources/${created.resource}`,
      { branchId: A1, typeId: id('61', 2), name: 'Máy HĐ' },
    ],
    [
      'PATCH',
      '/resources/{resourceId}/status',
      `/resources/${created.resource}/status`,
      { status: 'MAINTENANCE' },
    ],
    [
      'PATCH',
      '/resources/{resourceId}/active',
      `/resources/${created.resource}/active`,
      { isActive: false },
    ],
  ];
  for (const [method, template, path, body] of writes)
    conforms(method, template, await call(method, path, { as: users.TO, body }), 200);
  const publishDate = addDays(D, 11);
  conforms(
    'POST',
    '/branches/{branchId}/planning-days',
    await call('POST', `/branches/${B1}/planning-days`, {
      as: users.TOB,
      body: { date: publishDate },
    }),
    201,
  );
  // Error shapes with exact statuses (state created inside this test, not by other suites).
  conforms('GET', '/branches', await call('GET', '/branches'), 401);
  conforms('GET', '/branches', await call('GET', '/branches', { as: users.ST }), 403);
  conforms('GET', '/branches', await call('GET', '/branches?pageSize=0', { as: users.TO }), 400);
  conforms(
    'PUT',
    '/services/{serviceId}',
    await call('PUT', `/services/${id('40', 3)}`, {
      as: users.TO,
      body: { name: 'X', durationMinutes: 10, basePrice: 1 },
    }),
    404,
  );
  conforms(
    'POST',
    '/branches/{branchId}/planning-days',
    await call('POST', `/branches/${B1}/planning-days`, {
      as: users.TOB,
      body: { date: publishDate },
    }),
    409,
  );
  conforms(
    'POST',
    '/service-categories',
    await call('POST', '/service-categories', { as: users.TO, body: { name: 'massage' } }),
    409,
  );
  identityDown = true;
  try {
    conforms('GET', '/services', await call('GET', '/services', { as: users.TO }), 503);
  } finally {
    identityDown = false;
  }
  const snapshotPath = `/internal/branches/{branchId}/planning-days/{date}`;
  conforms(
    'GET',
    snapshotPath,
    await internal(`/internal/branches/${B1}/planning-days/${publishDate}?tenantId=${B}`),
    200,
  );
  conforms(
    'GET',
    snapshotPath,
    await internal(`/internal/branches/${B1}/planning-days/${addDays(D, 40)}?tenantId=${B}`),
    409,
  );
  conforms(
    'GET',
    snapshotPath,
    await internal(`/internal/branches/${B1}/planning-days/${publishDate}?tenantId=${B}`, {
      token: null,
    }),
    401,
  );
  conforms(
    'GET',
    '/internal/branches/{branchId}',
    await internal(`/internal/branches/${A2}?tenantId=${A}`, { as: users.BM }),
    200,
  );
  conforms(
    'GET',
    '/internal/branches/{branchId}',
    await internal(`/internal/branches/${A2}?tenantId=${A}`, { as: users.RC }),
    403,
  );
});

async function tenantBChecksum() {
  const [row] = await inspect.query(
    `SELECT md5(string_agg(t, '|' ORDER BY t)) AS sum, count(*)::int AS n FROM (
      SELECT 'b' || row(b.*)::text AS t FROM branch b WHERE tenant_id = $1
      UNION ALL SELECT 's' || row(s.*)::text FROM service s WHERE tenant_id = $1
      UNION ALL SELECT 'p' || row(p.*)::text FROM service_price p WHERE tenant_id = $1
      UNION ALL SELECT 'r' || row(r.*)::text FROM resource r WHERE tenant_id = $1
      UNION ALL SELECT 'q' || row(q.*)::text FROM service_resource_requirement q WHERE tenant_id = $1
      UNION ALL SELECT 'c' || row(c.*)::text FROM service_category c WHERE tenant_id = $1
      UNION ALL SELECT 't' || row(y.*)::text FROM resource_type y WHERE tenant_id = $1
      UNION ALL SELECT 'd' || row(d.*)::text FROM catalog_planning_day d WHERE tenant_id = $1
      UNION ALL SELECT 'a' || row(a.*)::text FROM audit_log a WHERE tenant_id = $1
      UNION ALL SELECT 'i' || row(i.*)::text FROM idempotency_record i WHERE actor_id = $2
    ) x`,
    [B, users.TOB.id],
  );
  return row;
}

test('IT10 catalog: every tenant-A role guessing tenant-B ids gets 403/404 and tenant B data is unchanged', async () => {
  const serviceB = id('40', 3);
  const resourceB = id('60', 4);
  const typeB = id('61', 3);
  const categoryB = id('41', 3);
  const bDate = addDays(D, 14);
  assert.equal(
    (await call('POST', `/branches/${B1}/planning-days`, { as: users.TOB, body: { date: bDate } }))
      .status,
    201,
  );
  const before = await tenantBChecksum();
  assert.ok(before.n > 10);
  const probes = [
    ['PUT', `/branches/${B1}`, { name: 'Chiếm', address: 'X', openingHours: [], holidays: [] }],
    ['PATCH', `/branches/${B1}/active`, { isActive: false }],
    ['GET', `/branches?branchId=${B1}`],
    ['PUT', `/services/${serviceB}`, { name: 'X', durationMinutes: 10, basePrice: 1 }],
    ['PATCH', `/services/${serviceB}/active`, { isActive: false }],
    ['GET', `/services?branchId=${B1}`],
    ['GET', `/services/${serviceB}/resource-requirements`],
    ['PUT', `/services/${serviceB}/resource-requirements`, { items: [] }],
    ['PUT', `/resources/${resourceB}`, { branchId: B1, typeId: typeB, name: 'X' }],
    ['PATCH', `/resources/${resourceB}/status`, { status: 'MAINTENANCE' }],
    ['PATCH', `/resources/${resourceB}/active`, { isActive: false }],
    ['GET', `/resources?branchId=${B1}`],
    ['PUT', `/resource-types/${typeB}`, { name: 'X' }],
    ['PATCH', `/resource-types/${typeB}/active`, { isActive: false }],
    ['GET', `/resource-types?branchId=${B1}`],
    ['PUT', `/service-categories/${categoryB}`, { name: 'X' }],
    ['PATCH', `/service-categories/${categoryB}/active`, { isActive: false }],
    ['GET', `/service-categories?branchId=${B1}`],
    ['POST', '/resources', { branchId: B1, typeId: typeB, name: 'X' }],
    ['POST', '/services', { name: 'X', durationMinutes: 10, basePrice: 1, categoryId: categoryB }],
    ['POST', `/branches/${B1}/planning-days`, { date: addDays(D, 12) }],
    ['GET', `/branches/${B1}/planning-days?from=${D}&to=${bDate}`],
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
  }
  // The snapshot exists (200 for its own tenant), so 404 below proves tenant scoping, not absence.
  assert.equal(
    (await internal(`/internal/branches/${B1}/planning-days/${bDate}?tenantId=${B}`)).status,
    200,
  );
  assert.equal(
    (await internal(`/internal/branches/${B1}/planning-days/${bDate}?tenantId=${A}`)).status,
    404,
  );
  for (const role of ['BM', 'TO', 'RC'])
    assert.equal(
      (
        await internal(`/internal/branches/${B1}/planning-days/${bDate}?tenantId=${B}`, {
          as: users[role],
        })
      ).status,
      404,
      `${role} forwarded JWT of tenant A`,
    );
  for (const path of [
    '/branches',
    '/services',
    '/resources',
    '/resource-types',
    '/service-categories',
  ]) {
    const a = await call('GET', `${path}?pageSize=100`, { as: users.TO });
    const b = await call('GET', `${path}?pageSize=100`, { as: users.TOB });
    assert.ok(a.body.items.length > 0 && b.body.items.length > 0, path);
    for (const [list, tenant] of [
      [a, A],
      [b, B],
    ])
      assert.ok(
        list.body.items.every((x) => !('tenantId' in x) || x.tenantId === tenant),
        path,
      );
    const aIds = new Set(a.body.items.map((x) => x.id));
    assert.ok(
      b.body.items.every((x) => !aIds.has(x.id)),
      path,
    );
  }
  assert.equal(
    (await call('GET', `/public/tenants/${A}/services/${serviceB}?branchId=${A1}`)).status,
    404,
  );
  assert.deepEqual(await tenantBChecksum(), before);
});

test('multiple requirements reach the published snapshot with enough resources in the branch', async () => {
  const skin = id('40', 2);
  const items = [
    { resourceTypeId: id('61', 1), quantity: 2 },
    { resourceTypeId: id('61', 2), quantity: 1 },
  ];
  try {
    assert.equal(
      (
        await call('PUT', `/services/${skin}/resource-requirements`, {
          as: users.TO,
          body: { items },
        })
      ).status,
      200,
    );
    const extraRoom = await call('POST', '/resources', {
      as: users.TO,
      body: { branchId: A1, typeId: id('61', 1), name: 'Phòng 103' },
    });
    assert.equal(extraRoom.status, 201);
    const date = addDays(D, 13);
    assert.equal(
      (await call('POST', `/branches/${A1}/planning-days`, { as: users.TO, body: { date } }))
        .status,
      201,
    );
    const snapshot = await internal(`/internal/branches/${A1}/planning-days/${date}?tenantId=${A}`);
    conforms('GET', '/internal/branches/{branchId}/planning-days/{date}', snapshot, 200);
    const service = snapshot.body.services.find((s) => s.id === skin);
    assert.deepEqual(service.requirements, items);
    for (const requirement of service.requirements) {
      const usable = snapshot.body.resources.filter(
        (r) =>
          r.typeId === requirement.resourceTypeId && r.branchId === A1 && r.status === 'AVAILABLE',
      );
      assert.ok(
        usable.length >= requirement.quantity,
        `${requirement.resourceTypeId} needs ${requirement.quantity}`,
      );
    }
  } finally {
    await call('PUT', `/services/${skin}/resource-requirements`, {
      as: users.TO,
      body: { items: items.map((i) => ({ ...i, quantity: 1 })) },
    });
  }
});
