require('reflect-metadata');
const assert = require('node:assert/strict');
const { createHmac, randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const test = require('node:test');
const { DataSource } = require('typeorm');
const { createWorkforceApp } = require('../dist/presentation/app');
const { databaseOptions } = require('../dist/infrastructure/database/config');
const { runCommissionScenarios } = require('./commission-scenarios.cjs');

const identifier = (prefix, index) =>
  `${prefix}000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const tenantId = identifier('11', 1);
const foreignTenant = identifier('11', 2);
const home = identifier('21', 1);
const destination = identifier('21', 2);
const inactiveBranch = identifier('21', 3);
const foreignBranch = identifier('21', 4);
const serviceId = identifier('41', 1);
const secondServiceId = identifier('41', 2);
const unknownService = identifier('41', 9);
const day = '2026-11-24';
const nextDay = '2026-11-25';

const actor = (index, role, branchId = null, tenant = tenantId) => ({
  id: identifier('61', index),
  role,
  branchId,
  tenantId: tenant,
  customerId: null,
  tokenVersion: 1,
});
const owner = actor(1, 'TENANT_OWNER');
const manager = actor(2, 'BRANCH_MANAGER', home);
const receivingManager = actor(3, 'BRANCH_MANAGER', destination);
const receptionist = actor(4, 'RECEPTIONIST', home);
const staff = actor(5, 'STAFF', home);
const otherStaff = actor(6, 'STAFF', destination);
const inactive = actor(7, 'STAFF', home);
const differentTenant = actor(8, 'STAFF', foreignBranch, foreignTenant);
const customer = { ...actor(9, 'CUSTOMER', null, null), customerId: identifier('31', 1) };
const foreignOwner = actor(10, 'TENANT_OWNER', null, foreignTenant);
const actors = [
  owner,
  manager,
  receivingManager,
  receptionist,
  staff,
  otherStaff,
  inactive,
  differentTenant,
  customer,
  foreignOwner,
];
const staffBody = (user = staff, branchId = home) => ({
  userId: user.id,
  branchId,
  fullName: 'Nguyễn An',
  phone: '0900000001',
  serviceIds: [serviceId],
  commissionRate: 0.1,
});
const shiftBody = (staffId, branchId, start, end, date = day) => ({
  staffId,
  branchId,
  date,
  startAt: `${date}T${start}:00Z`,
  endAt: `${date}T${end}:00Z`,
});

function signed(user, claims = {}) {
  const at = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      ...user,
      sub: user.id,
      iss: 'spa-identity',
      aud: 'spa-api',
      iat: at,
      exp: at + 900,
      ...claims,
    }),
  ).toString('base64url');
  const signature = createHmac('sha256', process.env.JWT_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `Bearer ${header}.${payload}.${signature}`;
}

function upstream() {
  const users = new Map(actors.map((user) => [user.id, { ...user }]));
  const tenants = new Map([
    [tenantId, 'ACTIVE'],
    [foreignTenant, 'ACTIVE'],
  ]);
  const branches = new Map([
    [home, { id: home, tenantId, isActive: true }],
    [destination, { id: destination, tenantId, isActive: true }],
    [inactiveBranch, { id: inactiveBranch, tenantId, isActive: false }],
    [foreignBranch, { id: foreignBranch, tenantId: foreignTenant, isActive: true }],
  ]);
  const requests = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const [app, ...parts] = url.pathname.split('/').slice(1);
    const path = `/${parts.join('/')}`;
    const isPublic = path.startsWith('/public/');
    requests.push({ app, path, query: url.searchParams, headers: request.headers });
    const send = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    const missing = () => send(404, { code: 'NOT_FOUND' });
    if (isPublic && (request.headers.authorization || request.headers['x-internal-token'])) {
      return send(400, { code: 'UNEXPECTED_CREDENTIALS' });
    }
    if (
      !isPublic &&
      (request.headers['x-internal-token'] !== process.env.INTERNAL_TOKEN ||
        !request.headers.authorization?.startsWith('Bearer '))
    ) {
      return send(401, { code: 'UNAUTHENTICATED' });
    }
    if (app === 'identity' && path.startsWith('/internal/access-context/')) {
      const user = users.get(parts.at(-1));
      if (!user) return missing();
      return send(200, {
        user,
        isActive: user.id !== inactive.id,
        tenant: user.tenantId ? { id: user.tenantId, status: tenants.get(user.tenantId) } : null,
      });
    }
    if (app === 'catalog' && path.startsWith('/internal/branches/')) {
      const branch = branches.get(parts.at(-1));
      return branch?.tenantId === url.searchParams.get('tenantId') ? send(200, branch) : missing();
    }
    if (app === 'catalog' && parts[0] === 'public' && parts[3] === 'services') {
      const branch = branches.get(url.searchParams.get('branchId'));
      const id = parts[4];
      if (branch?.tenantId !== parts[2] || ![serviceId, secondServiceId].includes(id))
        return missing();
      return send(200, { id, tenantId: parts[2], isActive: true });
    }
    if (app === 'catalog' && parts[0] === 'public' && parts[3] === 'branches') {
      if (!tenants.has(parts[2])) return missing();
      const items = [...branches.values()].filter(
        (branch) => branch.tenantId === parts[2] && branch.isActive,
      );
      return send(200, { items, total: items.length, page: 1, pageSize: 100 });
    }
    return missing();
  });
  return { users, tenants, requests, server };
}

test('Workforce API over PostgreSQL with contract HTTP doubles for Identity and Catalog', async (t) => {
  assert.equal(process.env.DB_NAME, 'workforce_foundation_test');
  const fake = upstream();
  await new Promise((resolve) => fake.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => fake.server.close(resolve)));
  const base = `http://127.0.0.1:${fake.server.address().port}`;
  const app = await createWorkforceApp({
    env: { ...process.env, IDENTITY_URL: `${base}/identity`, CATALOG_URL: `${base}/catalog` },
  });
  t.after(() => app.close());
  const admin = await new DataSource(databaseOptions('migration')).initialize();
  t.after(() => admin.destroy());
  await app.listen(0, '127.0.0.1');
  const api = await app.getUrl();

  async function request(method, path, user, input, options = {}) {
    const headers = { ...options.headers };
    if (user) headers.authorization = signed(user, options.claims);
    if (input !== undefined) {
      headers['content-type'] = 'application/json';
      if (options.key !== false) headers['idempotency-key'] = options.key ?? randomUUID();
    }
    const response = await fetch(api + path, {
      method,
      headers,
      body: input === undefined ? undefined : JSON.stringify(input),
    });
    const body = await response.json();
    if (response.status >= 400) assert.equal(body.requestId, response.headers.get('x-request-id'));
    return { status: response.status, body };
  }

  const shifts = '/work-shifts';
  const range = `?from=${day}&to=${nextDay}`;
  const planning = (branchId) => `/branches/${branchId}/planning-days`;
  const internal = (date, branchId = destination, tenant = tenantId) =>
    `/internal/branches/${branchId}/planning-days/${date}?tenantId=${tenant}`;
  const service = { headers: { 'x-internal-token': process.env.INTERNAL_TOKEN } };
  const error = (result, status, code) => {
    assert.equal(result.status, status, JSON.stringify(result.body));
    assert.equal(result.body.code, code);
  };
  let staffId;
  let otherId;
  let dispatchedId;

  await t.test(
    'JWT, live context, suspended tenant and role checks apply at the service',
    async () => {
      assert.deepEqual((await request('GET', '/health')).body, {
        status: 'ok',
        service: 'workforce-service',
        mode: 'scaffold',
      });
      error(
        await request('GET', '/staff', null, undefined, {
          headers: {
            'x-user-id': owner.id,
            'x-user-role': 'TENANT_OWNER',
            'x-tenant-id': tenantId,
          },
        }),
        401,
        'UNAUTHENTICATED',
      );
      error(
        await request('GET', '/staff', owner, undefined, { claims: { iss: 'different' } }),
        401,
        'UNAUTHENTICATED',
      );
      error(
        await request('GET', '/staff', owner, undefined, { claims: { aud: 'different' } }),
        401,
        'UNAUTHENTICATED',
      );
      error(
        await request('GET', '/staff', owner, undefined, {
          claims: { iss: undefined, aud: undefined },
        }),
        401,
        'UNAUTHENTICATED',
      );
      fake.users.get(owner.id).tokenVersion = 2;
      error(await request('GET', '/staff', owner), 401, 'UNAUTHENTICATED');
      fake.users.get(owner.id).tokenVersion = 1;
      fake.tenants.set(tenantId, 'SUSPENDED');
      assert.equal((await request('GET', '/staff', owner)).status, 200);
      error(await request('POST', '/staff', owner, staffBody()), 403, 'TENANT_SUSPENDED');
      error(await request('GET', '/staff', manager), 403, 'TENANT_SUSPENDED');
      fake.tenants.set(tenantId, 'ACTIVE');
      error(await request('POST', '/staff', receptionist, staffBody()), 403, 'FORBIDDEN');
      error(await request('GET', '/staff', customer), 403, 'FORBIDDEN');
      error(
        await request('GET', '/staff?tenantId=' + foreignTenant, owner),
        400,
        'VALIDATION_ERROR',
      );
      error(await request('GET', '/staff?branchId=' + foreignBranch, owner), 404, 'NOT_FOUND');
    },
  );

  await t.test(
    'profiles require scoped seeded accounts, enforce idempotency and redact rates for RC',
    async () => {
      error(
        await request('POST', '/staff', owner, staffBody(), { key: false }),
        400,
        'VALIDATION_ERROR',
      );
      error(
        await request('POST', '/staff', owner, { ...staffBody(), password: 'unknown-property' }),
        400,
        'VALIDATION_ERROR',
      );
      error(
        await request('POST', '/staff', owner, staffBody(differentTenant, foreignBranch)),
        404,
        'NOT_FOUND',
      );
      error(await request('POST', '/staff', owner, staffBody(owner)), 404, 'NOT_FOUND');
      error(
        await request('POST', '/staff', owner, staffBody(staff, destination)),
        404,
        'NOT_FOUND',
      );
      error(await request('POST', '/staff', owner, staffBody(inactive)), 400, 'VALIDATION_ERROR');
      error(await request('POST', '/staff', receivingManager, staffBody()), 404, 'NOT_FOUND');
      error(
        await request('POST', '/staff', owner, { ...staffBody(), serviceIds: [unknownService] }),
        404,
        'NOT_FOUND',
      );
      const reference = { key: 'repeat-create-01' };
      const first = await request('POST', '/staff', manager, staffBody(), reference);
      assert.equal(first.status, 201, JSON.stringify(first.body));
      staffId = first.body.id;
      assert.notEqual(staffId, staff.id);
      assert.equal(first.body.userId, staff.id);
      assert.deepEqual(await request('POST', '/staff', manager, staffBody(), reference), first);
      error(
        await request(
          'POST',
          '/staff',
          manager,
          { ...staffBody(), fullName: 'Tên mới' },
          reference,
        ),
        409,
        'IDEMPOTENCY_CONFLICT',
      );
      error(await request('POST', '/staff', owner, staffBody()), 409, 'CONFLICT');
      otherId = (await request('POST', '/staff', owner, staffBody(otherStaff, destination))).body
        .id;
      assert.ok(otherId);
      error(
        await request('PUT', `/staff/${staffId}`, owner, staffBody(staff, destination)),
        400,
        'VALIDATION_ERROR',
      );
      error(
        await request('PUT', `/staff/${staffId}`, receivingManager, staffBody()),
        404,
        'NOT_FOUND',
      );
      error(
        await request('PATCH', `/staff/${staffId}/active`, receivingManager, { isActive: false }),
        404,
        'NOT_FOUND',
      );

      const view = (await request('GET', '/staff', receptionist)).body;
      assert.deepEqual(
        view.items.map(({ id, commissionRate }) => ({ id, commissionRate })),
        [{ id: staffId, commissionRate: null }],
      );
      assert.deepEqual((await request('GET', '/staff?page=5&pageSize=1', owner)).body, {
        page: 5,
        pageSize: 1,
        items: [],
        total: 2,
      });
      const key = { key: 'expiry-update-01' };
      assert.equal(
        (await request('PUT', `/staff/${staffId}`, manager, staffBody(), key)).status,
        200,
      );
      await admin.query(
        "UPDATE idempotency_record SET expires_at = now() - interval '1s' WHERE actor_id = $1 AND key = $2",
        [manager.id, key.key],
      );
      assert.equal(
        (
          await request(
            'PUT',
            `/staff/${staffId}`,
            manager,
            { ...staffBody(), commissionRate: 0 },
            key,
          )
        ).body.commissionRate,
        0,
      );
      assert.equal((await request('PUT', `/staff/${staffId}`, manager, staffBody())).status, 200);

      const lookup = fake.requests.find(({ query }) => query.get('purpose') === 'STAFF_LOOKUP');
      assert.ok(lookup.headers.authorization);
      assert.equal(lookup.headers['x-internal-token'], process.env.INTERNAL_TOKEN);
      assert.ok(lookup.headers['x-request-id']);
    },
  );

  await t.test(
    'home manager can dispatch, overlap is tenant-wide, and STAFF sees only own shifts',
    async () => {
      const dispatch = shiftBody(staffId, destination, '02:00', '04:00');
      error(await request('POST', shifts, receivingManager, dispatch), 404, 'NOT_FOUND');
      error(
        await request('POST', shifts, manager, { ...dispatch, branchId: inactiveBranch }),
        400,
        'VALIDATION_ERROR',
      );
      error(
        await request('POST', shifts, manager, { ...dispatch, branchId: foreignBranch }),
        404,
        'NOT_FOUND',
      );
      error(
        await request('POST', shifts, manager, shiftBody(staffId, home, '16:30', '17:00')),
        400,
        'VALIDATION_ERROR',
      );
      error(
        await request('POST', shifts, manager, { ...dispatch, date: '2026-02-30' }),
        400,
        'VALIDATION_ERROR',
      );
      const created = await request('POST', shifts, manager, dispatch);
      assert.equal(created.status, 201, JSON.stringify(created.body));
      dispatchedId = created.body.id;
      const changed = await request('PUT', `${shifts}/${dispatchedId}`, manager, {
        ...dispatch,
        endAt: `${day}T04:30:00Z`,
      });
      assert.equal(changed.status, 200, JSON.stringify(changed.body));
      assert.equal(changed.body.endAt, `${day}T04:30:00.000Z`);
      assert.equal(
        (await request('GET', `${shifts}${range}&branchId=${destination}`, manager)).body.total,
        1,
      );
      assert.equal((await request('GET', shifts + range, receivingManager)).body.total, 0);
      error(
        await request('PUT', `${shifts}/${dispatchedId}`, receivingManager, dispatch),
        404,
        'NOT_FOUND',
      );
      error(
        await request('POST', shifts, manager, shiftBody(staffId, home, '03:00', '05:00')),
        409,
        'SHIFT_OVERLAP',
      );
      const contenders = await Promise.all(
        [home, destination].map((branch) =>
          request('POST', shifts, owner, shiftBody(staffId, branch, '05:00', '06:00')),
        ),
      );
      assert.deepEqual(contenders.map(({ status }) => status).sort(), [201, 409]);
      error(
        contenders.find(({ status }) => status === 409),
        409,
        'SHIFT_OVERLAP',
      );
      assert.equal(
        (await request('POST', shifts, owner, shiftBody(otherId, destination, '02:00', '03:00')))
          .status,
        201,
      );
      const mine = (await request('GET', '/me/work-shifts' + range, staff)).body;
      assert.equal(mine.total, 2);
      assert.ok(mine.items.every(({ staffId: assignee }) => assignee === staffId));
      error(
        await request('GET', '/me/work-shifts' + range + `&staffId=${otherId}`, staff),
        400,
        'VALIDATION_ERROR',
      );
      error(await request('GET', '/me/work-shifts' + range, manager), 403, 'FORBIDDEN');
    },
  );

  await t.test(
    'published day is immutable across branches and internal reads remain scoped',
    async () => {
      error(await request('GET', internal(day)), 401, 'UNAUTHENTICATED');
      error(
        await request('GET', internal(day), null, undefined, service),
        409,
        'PLANNING_DAY_NOT_PUBLISHED',
      );
      error(await request('POST', planning(destination), manager, { date: day }), 404, 'NOT_FOUND');
      const published = await request(
        'POST',
        planning(destination),
        receivingManager,
        { date: day },
        { key: 'publish-day-01' },
      );
      assert.equal(published.status, 201, JSON.stringify(published.body));
      assert.equal(published.body.revision, 1);
      assert.deepEqual(
        await request(
          'POST',
          planning(destination),
          receivingManager,
          { date: day },
          { key: 'publish-day-01' },
        ),
        published,
      );
      error(
        await request('POST', planning(destination), receivingManager, { date: day }),
        409,
        'PLANNING_DAY_PUBLISHED',
      );
      assert.deepEqual(
        (await request('GET', planning(destination) + range, receivingManager)).body.items,
        [published.body],
      );

      const snapshot = await request('GET', internal(day), customer, undefined, service);
      assert.equal(snapshot.status, 200, JSON.stringify(snapshot.body));
      const profile = snapshot.body.staff.find(({ id }) => id === staffId);
      assert.deepEqual(
        { user: profile.userId, ids: profile.serviceIds, rate: profile.commissionRate },
        { user: staff.id, ids: [serviceId], rate: 0.1 },
      );
      assert.equal(profile.shifts[0].endAt, `${day}T04:30:00.000Z`);
      assert.ok(!Object.hasOwn(profile, 'phone'));
      assert.deepEqual(await request('GET', internal(day), null, undefined, service), snapshot);
      error(await request('GET', internal(day), manager, undefined, service), 404, 'NOT_FOUND');
      error(
        await request('GET', internal(day, destination, foreignTenant), null, undefined, service),
        404,
        'NOT_FOUND',
      );
      const master = { ...staffBody(), serviceIds: [secondServiceId], commissionRate: 0.25 };
      assert.equal((await request('PUT', `/staff/${staffId}`, manager, master)).status, 200);
      assert.equal(
        (await request('PATCH', `/staff/${staffId}/active`, manager, { isActive: false })).body
          .isActive,
        false,
      );
      assert.equal((await request('GET', '/staff', receptionist)).body.total, 0);
      assert.deepEqual(await request('GET', internal(day), null, undefined, service), snapshot);
      assert.equal(
        (await request('PATCH', `/staff/${staffId}/active`, manager, { isActive: true })).body
          .isActive,
        true,
      );
      error(
        await request(
          'PUT',
          `${shifts}/${dispatchedId}`,
          manager,
          shiftBody(staffId, home, '08:00', '09:00', nextDay),
        ),
        409,
        'PLANNING_DAY_PUBLISHED',
      );
      error(
        await request('POST', shifts, manager, shiftBody(staffId, home, '08:00', '09:00')),
        409,
        'PLANNING_DAY_PUBLISHED',
      );
    },
  );

  await t.test(
    'publish and shift insertion serialize on a tenant day, with atomic audit and replay',
    async () => {
      const key = 'reserved-in-flight';
      await admin.transaction(async (transaction) => {
        await transaction.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
          `workforce:idempotency:${JSON.stringify([owner.id, 'createShift', key])}`,
        ]);
        error(
          await request(
            'POST',
            shifts,
            owner,
            shiftBody(staffId, home, '08:00', '09:00', nextDay),
            { key },
          ),
          409,
          'REQUEST_IN_PROGRESS',
        );
      });

      const [created, published] = await Promise.all([
        request('POST', shifts, owner, shiftBody(staffId, home, '08:00', '09:00', nextDay)),
        request('POST', planning(home), owner, { date: nextDay }),
      ]);
      assert.equal(published.status, 201);
      const snapshot = (await request('GET', internal(nextDay, home), null, undefined, service))
        .body;
      if (created.status === 201) assert.equal(snapshot.staff[0].id, staffId);
      else {
        error(created, 409, 'PLANNING_DAY_PUBLISHED');
        assert.deepEqual(snapshot.staff, []);
      }
      const [{ publishes }] = await admin.query(
        "SELECT count(*)::int AS publishes FROM audit_log WHERE tenant_id = $1 AND action = 'planning.published'",
        [tenantId],
      );
      assert.equal(publishes, 2);
      const [{ profileAudits }] = await admin.query(
        'SELECT count(*)::int AS "profileAudits" FROM audit_log WHERE tenant_id = $1 AND action = \'staff.created\'',
        [tenantId],
      );
      assert.equal(profileAudits, 2);
    },
  );
  await runCommissionScenarios(t, {
    admin,
    request,
    error,
    tenantId,
    foreignTenant,
    destination,
    staffId,
    staff,
    otherStaff,
    owner,
    manager,
    receivingManager,
    receptionist,
    foreignOwner,
  });
});
