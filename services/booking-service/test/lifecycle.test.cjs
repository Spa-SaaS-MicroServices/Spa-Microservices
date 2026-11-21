// Issue #24 / T-M4-D3: contract HTTP + PostgreSQL thực, role runtime NOBYPASSRLS.
// Chạy sau integration.test.cjs trên DB dùng một lần của run-integration.mjs.
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const Ajv = require('ajv');
const addFormats = require('ajv-formats');
const { DataSource } = require('typeorm');
const { BookingLifecycleService } = require('../dist/application/lifecycle-service');
const { databaseOptions } = require('../dist/infrastructure/database/config');
const { createBookingApp } = require('../dist/presentation/app');
const {
  InMemoryCatalogPlanning,
  InMemoryWorkforcePlanning,
  InMemoryIdentity,
  createMockDependencies,
} = require('../dist/infrastructure/mock/dependencies');
const { MOCK, mockCalendar, vnTime } = require('../dist/infrastructure/mock/fixtures');
const { planningDay } = require('../dist/domain/planning');
const { planVisit } = require('../dist/domain/planner');
const { BookingError } = require('../dist/domain/errors');
const { outboxEnvelope } = require('../dist/application/events');
const { assertContract } = require('./contract-schemas.cjs');

if (!/^booking_[a-z0-9_]+_test$/.test(process.env.DB_NAME ?? ''))
  throw new Error('Lifecycle integration chỉ chạy trên booking_*_test');

const SECRET = 'booking-lifecycle-http-secret-0123456789abcdef';
const calendar = mockCalendar(new Date());
const D = calendar.d;
const D1 = calendar.d1;
const at = (date, time) => vnTime(date, time);
const visit = (...serviceIds) => serviceIds.map((serviceId) => ({ serviceId }));
const schemas = readFileSync(join(__dirname, '../../../docs/contracts/events.md'), 'utf8');
const eventSchema = JSON.parse([...schemas.matchAll(/```json\s*\n([\s\S]*?)\n```/g)][0][1]);
const ajv = new Ajv({ allErrors: true, strict: false, multipleOfPrecision: 4 });
addFormats(ajv);
const validEvent = ajv.compile(eventSchema);
let inspect;

test.before(async () => {
  inspect = new DataSource({
    ...databaseOptions('runtime'),
    username: process.env.DB_INSPECT_USER,
    password: process.env.DB_INSPECT_PASSWORD,
  });
  await inspect.initialize();
});
test.after(async () => {
  if (inspect?.isInitialized) await inspect.destroy();
});
const q = (sql, args = []) => inspect.query(sql, args);

