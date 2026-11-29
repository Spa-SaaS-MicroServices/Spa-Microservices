const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('../node_modules/typeorm');
const { databaseOptions } = require('../dist/infrastructure/database/config');
const { seedIdentity } = require('../dist/infrastructure/database/seed');
const { createIdentityApp } = require('../dist/presentation/app');
const {
  UserRecord,
  ProfileRecord,
  TenantRecord,
  RefreshRecord,
  AuditRecord,
  IdempotencyRecord,
} = require('../dist/infrastructure/database/entities/records');
const { passwords, JwtTokens } = require('../dist/infrastructure/security');
const rootRequire = require('node:module').createRequire(
  require('node:path').resolve('package.json'),
);
const contract = rootRequire('yaml').parse(
  require('node:fs').readFileSync('docs/contracts/identity-service.openapi.yaml', 'utf8'),
);
const Ajv = rootRequire('ajv');
const ajv = new Ajv({ strict: false });
rootRequire('ajv-formats')(ajv);
function jsonSchema(value) {
  if (Array.isArray(value)) return value.map(jsonSchema);
  if (!value || typeof value !== 'object') return value;
  if (value.$ref && value.nullable) {
    const { $ref, nullable, ...rest } = value;
    return { ...rest, anyOf: [{ $ref }, { type: 'null' }] };
  }
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, jsonSchema(child)]));
}
const validators = new Map();
const id = (p, n) => `${p}000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('identity PostgreSQL/Redis and HTTP contract acceptance', { timeout: 120000 }, async (t) => {
  if (!/^identity_.+_test$/.test(process.env.DB_NAME ?? ''))
    throw new Error('Test requires own disposable identity_*_test DB');
  const admin = new DataSource(databaseOptions('migration'));
  let runtime, app;
  t.after(async () => {
    if (app) await app.close();
    if (runtime?.isInitialized) await runtime.destroy();
    if (admin.isInitialized) await admin.destroy();
  });
  await admin.initialize();
  const [{ sql }] = await admin.query(
    `SELECT format('CREATE ROLE identity_app LOGIN PASSWORD %L NOSUPERUSER NOBYPASSRLS', $1::text) AS sql`,
    [process.env.DB_PASSWORD],
  );
  await admin.query(sql);
  await admin.query('REVOKE CONNECT ON DATABASE identity_integration_test FROM PUBLIC');
  await admin.query('GRANT CONNECT ON DATABASE identity_integration_test TO identity_app');
  await admin.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  await admin.query('GRANT USAGE ON SCHEMA public TO identity_app');
  await t.test(
    'fresh migration, empty down/up, seed twice, upgrade with data and guarded recovery',
    async () => {
      assert.equal((await admin.runMigrations({ transaction: 'each' })).length, 2);
      await admin.undoLastMigration({ transaction: 'each' });
      assert.equal((await admin.runMigrations({ transaction: 'each' })).length, 1);
      await seedIdentity(admin);
      const before = await admin.getRepository(UserRecord).count();
      await seedIdentity(admin);
      assert.equal(await admin.getRepository(UserRecord).count(), before);
      assert.equal(before, 8);
      assert.equal(await admin.getRepository(TenantRecord).count(), 3);
      assert.equal(await admin.getRepository(ProfileRecord).count(), 2);
      assert.equal((await admin.runMigrations({ transaction: 'each' })).length, 0);
      await assert.rejects(admin.undoLastMigration({ transaction: 'each' }), /Không thể down/);
      assert.equal(await admin.getRepository(UserRecord).count(), 8);
      assert.equal(await admin.showMigrations(), false);
    },
  );
  runtime = new DataSource(databaseOptions('runtime'));
  await runtime.initialize();
  app = await createIdentityApp();
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  async function request(
    path,
    { method = 'GET', body, token, internal = false, key, headers = {} } = {},
  ) {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(internal ? { 'X-Internal-Token': process.env.INTERNAL_TOKEN } : {}),
        ...(key ? { 'Idempotency-Key': key } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    const data = text ? JSON.parse(text) : null;
    const pathname = path.split('?')[0];
    const contractPath = Object.keys(contract.paths).find((pattern) =>
      new RegExp('^' + pattern.replace(/\{[^}]+\}/g, '[^/]+') + '$').test(pathname),
    );
    const definition =
      contract.paths[contractPath]?.[method.toLowerCase()]?.responses?.[response.status];
    assert(definition, `Response ${method} ${pathname} ${response.status} absent from contract`);
    const schema = definition.content?.['application/json']?.schema;
    if (schema) {
      const name = `${contractPath}:${method}:${response.status}`;
      if (!validators.has(name))
        validators.set(
          name,
          ajv.compile(
            jsonSchema({ ...schema, components: { schemas: contract.components.schemas } }),
          ),
        );
      const validate = validators.get(name);
      assert(validate(data), JSON.stringify(validate.errors));
    } else assert.equal(text, '');
    return { status: response.status, body: data, headers: response.headers };
  }
  async function login(email, portal = 'ADMIN') {
    const result = await request('/auth/login', {
      method: 'POST',
      body: { email, password: 'Matkhau123', portal },
    });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body;
  }
  const customer = await login('khach@example.com', 'CUSTOMER');
  const owner = await login('owner@annhien.vn');
  const receptionist = await login('letan.q1@annhien.vn');
  const manager = await login('manager.q1@annhien.vn');
  const staff = await login('ktv.lan@annhien.vn');
  await t.test(
    'tokens have 15m/7d, hashes only, portal mismatch and unknown body fields rejected',
    async () => {
      assert.equal(customer.expiresIn, 900);
      assert.deepEqual(
        Object.keys(customer.user).sort(),
        ['id', 'email', 'role', 'tenantId', 'branchId', 'customerId', 'tokenVersion'].sort(),
      );
      const payload = JSON.parse(Buffer.from(customer.accessToken.split('.')[1], 'base64url'));
      assert.equal(payload.exp - payload.iat, 900);
      // Only public claims travel in the token (docs/02 JWT/session): no hash/flags.
      assert.deepEqual(Object.keys(payload).sort(), [
        'aud',
        'branchId',
        'customerId',
        'email',
        'exp',
        'iat',
        'id',
        'iss',
        'role',
        'sub',
        'tenantId',
        'tokenVersion',
      ]);
      assert.equal(payload.iss, 'spa-identity');
      assert.equal(payload.aud, 'spa-api');
      const rows = await admin.getRepository(RefreshRecord).findBy({ userId: customer.user.id });
      assert(
        rows.every((row) => row.tokenHash !== customer.refreshToken && row.tokenHash.length === 64),
      );
      assert(Math.abs(rows[0].expiresAt.getTime() - Date.now() - 7 * 86400000) < 10000);
      const wrong = await request('/auth/login', {
        method: 'POST',
        body: { email: 'khach@example.com', password: 'Matkhau123', portal: 'ADMIN' },
      });
      assert.equal(wrong.status, 401);
      assert.equal(wrong.body.code, 'INVALID_CREDENTIALS');
      const spoof = await request('/auth/me', {
        headers: { 'X-User-Role': 'SUPER_ADMIN', 'X-User-Id': owner.user.id },
      });
      assert.equal(spoof.status, 401);
      const malformed = await fetch(base + '/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{broken',
      });
      assert.equal(malformed.status, 400);
      assert.equal((await malformed.json()).code, 'VALIDATION_ERROR');
      for (const field of ['claimProfileId', 'oldCustomerId'])
        assert.equal(
          (
            await request('/auth/register', {
              method: 'POST',
              body: {
                email: `${field}@example.com`,
                password: 'Matkhau123',
                fullName: 'Khách',
                phone: '0912345678',
                [field]: randomUUID(),
              },
            })
          ).status,
          400,
        );
    },
  );
  await t.test(
    'registration phone matches 0/1/n profiles; fresh profile, old IDs and owners preserved; duplicate email409',
    async () => {
      const existing = await admin.getRepository(ProfileRecord).find({ order: { id: 'ASC' } });
      for (const [index, phone] of ['0911111111', '0911111111', '0901234567'].entries()) {
        const result = await request('/auth/register', {
          method: 'POST',
          body: {
            email: `new${index}@example.com`,
            password: 'Matkhau123',
            fullName: 'Khách mới',
            phone,
          },
        });
        assert.equal(result.status, 201);
        assert(!existing.some((p) => p.id === result.body.user.customerId));
        assert.equal(result.body.user.role, 'CUSTOMER');
        assert.equal(result.body.user.tenantId, null);
      }
      for (const row of existing)
        assert.deepEqual(await admin.getRepository(ProfileRecord).findOneBy({ id: row.id }), row);
      const duplicate = await request('/auth/register', {
        method: 'POST',
        body: {
          email: 'NEW0@example.com',
          password: 'Matkhau123',
          fullName: 'Khách',
          phone: '0911111111',
        },
      });
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.body.code, 'EMAIL_EXISTS');
      const input = {
        email: 'race@example.com',
        password: 'Matkhau123',
        fullName: 'Race',
        phone: '0911111111',
      };
      const race = await Promise.all(
        [1, 2].map(() => request('/auth/register', { method: 'POST', body: input })),
      );
      assert.deepEqual(race.map((r) => r.status).sort(), [201, 409]);
    },
  );
  await t.test(
    'rotation/replay revokes family durably, refresh race and logout idempotency',
    async () => {
      const session = await login('khach@example.com', 'CUSTOMER');
      const rotated = await request('/auth/refresh', {
        method: 'POST',
        body: { refreshToken: session.refreshToken },
      });
      assert.equal(rotated.status, 200);
      assert.notEqual(rotated.body.refreshToken, session.refreshToken);
      assert.equal(
        (
          await request('/auth/refresh', {
            method: 'POST',
            body: { refreshToken: session.refreshToken },
          })
        ).status,
        401,
      );
      assert.equal(
        (
          await request('/auth/refresh', {
            method: 'POST',
            body: { refreshToken: rotated.body.refreshToken },
          })
        ).status,
        401,
      );
      const other = await login('khach@example.com', 'CUSTOMER');
      const race = await Promise.all(
        [1, 2].map(() =>
          request('/auth/refresh', { method: 'POST', body: { refreshToken: other.refreshToken } }),
        ),
      );
      assert.deepEqual(race.map((r) => r.status).sort(), [200, 401]);
      const final = await login('khach@example.com', 'CUSTOMER');
      for (let i = 0; i < 2; i++)
        assert.equal(
          (
            await request('/auth/logout', {
              method: 'POST',
              token: final.accessToken,
              key: 'logout-test-key',
              body: { refreshToken: final.refreshToken },
            })
          ).status,
          204,
        );
      assert.equal(
        (
          await request('/auth/refresh', {
            method: 'POST',
            body: { refreshToken: final.refreshToken },
          })
        ).status,
        401,
      );
    },
  );
  await t.test('profile self scope, validation, idempotency replay and conflict', async () => {
    assert.equal((await request('/me/profile', { token: owner.accessToken })).status, 403);
    assert.equal(
      (await request('/me/profile', { token: customer.accessToken })).body.id,
      customer.user.customerId,
    );
    const body = { fullName: 'Nguyễn An mới', phone: '0901234567', healthNotes: 'Riêng tư' };
    const first = await request('/me/profile', {
      method: 'PUT',
      token: customer.accessToken,
      key: 'profile-test-key',
      body,
    });
    assert.equal(first.status, 200);
    const replay = await request('/me/profile', {
      method: 'PUT',
      token: customer.accessToken,
      key: 'profile-test-key',
      body,
    });
    assert.deepEqual(replay.body, first.body);
    assert.equal(
      (
        await request('/me/profile', {
          method: 'PUT',
          token: customer.accessToken,
          key: 'profile-test-key',
          body: { ...body, fullName: 'Khác' },
        })
      ).body.code,
      'IDEMPOTENCY_CONFLICT',
    );
    assert.equal(
      (await request('/me/profile', { method: 'PUT', token: customer.accessToken, body })).status,
      400,
    );
  });
  await t.test(
    'global exact phone lookup minimal fields; branch/tenant/customer/internal scope enforced',
    async () => {
      const path = `/internal/customers?tenantId=${id('10', 1)}&branchId=${id('20', 1)}&q=0901234567`;
      assert.equal((await request(path, { token: receptionist.accessToken })).status, 401);
      const found = await request(path, { token: receptionist.accessToken, internal: true });
      assert.equal(found.status, 200);
      assert(found.body.items.length >= 3);
      for (const row of found.body.items) {
        assert.deepEqual(Object.keys(row).sort(), ['id', 'fullName', 'phone', 'email'].sort());
        assert.equal(row.email, null);
      }
      assert.equal(
        (
          await request(path.replace('0901234567', 'Nguyen'), {
            token: receptionist.accessToken,
            internal: true,
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await request(path.replace(id('20', 1), id('20', 2)), {
            token: receptionist.accessToken,
            internal: true,
          })
        ).status,
        404,
      );
      assert.equal(
        (
          await request(path.replace(id('10', 1), id('10', 2)), {
            token: receptionist.accessToken,
            internal: true,
          })
        ).status,
        404,
      );
      assert.equal(
        (await request(path, { token: customer.accessToken, internal: true })).status,
        404,
      );
      const detail = `/internal/customers/${customer.user.customerId}`;
      assert.equal(
        (await request(detail, { token: customer.accessToken, internal: true })).body.email,
        'khach@example.com',
      );
      assert.equal(
        (
          await request(`/internal/customers/${id('30', 2)}`, {
            token: customer.accessToken,
            internal: true,
          })
        ).status,
        404,
      );
      const minimum = await request(
        detail + `?tenantId=${id('10', 1)}&branchId=${id('20', 1)}&phone=0901234567`,
        { token: manager.accessToken, internal: true },
      );
      assert.equal(minimum.status, 200);
      assert.equal(minimum.body.email, null);
      assert.equal(
        (await request(detail, { token: manager.accessToken, internal: true })).status,
        404,
      );
    },
  );
  await t.test(
    'walk-in always fresh, idempotency atomic, concurrent requests and STAFF_LOOKUP authorization',
    async () => {
      const opts = {
        method: 'POST',
        token: receptionist.accessToken,
        internal: true,
        key: 'walkin-shared-key',
        body: { fullName: 'Khách tại quầy', phone: '0901234567' },
      };
      const concurrent = await Promise.all(
        Array.from({ length: 6 }, () => request('/internal/walk-in-customers', opts)),
      );
      assert(concurrent.some((r) => r.status === 201));
      assert(concurrent.every((r) => [201, 409].includes(r.status)));
      const winner = concurrent.find((r) => r.status === 201);
      assert.equal((await request('/internal/walk-in-customers', opts)).body.id, winner.body.id);
      assert.notEqual(
        (await request('/internal/walk-in-customers', { ...opts, key: 'walkin-other-key' })).body
          .id,
        winner.body.id,
      );
      const path = `/internal/access-context/${staff.user.id}?purpose=STAFF_LOOKUP`;
      assert.equal((await request(path, { token: owner.accessToken, internal: true })).status, 200);
      assert.equal(
        (await request(path, { token: manager.accessToken, internal: true })).status,
        200,
      );
      assert.equal(
        (await request(path, { token: receptionist.accessToken, internal: true })).status,
        404,
      );
      const otherOwner = await login('owner@lotus.vn');
      assert.equal(
        (await request(path, { token: otherOwner.accessToken, internal: true })).status,
        404,
      );
      assert.equal(
        (
          await request(`/internal/access-context/${staff.user.id}`, {
            token: owner.accessToken,
            internal: true,
          })
        ).status,
        404,
      );
    },
  );
  await t.test(
    'suspended live guard, inactive account, public directory and signed token expiry',
    async () => {
      await admin.getRepository(TenantRecord).update(id('10', 1), { status: 'SUSPENDED' });
      assert.equal((await request('/auth/me', { token: staff.accessToken })).status, 403);
      assert.equal(
        (
          await request('/auth/refresh', {
            method: 'POST',
            body: { refreshToken: staff.refreshToken },
          })
        ).status,
        401,
      );
      assert.equal(
        (
          await request('/auth/login', {
            method: 'POST',
            body: { email: 'ktv.lan@annhien.vn', password: 'Matkhau123', portal: 'ADMIN' },
          })
        ).status,
        401,
      );
      assert.equal((await request('/auth/me', { token: owner.accessToken })).status, 200);
      await login('owner@annhien.vn');
      assert.equal((await request('/me/profile', { token: customer.accessToken })).status, 200);
      assert.equal(
        (
          await request('/internal/walk-in-customers', {
            method: 'POST',
            token: receptionist.accessToken,
            internal: true,
            key: 'suspended-walkin',
            body: { fullName: 'X', phone: '0901234567' },
          })
        ).status,
        403,
      );
      await admin.getRepository(TenantRecord).update(id('10', 1), { status: 'ACTIVE' });
      await admin.getRepository(UserRecord).update(staff.user.id, { isActive: false });
      assert.equal((await request('/auth/me', { token: staff.accessToken })).status, 401);
      await admin.getRepository(UserRecord).update(staff.user.id, { isActive: true });
      const unsigned = staff.accessToken.slice(0, -5) + 'wrong';
      assert.equal((await request('/auth/me', { token: unsigned })).status, 401);
      const { JwtService } = require('../node_modules/@nestjs/jwt');
      const expired = new JwtService({ secret: process.env.JWT_SECRET }).sign(
        { ...staff.user, sub: staff.user.id },
        { expiresIn: -1 },
      );
      assert.equal((await request('/auth/me', { token: expired })).status, 401);
      assert.equal((await request('/public/tenants')).body.total, 3);
      await admin.getRepository(TenantRecord).update(id('10', 3), { status: 'PENDING' });
      assert.equal((await request('/public/tenants/suspended')).status, 404);
      assert.equal(
        (await request(`/internal/tenants/${id('10', 3)}`, { internal: true })).status,
        404,
      );
      await admin.getRepository(TenantRecord).update(id('10', 3), { status: 'SUSPENDED' });
    },
  );
  await t.test('throttle five failures, success resets, Redis keys contain no email', async () => {
    for (let i = 0; i < 4; i++)
      assert.equal(
        (
          await request('/auth/login', {
            method: 'POST',
            body: { email: 'owner@lotus.vn', password: 'Incorrect123', portal: 'ADMIN' },
          })
        ).status,
        401,
      );
    await login('owner@lotus.vn');
    for (let i = 0; i < 5; i++)
      await request('/auth/login', {
        method: 'POST',
        body: { email: 'owner@lotus.vn', password: 'Incorrect123', portal: 'ADMIN' },
      });
    assert.equal(
      (
        await request('/auth/login', {
          method: 'POST',
          body: { email: 'owner@lotus.vn', password: 'Matkhau123', portal: 'ADMIN' },
        })
      ).status,
      429,
    );
    const Redis = require('../node_modules/ioredis');
    const control = new Redis({
      host: process.env.REDIS_HOST,
      port: Number(process.env.REDIS_PORT),
    });
    try {
      const keys = await control.keys('spa.identity.login.*');
      assert(keys.length > 0);
      assert(keys.every((key) => !key.includes('@')));
      const lockKey = keys.find((key) => key.endsWith('.locked'));
      assert(lockKey);
      const ttl = await control.pttl(lockKey);
      assert(ttl > 0 && ttl <= 900000);
    } finally {
      control.disconnect();
    }
  });
  await t.test(
    'runtime NOBYPASSRLS, audit isolation/append-only, no DDL and cross database connection denied',
    async () => {
      const [role] = await runtime.query(
        'SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user',
      );
      assert.equal(role.rolsuper, false);
      assert.equal(role.rolbypassrls, false);
      assert.equal(await runtime.getRepository(AuditRecord).count(), 0);
      await runtime.transaction(async (em) => {
        await em.query(
          `SELECT set_config('app.tenant_id',$1,true),set_config('app.user_id',$2,true),set_config('app.role',$3,true)`,
          [id('10', 1), receptionist.user.id, 'RECEPTIONIST'],
        );
        const rows = await em.find(AuditRecord);
        assert(rows.length > 0);
        assert(rows.every((r) => r.tenantId === id('10', 1)));
      });
      assert.equal(await runtime.getRepository(AuditRecord).count(), 0);
      await assert.rejects(
        runtime.getRepository(AuditRecord).createQueryBuilder().delete().execute(),
        /permission denied/,
      );
      await assert.rejects(
        runtime.query('CREATE TABLE forbidden_ddl(id integer)'),
        /permission denied/,
      );
      await admin.query('CREATE DATABASE identity_forbidden_test');
      await admin.query('REVOKE CONNECT ON DATABASE identity_forbidden_test FROM PUBLIC');
      const forbidden = new DataSource({
        ...databaseOptions('runtime'),
        database: 'identity_forbidden_test',
      });
      await assert.rejects(forbidden.initialize(), /permission denied/);
    },
  );
  await t.test('migration failure rolls back DDL and does not record success', async () => {
    class Broken1794787200001 {
      async up(q) {
        await q.query('CREATE TABLE partial_migration(id integer)');
        throw new Error('injected migration failure');
      }
      async down() {}
    }
    const probe = new DataSource({
      ...databaseOptions('migration'),
      migrations: [Broken1794787200001],
    });
    await probe.initialize();
    try {
      await assert.rejects(
        probe.runMigrations({ transaction: 'each' }),
        /injected migration failure/,
      );
    } finally {
      await probe.destroy();
    }
    assert.equal(
      (await admin.query("SELECT to_regclass('partial_migration') AS name"))[0].name,
      null,
    );
    assert.equal(
      (await admin.query('SELECT count(*)::int AS count FROM typeorm_migrations'))[0].count,
      2,
    );
  });
  await t.test('Redis timeout fails login503 while DB-only profile stays available', async () => {
    const Redis = require('../node_modules/ioredis');
    const control = new Redis({
      host: process.env.REDIS_HOST,
      port: Number(process.env.REDIS_PORT),
    });
    try {
      await control.call('CLIENT', 'PAUSE', '3500', 'ALL');
      const result = await request('/auth/login', {
        method: 'POST',
        body: { email: 'owner@annhien.vn', password: 'Matkhau123', portal: 'ADMIN' },
      });
      assert.equal(result.status, 503);
      assert.equal(result.body.code, 'DEPENDENCY_UNAVAILABLE');
      assert.equal((await request('/me/profile', { token: customer.accessToken })).status, 200);
    } finally {
      control.disconnect();
    }
  });
  await t.test(
    'CR-001 saving an existing plan can retire it without touching subscriptions',
    async () => {
      const { PgAdminStore } = require('../dist/infrastructure/database/platform-admin-store');
      const { PlatformAdminService } = require('../dist/application/platform-admin-service');
      const sa = await login('superadmin@spasaas.vn');
      const service = new PlatformAdminService(
        new PgAdminStore(runtime),
        new JwtTokens(process.env.JWT_SECRET),
        passwords,
        {},
        {},
      );
      const input = {
        name: `Retire regression ${randomUUID()}`,
        description: 'Plan edit regression',
        price: 120000,
        periodDays: 30,
        maxBranches: 1,
        maxStaff: 2,
        isActive: true,
      };
      const created = await service.savePlan(
        sa.user,
        null,
        input,
        'Create isolated fixture',
        randomUUID(),
        randomUUID(),
      );
      const updated = await service.savePlan(
        sa.user,
        created.id,
        { ...input, isActive: false },
        'Retire isolated fixture',
        randomUUID(),
        randomUUID(),
      );
      assert.equal(updated.isActive, false);
    },
  );
  await t.test(
    'CR-001 private application, review, concurrent quotas, RLS and expiry',
    async () => {
      const sa = await login('superadmin@spasaas.vn');
      const planResult = await request('/public/plans');
      assert.equal(planResult.status, 200);
      const plan = planResult.body.items.find((p) => p.maxStaff === 5);
      const tag = Date.now().toString().slice(-9);
      const input = {
        name: 'Integration tenant',
        subdomain: `integration-${tag}`,
        email: `integration-${tag}@example.com`,
        password: 'Matkhau123',
        legalName: 'Test legal entity',
        taxCode: `8${tag}`,
        address: 'Test address',
        representativeName: 'Test owner',
        representativeTitle: 'Owner',
        representativePhone: '0901234567',
        planId: plan.id,
      };
      const document = Buffer.from('%PDF-1.7\nPrivate integration fixture');
      const form = () => {
        const body = new FormData();
        body.set('application', JSON.stringify(input));
        body.set('document', new Blob([document], { type: 'application/pdf' }), 'license.pdf');
        return body;
      };
      const key = randomUUID();
      const submitted = await fetch(base + '/tenant-applications', {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body: form(),
      });
      assert.equal(submitted.status, 201);
      const tenant = await submitted.json();
      assert.equal(tenant.status, 'PENDING');
      assert.equal(tenant.legal.verifiedAt, null);
      assert.equal(tenant.subscription, null);
      assert.ok(!JSON.stringify(tenant).includes('document_key'));
      const replay = await fetch(base + '/tenant-applications', {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body: form(),
      });
      assert.equal((await replay.json()).id, tenant.id);
      const own = await login(input.email);
      const privatePath = `/admin/tenants/${tenant.id}/legal-document`;
      assert.equal((await fetch(base + privatePath)).status, 401);
      assert.equal(
        (
          await fetch(base + privatePath, {
            headers: { Authorization: `Bearer ${owner.accessToken}` },
          })
        ).status,
        403,
      );
      const doc = await fetch(base + privatePath, {
        headers: { Authorization: `Bearer ${sa.accessToken}` },
      });
      assert.equal(doc.status, 200);
      assert.equal(doc.headers.get('cache-control'), 'no-store');
      assert.deepEqual(Buffer.from(await doc.arrayBuffer()), document);
      assert.equal(
        (
          await request(`/admin/tenants/${tenant.id}/actions`, {
            method: 'POST',
            token: sa.accessToken,
            key: randomUUID(),
            body: { action: 'approve', reason: 'Verified', verified: false },
          })
        ).status,
        400,
      );
      const decisions = await Promise.all(
        [1, 2].map(() =>
          request(`/admin/tenants/${tenant.id}/actions`, {
            method: 'POST',
            token: sa.accessToken,
            key: randomUUID(),
            body: { action: 'approve', reason: 'Verified integration fixture', verified: true },
          }),
        ),
      );
      assert.deepEqual(decisions.map((r) => r.status).sort(), [200, 409]);
      const active = await request('/tenant/me', { token: own.accessToken });
      assert.equal(active.body.status, 'ACTIVE');
      assert.equal(active.body.subscription.maxStaff, 5);
      assert.equal(
        (
          await admin.query('SELECT count(*)::int n FROM tenant_subscription WHERE tenant_id=$1', [
            tenant.id,
          ])
        )[0].n,
        1,
      );
      const { PgAdminStore } = require('../dist/infrastructure/database/platform-admin-store');
      const { PlatformAdminService } = require('../dist/application/platform-admin-service');
      const store = new PgAdminStore(runtime);
      const service = new PlatformAdminService(
        store,
        new JwtTokens(process.env.JWT_SECRET),
        passwords,
        {},
        { branch: async () => {}, usage: async () => ({ activeBranches: 0 }) },
      );
      const branchId = id('20', 44);
      const created = await Promise.allSettled(
        Array.from({ length: 7 }, (_, i) =>
          service.createStaff(
            own.user,
            {
              email: `quota-${tag}-${i}@example.com`,
              password: 'Matkhau123',
              role: 'STAFF',
              branchId,
            },
            randomUUID(),
            randomUUID(),
            own.accessToken,
          ),
        ),
      );
      assert.equal(created.filter((r) => r.status === 'fulfilled').length, 5);
      for (const r of created.filter((r) => r.status === 'rejected'))
        assert.equal(r.reason.code, 'PLAN_LIMIT_EXCEEDED');
      const scoped = await runtime.transaction(async (db) => {
        await db.query(
          "SELECT set_config('app.tenant_id',$1,true),set_config('app.role','TENANT_OWNER',true)",
          [id('10', 2)],
        );
        return db.query('SELECT * FROM tenant_legal_profile WHERE tenant_id=$1', [tenant.id]);
      });
      assert.equal(scoped.length, 0);
      await assert.rejects(
        runtime.query('DELETE FROM tenant_subscription WHERE tenant_id=$1', [tenant.id]),
        /permission denied/,
      );
      // Disposable-DB fixture time travel only; runtime never rewrites granted terms.
      await admin.query(
        "UPDATE tenant_subscription SET start_at=clock_timestamp()-interval '31 days',end_at=clock_timestamp()-interval '1 day' WHERE tenant_id=$1",
        [tenant.id],
      );
      assert.equal(
        (await request('/tenant/me', { token: own.accessToken })).body.status,
        'SUSPENDED',
      );
      assert.equal(await store.expireSubscriptions(), 1);
      const events = await request('/tenant/me/history', { token: own.accessToken });
      assert.ok(events.body.items.some((a) => a.action === 'system.tenant.expired'));
      assert.equal(
        (await request('/admin/tenants/' + tenant.id, { token: own.accessToken })).status,
        403,
      );
    },
  );
});