async function fixture(t, { dispatch = false } = {}) {
  const ids = Object.fromEntries(
    [
      'tenant',
      'branch',
      'otherBranch',
      'service',
      'facial',
      'roomType',
      'room',
      'newRoom',
      'staff',
      'otherStaff',
      'customer',
      'otherCustomer',
      'remoteCustomer1',
      'remoteCustomer2',
      'rc',
      'otherRc',
      'manager',
      'owner',
      'staffUser',
      'otherStaffUser',
      'customerUser',
      'otherCustomerUser',
    ].map((name) => [name, randomUUID()]),
  );
  const tenant = {
    id: ids.tenant,
    name: 'Spa kiểm thử lifecycle',
    subdomain: `t-${ids.tenant}`,
    status: 'ACTIVE',
    taxRate: 0.08,
    cancelWindowHours: 2,
  };
  const person = (id, role, branchId = ids.branch, customerId = null) => ({
    id,
    email: `${id}@example.com`,
    role,
    tenantId: role === 'CUSTOMER' ? null : ids.tenant,
    branchId: role === 'CUSTOMER' || role === 'TENANT_OWNER' ? null : branchId,
    customerId,
    tokenVersion: 1,
  });
  const users = [
    person(ids.rc, 'RECEPTIONIST'),
    person(ids.otherRc, 'RECEPTIONIST', ids.otherBranch),
    person(ids.manager, 'BRANCH_MANAGER'),
    person(ids.owner, 'TENANT_OWNER'),
    person(ids.staffUser, 'STAFF'),
    person(ids.otherStaffUser, 'STAFF'),
    person(ids.customerUser, 'CUSTOMER', null, ids.customer),
    person(ids.otherCustomerUser, 'CUSTOMER', null, ids.otherCustomer),
  ];
  const customers = [
    {
      id: ids.customer,
      fullName: 'Nguyễn Khách Local',
      phone: '0922000001',
      email: 'local@example.com',
    },
    {
      id: ids.otherCustomer,
      fullName: 'Khách Chi Nhánh Khác',
      phone: '0922000002',
      email: 'other@example.com',
    },
    {
      id: ids.remoteCustomer1,
      fullName: 'Hồ Sơ Trùng Một',
      phone: '0922000003',
      email: 'hidden1@example.com',
    },
    {
      id: ids.remoteCustomer2,
      fullName: 'Hồ Sơ Trùng Hai',
      phone: '0922000003',
      email: 'hidden2@example.com',
    },
  ];
  const branchTenant = new Map([
    [ids.branch, ids.tenant],
    [ids.otherBranch, ids.tenant],
  ]);
  const services = (date) => [
    {
      id: ids.service,
      name: date === D ? 'Massage' : 'Massage tên master mới',
      durationMinutes: 60,
      unitPrice: date === D ? 500000 : 900000,
      commissionRate: date === D ? 0.05 : 0.3,
      requirements: [{ resourceTypeId: ids.roomType, quantity: 1 }],
    },
    {
      id: ids.facial,
      name: 'Chăm sóc da',
      durationMinutes: 45,
      unitPrice: 300000,
      commissionRate: null,
      requirements: [{ resourceTypeId: ids.roomType, quantity: 1 }],
    },
  ];
  const catalogDays = [];
  const workforceDays = [];
  for (const branchId of [ids.branch, ids.otherBranch]) {
    for (const date of [D, D1]) {
      catalogDays.push({
        tenantId: ids.tenant,
        branchId,
        date,
        revision: 1,
        openAt: at(date, '09:00'),
        closeAt: at(date, '18:00'),
        services: services(date),
        resources: [
          {
            id: branchId === ids.branch ? (date === D ? ids.room : ids.newRoom) : randomUUID(),
            tenantId: ids.tenant,
            branchId,
            typeId: ids.roomType,
            name: 'Phòng',
            status: 'AVAILABLE',
            isActive: true,
          },
        ],
      });
      workforceDays.push({
        tenantId: ids.tenant,
        branchId,
        date,
        revision: 1,
        staff: [
          {
            id: ids.staff,
            userId: ids.staffUser,
            fullName: 'KTV Lan',
            serviceIds: [ids.service, ids.facial],
            commissionRate: date === D ? 0.1 : 0.2,
            shifts: [
              {
                startAt: at(date, dispatch && branchId === ids.otherBranch ? '13:00' : '09:00'),
                endAt: at(date, dispatch && branchId === ids.branch ? '13:00' : '18:00'),
              },
            ],
          },
          {
            id: ids.otherStaff,
            userId: ids.otherStaffUser,
            fullName: 'KTV Hoa',
            serviceIds: [ids.service, ids.facial],
            commissionRate: date === D ? null : 0.25,
            shifts: [
              {
                startAt: at(date, dispatch && branchId === ids.otherBranch ? '13:00' : '09:00'),
                endAt: at(date, dispatch && branchId === ids.branch ? '13:00' : '18:00'),
              },
            ],
          },
        ],
      });
    }
  }
  const catalog = new InMemoryCatalogPlanning(catalogDays, branchTenant);
  const workforce = new InMemoryWorkforcePlanning(workforceDays, branchTenant);
  const identity = new InMemoryIdentity([tenant], users, customers, branchTenant);
  const app = await createBookingApp({
    dependencies: { catalog, workforce, identity },
    eventPublisher: false,
    env: { ...process.env, JWT_SECRET: SECRET },
  });
  await app.listen(0, '127.0.0.1');
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  const token = (userId) => {
    const user = users.find((candidate) => candidate.id === userId);
    const head = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const body = Buffer.from(
      JSON.stringify({ ...user, sub: userId, iat: now, exp: now + 900 }),
    ).toString('base64url');
    return `${head}.${body}.${createHmac('sha256', SECRET).update(`${head}.${body}`).digest('base64url')}`;
  };
  const call = async (method, path, body, userId = ids.rc, key = randomUUID()) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token(userId)}`,
        'idempotency-key': key,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const path = (id, suffix = '', branch = ids.branch) =>
    `/branches/${branch}/appointments/${id}${suffix}`;
  const create = async (time = '10:00', date = D, itemList = visit(ids.service), extra = {}) => {
    const result = await call('POST', `/branches/${ids.branch}/appointments`, {
      customerId: ids.customer,
      customerPhone: '0922000001',
      date,
      startAt: at(date, time),
      items: itemList,
      ...extra,
    });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assertContract('booking', 'Appointment', result.body);
    return result.body;
  };
  return { ids, call, path, create, identity, tenant };
}

function error(result, status, code) {
  assert.equal(result.status, status, JSON.stringify(result.body));
  assertContract('booking', 'Error', result.body);
  assert.equal(result.body.code, code);
}
async function events(id, type) {
  const rows = await q(
    `SELECT * FROM outbox_event WHERE aggregate_id=$1 AND ($2::text IS NULL OR event_type=$2)
    ORDER BY occurred_at,event_id`,
    [id, type ?? null],
  );
  for (const row of rows) {
    const envelope = outboxEnvelope({
      eventId: row.event_id,
      type: row.event_type,
      aggregateId: row.aggregate_id,
      aggregateVersion: row.aggregate_version,
      occurredAt: row.occurred_at,
      tenantId: row.tenant_id,
      requestId: row.request_id,
      payload: row.payload,
      destinations: row.destinations,
    });
    assert.ok(validEvent(envelope), JSON.stringify(validEvent.errors));
  }
  return rows;
}
async function state(id) {
  return {
    appointment: await q('SELECT * FROM appointment WHERE id=$1', [id]),
    items: await q('SELECT * FROM appointment_item WHERE appointment_id=$1 ORDER BY id', [id]),
    occupancy: await q(
      `SELECT * FROM occupancy WHERE item_id IN
      (SELECT id FROM appointment_item WHERE appointment_id=$1) ORDER BY id`,
      [id],
    ),
    history: await q(
      'SELECT * FROM appointment_status_history WHERE appointment_id=$1 ORDER BY id',
      [id],
    ),
    outbox: await events(id),
  };
}

test('reschedule idempotency replays the original response after midnight while the key is still retained', async () => {
  const tenantId = randomUUID();
  const branchId = randomUUID();
  const actor = {
    id: randomUUID(),
    role: 'RECEPTIONIST',
    tenantId,
    branchId,
    customerId: null,
    tenant: { id: tenantId, status: 'ACTIVE' },
    bearerToken: 'test.jwt',
  };
  const result = { status: 200, body: { id: randomUUID(), version: 2 } };
  const lifecycle = new BookingLifecycleService({
    store: { storedOutcome: async () => result },
    clock: { now: () => new Date('2026-11-20T00:00:00Z') },
  });
  assert.deepEqual(
    await lifecycle.reschedule(
      actor,
      result.body.id,
      {
        date: '2026-11-19',
        startAt: '2026-11-19T09:00:00Z',
        items: [{ serviceId: randomUUID() }],
        reason: 'Đổi giờ',
      },
      { key: randomUUID(), requestId: randomUUID() },
      (value) => value,
      branchId,
    ),
    result,
  );
});

for (const [label, millisecondsAfterBoundary, expectedStatus] of [
  ['exactly 2 hours', 0, 200],
  ['1 ms inside the 2-hour window', 1, 403],
]) {
  test(`customer reschedule checks locked DB time: ${label}`, async () => {
    const mock = createMockDependencies(new Date('2026-11-16T01:00:00Z'));
    const date = mock.calendar.d;
    const scope = { tenantId: MOCK.tenants.a, branchId: MOCK.branches.a1, date };
    const context = { requestId: randomUUID(), bearerToken: 'test.customer.jwt' };
    const day = planningDay(
      scope,
      await mock.catalog.publishedDay(scope, context),
      await mock.workforce.publishedDay(scope, context),
    );
    const startAt = new Date(vnTime(date, '10:00'));
    const plan = planVisit({ day, items: visit(MOCK.services.massage), startAt, busy: [] });
    assert.ok(plan);
    const original = {
      id: randomUUID(),
      code: 'APT-20261117-0001',
      tenantId: scope.tenantId,
      branchId: scope.branchId,
      customerId: MOCK.customers.registered,
      customerName: 'Khách kiểm tra cửa sổ',
      customerPhone: '0901234567',
      customerEmail: null,
      startAt: plan.startAt,
      endAt: plan.endAt,
      status: 'CONFIRMED',
      items: plan.items.map((item) => ({
        ...item,
        id: randomUUID(),
        status: 'PENDING',
        version: 1,
      })),
      depositMode: 'NONE',
      depositAmount: 0,
      taxRate: 0.08,
      note: null,
      bookedBy: MOCK.users.customer,
      cancellation: null,
      version: 1,
    };
    const actor = {
      id: MOCK.users.customer,
      role: 'CUSTOMER',
      tenantId: null,
      branchId: null,
      customerId: MOCK.customers.registered,
      tenant: null,
      bearerToken: context.bearerToken,
    };
    const dbNow = new Date(startAt.getTime() - 2 * 3600000 + millisecondsAfterBoundary);
    const writes = [];
    let inTransaction = false;
    let saved;
    const tx = {
      idempotent: async (_request, work) => work(),
      prepareDays: async () => {},
      lockAppointment: async () => original,
      now: async () => dbNow,
      savePlanningSnapshot: async () => writes.push('planning'),
      release: async () => writes.push('release'),
      blocking: async () => [],
      insert: async () => writes.push('occupancy'),
      updateAppointment: async (appointment) => {
        saved = appointment;
        writes.push('appointment');
      },
      appendHistory: async () => writes.push('history'),
      appendOutbox: async (event) => {
        writes.push('outbox');
        assert.equal(event.type, 'appointment.rescheduled.v1');
        assert.equal(event.occurredAt.getTime(), dbNow.getTime());
        assert.ok(validEvent(outboxEnvelope(event)), JSON.stringify(validEvent.errors));
      },
      appendAudit: async () => writes.push('audit'),
    };
    const lifecycle = new BookingLifecycleService({
      // The preliminary application clock is before the cutoff in both vectors.
      clock: { now: () => new Date(startAt.getTime() - 3 * 3600000) },
      catalog: {
        publishedDay: (...args) => {
          assert.equal(inTransaction, false);
          return mock.catalog.publishedDay(...args);
        },
      },
      workforce: {
        publishedDay: (...args) => {
          assert.equal(inTransaction, false);
          return mock.workforce.publishedDay(...args);
        },
      },
      identity: mock.identity,
      store: {
        storedOutcome: async () => null,
        appointment: async () => original,
        transaction: async (_scope, work) => {
          inTransaction = true;
          try {
            return await work(tx);
          } finally {
            inTransaction = false;
          }
        },
      },
    });
    const result = lifecycle.reschedule(
      actor,
      original.id,
      {
        date,
        startAt: vnTime(date, '13:00'),
        items: visit(MOCK.services.massage),
        reason: 'Khách đổi giờ',
      },
      { key: randomUUID(), requestId: randomUUID() },
      (appointment) => appointment,
    );
    if (expectedStatus === 403) {
      await assert.rejects(
        result,
        (error) =>
          error instanceof BookingError &&
          error.status === 403 &&
          error.code === 'CANCELLATION_WINDOW_CLOSED',
      );
      assert.deepEqual(
        writes,
        [],
        'sau khi khóa thấy cận giờ thì không nhả chỗ hoặc ghi nghiệp vụ',
      );
      assert.equal(saved, undefined);
    } else {
      assert.equal((await result).status, 200);
      assert.equal(saved.startAt.toISOString(), new Date(vnTime(date, '13:00')).toISOString());
      assert.ok(
        writes.includes('release') && writes.includes('occupancy') && writes.includes('outbox'),
      );
    }
  });
}

test('a suspended tenant keeps customer own history readable and rejects a new reschedule', async (t) => {
  const { ids, call, create, tenant } = await fixture(t);
  const appointment = await create('10:00');
  const before = await state(appointment.id);
  tenant.status = 'SUSPENDED';
  const own = `/me/appointments/${appointment.id}`;
  const detail = await call('GET', own, undefined, ids.customerUser);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.deepEqual(detail.body, appointment);
  const history = await call('GET', '/me/appointments', undefined, ids.customerUser);
  assert.equal(history.status, 200, JSON.stringify(history.body));
  assert.deepEqual(
    history.body.items.map((item) => item.id),
    [appointment.id],
  );
  error(
    await call(
      'PUT',
      own,
      {
        date: D1,
        startAt: at(D1, '13:00'),
        items: visit(ids.service),
        reason: 'Thử đổi khi spa ngừng nhận',
      },
      ids.customerUser,
    ),
    403,
    'TENANT_SUSPENDED',
  );
  assert.deepEqual(await state(appointment.id), before);
});

test('staff ownership uses profile userId and permits dispatched items beyond the home branch', async (t) => {
  const { ids, call, path, create } = await fixture(t, { dispatch: true });
  assert.notEqual(ids.staff, ids.staffUser, 'profile ID không phải user ID trong JWT');
  const unrelated = await create('10:00', D, [{ serviceId: ids.service, staffId: ids.otherStaff }]);
  const dispatched = await call(
    'POST',
    `/branches/${ids.otherBranch}/appointments`,
    {
      customerId: ids.customer,
      customerPhone: '0922000001',
      date: D,
      startAt: at(D, '14:00'),
      items: [{ serviceId: ids.service, staffId: ids.staff }],
    },
    ids.otherRc,
  );
  assert.equal(dispatched.status, 201, JSON.stringify(dispatched.body));
  const appointment = dispatched.body;
  const checkedIn = await call(
    'POST',
    path(appointment.id, '/check-in', ids.otherBranch),
    undefined,
    ids.otherRc,
  );
  assert.equal(checkedIn.status, 200, JSON.stringify(checkedIn.body));
  const assigned = await call(
    'GET',
    `/me/appointment-items?from=${D}&to=${D1}`,
    undefined,
    ids.staffUser,
  );
  assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
  assert.deepEqual(
    assigned.body.items.map((item) => [item.id, item.branchId]),
    [[appointment.items[0].id, ids.otherBranch]],
  );
  error(
    await call(
      'PATCH',
      `/me/appointment-items/${unrelated.items[0].id}/status`,
      { status: 'IN_PROGRESS' },
      ids.staffUser,
    ),
    404,
    'NOT_FOUND',
  );
  const started = await call(
    'PATCH',
    `/me/appointment-items/${appointment.items[0].id}/status`,
    { status: 'IN_PROGRESS' },
    ids.staffUser,
  );
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const completed = await call(
    'PATCH',
    `/me/appointment-items/${appointment.items[0].id}/status`,
    { status: 'DONE' },
    ids.staffUser,
  );
  assert.equal(completed.status, 200, JSON.stringify(completed.body));
  const emitted = await events(appointment.items[0].id, 'appointment.item-completed.v1');
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].payload.actorId, ids.staffUser);
  assert.equal(emitted[0].payload.item.staffId, ids.staff);
  assert.equal(emitted[0].payload.branchId, ids.otherBranch);
});

test('reschedule rolls back a taken slot and keeps item IDs/price/service rate; new staff rate follows the new published day', async (t) => {
  const { ids, call, path, create } = await fixture(t);
  const old = await create('10:00');
  await create('13:00', D1);
  const before = await state(old.id);
  const moved = {
    date: D1,
    startAt: at(D1, '13:00'),
    items: visit(ids.service),
    reason: 'Khách đổi giờ',
  };
  error(await call('PUT', path(old.id), moved), 409, 'SLOT_TAKEN');
  assert.deepEqual(
    await state(old.id),
    before,
    'conflict phải giữ nguyên lịch, chỗ, history và outbox cũ',
  );
  error(
    await call('PUT', path(old.id), { ...moved, items: visit(ids.service, ids.facial) }),
    400,
    'VALIDATION_ERROR',
  );
  const changed = await call('PUT', path(old.id), {
    ...moved,
    startAt: at(D1, '15:00'),
    items: [{ serviceId: ids.service, staffId: ids.otherStaff }],
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assertContract('booking', 'Appointment', changed.body);
  assert.equal(changed.body.items[0].id, old.items[0].id);
  assert.equal(changed.body.items[0].unitPrice, 500000);
  assert.equal(changed.body.items[0].serviceName, old.items[0].serviceName);
  assert.equal(changed.body.items[0].staffId, ids.otherStaff);
  assert.deepEqual(old.items[0].resourceIds, [ids.room]);
  assert.deepEqual(changed.body.items[0].resourceIds, [ids.newRoom]);
  assert.equal(changed.body.version, old.version + 1);
  const [item] = await q(
    'SELECT service_commission_rate,staff_commission_rate FROM appointment_item WHERE id=$1',
    [old.items[0].id],
  );
  assert.deepEqual(
    [Number(item.service_commission_rate), Number(item.staff_commission_rate)],
    [0.05, 0.25],
  );
  const emitted = await events(old.id, 'appointment.rescheduled.v1');
  assert.equal(emitted.length, 1);
  assert.deepEqual(emitted[0].destinations, ['notification']);
  assert.equal(emitted[0].payload.appointment.items[0].unitPrice, 500000);
  const reloaded = await call('GET', path(old.id));
  assert.deepEqual(reloaded.body, changed.body, 'response/event và lịch lưu phải cùng snapshot');
  const resources = await q(
    `SELECT resource_id FROM appointment_item_resource WHERE appointment_item_id=$1`,
    [old.items[0].id],
  );
  assert.deepEqual(
    resources.map((row) => row.resource_id),
    [ids.newRoom],
  );
  const activeResource = await q(
    `SELECT subject_id FROM occupancy WHERE item_id=$1 AND kind='RESOURCE' AND released_at IS NULL`,
    [old.items[0].id],
  );
  assert.deepEqual(
    activeResource.map((row) => row.subject_id),
    [ids.newRoom],
  );
  const history = await call('GET', path(old.id, '/history'));
  assert.equal(history.status, 200);
  assert.equal(history.body.total, 2);
  history.body.items.forEach((item) => assertContract('booking', 'History', item));
  assert.ok(history.body.items.some((item) => item.reason === 'Khách đổi giờ'));
});

test('outbox insertion failure rolls back a reschedule after releasing old occupancy', async (t) => {
  const { ids, call, path, create } = await fixture(t);
  const old = await create('10:00');
  const before = await state(old.id);
  // Failure injection chỉ trong DB dùng một lần, một tenant riêng của test này.
  await q(`CREATE FUNCTION lifecycle_fail_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.tenant_id='${ids.tenant}'::uuid AND NEW.event_type='appointment.rescheduled.v1'
    THEN RAISE EXCEPTION 'injected outbox failure'; END IF; RETURN NEW; END $$`);
  await q(`CREATE TRIGGER lifecycle_fail_outbox BEFORE INSERT ON outbox_event
    FOR EACH ROW EXECUTE FUNCTION lifecycle_fail_outbox()`);
  try {
    error(
      await call('PUT', path(old.id), {
        date: D1,
        startAt: at(D1, '14:00'),
        items: visit(ids.service),
        reason: 'Lỗi ghi outbox',
      }),
      503,
      'DEPENDENCY_UNAVAILABLE',
    );
    assert.deepEqual(
      await state(old.id),
      before,
      'business + occupancy + history không được commit thiếu outbox',
    );
  } finally {
    await q('DROP TRIGGER lifecycle_fail_outbox ON outbox_event');
    await q('DROP FUNCTION lifecycle_fail_outbox()');
  }
});

test('check-in/item ownership, concurrent DONE emits once, checkout202 and completed event commit atomically', async (t) => {
  const { ids, call, path, create } = await fixture(t);
  const old = await create('10:00', D, [
    { serviceId: ids.service, staffId: ids.staff },
    { serviceId: ids.facial, staffId: ids.otherStaff },
  ]);
  error(await call('POST', path(old.id, '/check-out')), 409, 'APPOINTMENT_INVALID_TRANSITION');
  assert.equal((await call('POST', path(old.id, '/check-in'))).body.status, 'IN_PROGRESS');
  error(await call('POST', path(old.id, '/check-out')), 409, 'ITEMS_NOT_DONE');
  error(
    await call(
      'PATCH',
      `/me/appointment-items/${old.items[0].id}/status`,
      { status: 'IN_PROGRESS' },
      ids.otherStaffUser,
    ),
    404,
    'NOT_FOUND',
  );
  const assigned = await call(
    'GET',
    `/me/appointment-items?from=${D}&to=${D1}`,
    undefined,
    ids.staffUser,
  );
  assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
  assert.deepEqual(
    assigned.body.items.map((item) => item.id),
    [old.items[0].id],
  );
  assigned.body.items.forEach((item) => assertContract('booking', 'AssignedAppointmentItem', item));
  const itemPath = `/me/appointment-items/${old.items[0].id}/status`;
  assert.equal(
    (await call('PATCH', itemPath, { status: 'IN_PROGRESS' }, ids.staffUser)).status,
    200,
  );
  const keys = [randomUUID(), randomUUID()];
  const done = await Promise.all(
    keys.map((key) => call('PATCH', itemPath, { status: 'DONE' }, ids.staffUser, key)),
  );
  assert.deepEqual(done.map((result) => result.status).sort(), [200, 409]);
  error(
    done.find((result) => result.status === 409),
    409,
    'APPOINTMENT_INVALID_TRANSITION',
  );
  const winner = done.findIndex((result) => result.status === 200);
  assert.deepEqual(
    await call('PATCH', itemPath, { status: 'DONE' }, ids.staffUser, keys[winner]),
    done[winner],
  );
  const itemEvents = await events(old.items[0].id, 'appointment.item-completed.v1');
  assert.equal(itemEvents.length, 1);
  assert.deepEqual(itemEvents[0].destinations, ['workforce']);
  assert.equal(itemEvents[0].payload.item.staffCommissionRate, 0.1);
  assert.equal(itemEvents[0].payload.actorId, ids.staffUser);
  const otherPath = path(old.id, `/items/${old.items[1].id}/status`);
  assert.equal((await call('PATCH', otherPath, { status: 'IN_PROGRESS' })).status, 200);
  assert.equal((await call('PATCH', otherPath, { status: 'DONE' })).status, 200);
  const checkoutKeys = [randomUUID(), randomUUID()];
  const checkout = await Promise.all(
    checkoutKeys.map((key) => call('POST', path(old.id, '/check-out'), undefined, ids.rc, key)),
  );
  assert.deepEqual(checkout.map((result) => result.status).sort(), [202, 409]);
  const accepted = checkout.findIndex((result) => result.status === 202);
  assertContract('booking', 'CheckoutResult', checkout[accepted].body);
  assert.equal(checkout[accepted].body.appointment.status, 'COMPLETED');
  assert.equal(checkout[accepted].body.invoiceStatus, 'PROCESSING');
  assert.equal(
    checkout[accepted].body.pollUrl,
    `/api/payment/branches/${ids.branch}/invoices?appointmentId=${old.id}`,
  );
  assert.deepEqual(
    await call('POST', path(old.id, '/check-out'), undefined, ids.rc, checkoutKeys[accepted]),
    checkout[accepted],
  );
  const completed = await events(old.id, 'appointment.completed.v1');
  assert.equal(completed.length, 1);
  assert.deepEqual([...completed[0].destinations].sort(), ['notification', 'payment']);
  assert.equal(completed[0].payload.appointment.status, 'COMPLETED');
  assert.equal(
    completed[0].payload.appointment.items.filter((item) => item.status === 'DONE').length,
    2,
  );
  assert.equal(completed[0].aggregate_version, checkout[accepted].body.appointment.version);
  const history = await call('GET', path(old.id, '/history'));
  assert.equal(
    history.body.total,
    3,
    'item mutation không tạo cạnh state machine giả trong history',
  );
});

test('customer ownership is independent of phone; cancel has CUSTOMER cause and releases every occupancy row', async (t) => {
  const { ids, call, path, create } = await fixture(t);
  const appointment = await create('10:00', D, visit(ids.service, ids.facial));
  const mine = `/me/appointments/${appointment.id}`;
  error(await call('GET', mine, undefined, ids.otherCustomerUser), 404, 'NOT_FOUND');
  error(
    await call('GET', `${mine}/cancellation-preview`, undefined, ids.otherCustomerUser),
    404,
    'NOT_FOUND',
  );
  error(
    await call('POST', `${mine}/cancel`, { reason: 'Không phải lịch mình' }, ids.otherCustomerUser),
    404,
    'NOT_FOUND',
  );
  const preview = await call('GET', `${mine}/cancellation-preview`, undefined, ids.customerUser);
  assert.equal(preview.status, 200);
  assertContract('booking', 'CancellationPreview', preview.body);
  assert.deepEqual(
    [preview.body.canSelfCancel, preview.body.feeAmount, preview.body.refundAmount],
    [true, 0, 0],
  );
  error(
    await call(
      'POST',
      `${mine}/cancel`,
      { reason: 'Khách hủy', cause: 'BRANCH' },
      ids.customerUser,
    ),
    400,
    'VALIDATION_ERROR',
  );
  const cancelled = await call('POST', `${mine}/cancel`, { reason: 'Khách hủy' }, ids.customerUser);
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal(cancelled.body.status, 'CANCELLED');
  assert.ok(cancelled.body.items.every((item) => item.status === 'CANCELLED'));
  const occupancy = await q(`SELECT released_at FROM occupancy WHERE item_id=ANY($1::uuid[])`, [
    appointment.items.map((item) => item.id),
  ]);
  assert.equal(occupancy.length, 4, 'mỗi item có một KTV và một phòng');
  assert.ok(occupancy.every((row) => row.released_at));
  const emitted = await events(appointment.id, 'appointment.cancelled.v1');
  assert.equal(emitted.length, 1);
  assert.deepEqual(
    [emitted[0].payload.cause, emitted[0].payload.reason],
    ['CUSTOMER', 'Khách hủy'],
  );
  error(
    await call('POST', path(appointment.id, '/check-in')),
    409,
    'APPOINTMENT_INVALID_TRANSITION',
  );
});

test('no-show only after start, terminalizes items and releases all staff/resource occupancy', async (t) => {
  const { ids, call, path, create } = await fixture(t);
  const appointment = await create('10:00', D, visit(ids.service, ids.facial));
  error(
    await call('POST', path(appointment.id, '/no-show')),
    409,
    'APPOINTMENT_INVALID_TRANSITION',
  );
  // Mô phỏng thời gian đã trôi trên fixture CONFIRMED của riêng test, không sửa ngày DB dùng chung.
  await q(
    `UPDATE appointment SET start_at=start_at-interval '7 days',end_at=end_at-interval '7 days' WHERE id=$1`,
    [appointment.id],
  );
  await q(
    `UPDATE appointment_item SET start_at=start_at-interval '7 days',end_at=end_at-interval '7 days' WHERE appointment_id=$1`,
    [appointment.id],
  );
  await q(
    `UPDATE occupancy SET start_at=start_at-interval '7 days',end_at=end_at-interval '7 days'
    WHERE item_id=ANY($1::uuid[])`,
    [appointment.items.map((item) => item.id)],
  );
  const result = await call('POST', path(appointment.id, '/no-show'));
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.status, 'NO_SHOW');
  assert.ok(result.body.items.every((item) => item.status === 'CANCELLED'));
  const occupancy = await q(`SELECT released_at FROM occupancy WHERE item_id=ANY($1::uuid[])`, [
    appointment.items.map((item) => item.id),
  ]);
  assert.equal(occupancy.length, 4);
  assert.ok(occupancy.every((row) => row.released_at));
  const emitted = await events(appointment.id, 'appointment.cancelled.v1');
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].payload.appointment.status, 'NO_SHOW');
  assert.deepEqual(
    [emitted[0].payload.cause, emitted[0].payload.reason],
    ['CUSTOMER', 'Khách không đến'],
  );
  error(
    await call('POST', path(appointment.id, '/check-in')),
    409,
    'APPOINTMENT_INVALID_TRANSITION',
  );
});

test('ADR14 search: branch snapshots by name, local exact phone first, global duplicate profiles remain paginated and minimal', async (t) => {
  const { ids, call, path, create, identity } = await fixture(t);
  const appointment = await create('10:00');
  const search = (query) => call('GET', `/branches/${ids.branch}/customers?${query}`);
  const searches = () =>
    identity.calls.filter((entry) => entry.operation === 'searchCustomers').length;
  const initial = searches();
  const named = await search(`q=${encodeURIComponent('Nguyễn')}`);
  assert.equal(named.status, 200, JSON.stringify(named.body));
  assert.equal(named.body.total, 1);
  assert.deepEqual(named.body.items, [
    { id: ids.customer, fullName: 'Nguyễn Khách Local', phone: '0922000001', email: null },
  ]);
  assert.equal(searches(), initial, 'tên không gọi identity global');
  const local = await search('q=0922000001');
  assert.equal(local.body.total, 1);
  assert.equal(searches(), initial);
  const beyond = await search('q=0922000001&page=2&pageSize=1');
  assert.deepEqual([beyond.body.items, beyond.body.total], [[], 1]);
  assert.equal(
    searches(),
    initial,
    'local match có tồn tại thì page rỗng cũng không fallback global',
  );
  // A later appointment can have a newer name/phone; historical branch snapshots still match.
  const originalCustomer = identity.customer.bind(identity);
  identity.customer = async (customerId, scope, context) => {
    if (customerId !== ids.customer) return originalCustomer(customerId, scope, context);
    assert.equal(scope.phone, '0922000009');
    return { id: ids.customer, fullName: 'Tên Mới', phone: '0922000009', email: null };
  };
  await create('12:00', D, visit(ids.service), { customerPhone: '0922000009' });
  const historicalPhone = await search('q=0922000001');
  const historicalName = await search(`q=${encodeURIComponent('Nguyễn')}`);
  assert.deepEqual(historicalPhone.body.items, named.body.items);
  assert.deepEqual(historicalName.body.items, named.body.items);
  assert.equal(searches(), initial, 'snapshot cũ khớp vẫn là local match, không fallback identity');
  const global = await search('q=0922000003&pageSize=1');
  assert.equal(global.status, 200, JSON.stringify(global.body));
  assert.deepEqual([global.body.total, global.body.items.length], [2, 1]);
  const next = await search('q=0922000003&pageSize=1&page=2');
  assert.deepEqual([next.body.total, next.body.items.length], [2, 1]);
  assert.notEqual(global.body.items[0].id, next.body.items[0].id);
  for (const customer of [...global.body.items, ...next.body.items]) {
    assertContract('booking', 'Customer', customer);
    assert.deepEqual(Object.keys(customer).sort(), ['email', 'fullName', 'id', 'phone']);
    assert.equal(customer.email, null);
  }
  const beforeNameMiss = searches();
  assert.equal((await search(`q=${encodeURIComponent('Hồ Sơ Trùng')}`)).body.total, 0);
  assert.equal(searches(), beforeNameMiss);
  error(await search('q=0922'), 400, 'VALIDATION_ERROR');
  error(
    await call('GET', `/branches/${ids.branch}/customers?q=0922000003`, undefined, ids.otherRc),
    403,
    'FORBIDDEN',
  );
  error(
    await call('GET', path(appointment.id, '/history'), undefined, ids.otherRc),
    403,
    'FORBIDDEN',
  );
  error(
    await call('GET', path(appointment.id, '/history', ids.otherBranch), undefined, ids.otherRc),
    404,
    'NOT_FOUND',
  );
  error(await call('GET', path(appointment.id), undefined, ids.owner), 403, 'FORBIDDEN');
});
