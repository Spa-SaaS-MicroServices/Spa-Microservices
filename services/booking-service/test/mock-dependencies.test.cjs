// Mock catalog/workforce/identity: đúng schema contract 1.0.1, đúng fixture docs/04, đúng lỗi.
const test = require('node:test');
const assert = require('node:assert/strict');
const { assertContract, contract } = require('./contract-schemas.cjs');
const { BookingError } = require('../dist/domain/errors');
const {
  MOCK,
  MOCK_CUSTOMERS,
  MOCK_TENANTS,
  MOCK_USERS,
  mockCalendar,
  mockCatalogDays,
  mockStaffDays,
  vnTime,
} = require('../dist/infrastructure/mock/fixtures');
const { createMockDependencies } = require('../dist/infrastructure/mock/dependencies');

const NOW = new Date('2026-11-16T01:00:00Z');
const calendar = mockCalendar(NOW);
const ctx = { requestId: '74000000-0000-4000-8000-0000000000bb', bearerToken: 'jwt-of-actor' };
async function rejection(promise, status, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof BookingError, String(error));
    assert.deepEqual([error.status, error.code], [status, code]);
    return true;
  });
}

test('mock data conforms to catalog/workforce/identity OpenAPI 1.0.1 schemas', () => {
  for (const day of mockCatalogDays(calendar)) assertContract('catalog', 'CatalogPlanning', day);
  for (const day of mockStaffDays(calendar)) assertContract('workforce', 'StaffPlanning', day);
  for (const tenant of MOCK_TENANTS) assertContract('identity', 'Tenant', tenant);
  for (const user of MOCK_USERS) assertContract('identity', 'User', user);
  for (const customer of MOCK_CUSTOMERS) assertContract('identity', 'Customer', customer);
  // Negative: schema thật sự chặn field lạ/thiếu (additionalProperties=false).
  const [day] = mockCatalogDays(calendar);
  assert.equal(contract('catalog')('CatalogPlanning', { ...day, extra: true }).ok, false);
  assert.equal(
    contract('workforce')('StaffPlanning', { ...mockStaffDays(calendar)[0], staff: [{}] }).ok,
    false,
  );
});

test('fixture ids/values follow docs/04 and the catalog/identity seeds', () => {
  assert.deepEqual(
    [
      MOCK.tenants.a,
      MOCK.branches.a2,
      MOCK.customers.walkIn,
      MOCK.services.massage,
      MOCK.staff.dispatch,
      MOCK.resources.deviceA1,
      MOCK.users.staffDispatch,
    ],
    [
      '10000000-0000-4000-8000-000000000001',
      '20000000-0000-4000-8000-000000000002',
      '30000000-0000-4000-8000-000000000002',
      '40000000-0000-4000-8000-000000000001',
      '50000000-0000-4000-8000-000000000002',
      '60000000-0000-4000-8000-000000000002',
      '90000000-0000-4000-8000-000000000008',
    ],
  );
  assert.deepEqual(calendar, {
    today: '2026-11-16',
    d: '2026-11-17',
    d1: '2026-11-18',
    holiday: '2026-11-19',
    unpublished: '2026-11-20',
  });
  const days = mockCatalogDays(calendar);
  const a1 = days.find((day) => day.branchId === MOCK.branches.a1 && day.date === calendar.d);
  assert.deepEqual(
    [a1.openAt, a1.closeAt],
    [vnTime(calendar.d, '09:00'), vnTime(calendar.d, '18:00')],
  );
  assert.deepEqual([a1.openAt, a1.closeAt], ['2026-11-17T02:00:00Z', '2026-11-17T11:00:00Z']);
  assert.deepEqual(
    a1.services.map((service) => [service.id, service.durationMinutes, service.unitPrice]),
    [
      [MOCK.services.massage, 60, 500000],
      [MOCK.services.skinCare, 45, 300000],
    ],
  );
  // Một phòng dùng chung cho cả hai dịch vụ để kiểm tranh chấp tài nguyên.
  for (const service of a1.services)
    assert.ok(service.requirements.some((r) => r.resourceTypeId === MOCK.resourceTypes.room));
  assert.deepEqual(
    days.filter((day) => day.date === calendar.holiday).map((day) => [day.openAt, day.closeAt]),
    [
      [null, null],
      [null, null],
      [null, null],
    ],
  );
  assert.equal(
    days.some((day) => day.date === calendar.unpublished),
    false,
  );
  // KTV điều động: ca A1 sáng và A2 chiều không chồng nhau.
  const shifts = mockStaffDays(calendar)
    .filter((day) => day.date === calendar.d)
    .flatMap((day) =>
      day.staff.filter((s) => s.id === MOCK.staff.dispatch).flatMap((s) => s.shifts),
    );
  assert.deepEqual(shifts, [
    { startAt: vnTime(calendar.d, '09:00'), endAt: vnTime(calendar.d, '13:00') },
    { startAt: vnTime(calendar.d, '13:30'), endAt: vnTime(calendar.d, '18:00') },
  ]);
  assert.deepEqual(
    MOCK_TENANTS.map((tenant) => [tenant.status, tenant.taxRate, tenant.cancelWindowHours]),
    [
      ['ACTIVE', 0.08, 2],
      ['ACTIVE', 0.08, 2],
      ['SUSPENDED', 0.08, 2],
    ],
  );
  assert.equal(new Set(MOCK_CUSTOMERS.map((c) => c.phone)).size, 1, 'hai hồ sơ cùng SĐT');
});

test('fake planning ports: published immutable snapshot, 409 unpublished, 404 other tenant, 503 down', async () => {
  const deps = createMockDependencies(NOW);
  const scope = { tenantId: MOCK.tenants.a, branchId: MOCK.branches.a1, date: calendar.d };
  const day = await deps.catalog.publishedDay(scope, ctx);
  assert.ok(day.openAt instanceof Date);
  assert.equal(day.openAt.toISOString(), '2026-11-17T02:00:00.000Z');
  assert.ok(Object.isFrozen(day) && Object.isFrozen(day.services[0].requirements));
  const staff = await deps.workforce.publishedDay(scope, ctx);
  assert.ok(staff.staff[0].shifts[0].startAt instanceof Date);
  for (const port of [deps.catalog, deps.workforce]) {
    await rejection(
      port.publishedDay({ ...scope, date: calendar.unpublished }, ctx),
      409,
      'PLANNING_DAY_NOT_PUBLISHED',
    );
    await rejection(
      port.publishedDay({ ...scope, branchId: MOCK.branches.b1 }, ctx),
      404,
      'NOT_FOUND',
    );
    port.available = false;
    await rejection(port.publishedDay(scope, ctx), 503, 'DEPENDENCY_UNAVAILABLE');
    assert.deepEqual(port.calls.at(-1).context, ctx);
  }
});

test('fake identity: live tenant/access context, ADR14 exact-phone lookup and walk-in', async () => {
  const { identity } = createMockDependencies(NOW);
  assert.equal((await identity.tenant(MOCK.tenants.suspended, ctx)).status, 'SUSPENDED');
  await rejection(identity.tenant('74000000-0000-4000-8000-000000000999', ctx), 404, 'NOT_FOUND');
  const customerContext = await identity.accessContext(MOCK.users.customer, ctx);
  assert.deepEqual(
    [customerContext.user.role, customerContext.user.customerId, customerContext.tenant],
    ['CUSTOMER', MOCK.customers.registered, null],
  );
  const receptionist = await identity.accessContext(MOCK.users.receptionistA1, ctx);
  assert.deepEqual(
    [receptionist.user.branchId, receptionist.tenant.cancelWindowHours],
    [MOCK.branches.a1, 2],
  );
  await rejection(
    identity.accessContext('74000000-0000-4000-8000-000000000998', ctx),
    401,
    'UNAUTHENTICATED',
  );

  const counter = { tenantId: MOCK.tenants.a, branchId: MOCK.branches.a1 };
  const found = await identity.searchCustomers(
    { ...counter, phone: '0901234567', page: 1, pageSize: 20 },
    ctx,
  );
  assert.equal(found.total, 2, 'không tự chọn/gộp hồ sơ trùng SĐT');
  assert.ok(found.items.every((item) => item.email === null));
  assert.equal(
    (await identity.searchCustomers({ ...counter, phone: '0901234567', page: 2, pageSize: 1 }, ctx))
      .items[0].id,
    MOCK.customers.walkIn,
  );
  await rejection(
    identity.searchCustomers({ ...counter, phone: 'Nguyễn', page: 1, pageSize: 20 }, ctx),
    400,
    'VALIDATION_ERROR',
  );
  await rejection(
    identity.searchCustomers(
      {
        tenantId: MOCK.tenants.b,
        branchId: MOCK.branches.a1,
        phone: '0901234567',
        page: 1,
        pageSize: 20,
      },
      ctx,
    ),
    404,
    'NOT_FOUND',
  );

  const self = await identity.customer(MOCK.customers.registered, null, ctx);
  assert.equal(self.email, 'khach@example.com');
  const atCounter = await identity.customer(
    MOCK.customers.registered,
    { ...counter, phone: '0901234567' },
    ctx,
  );
  assert.equal(atCounter.email, null);
  await rejection(
    identity.customer(MOCK.customers.registered, { ...counter, phone: '0909999999' }, ctx),
    404,
    'NOT_FOUND',
  );

  const walkIn = await identity.createWalkIn(
    { fullName: ' Trần Bình ', phone: '0901 234 567' },
    'walkin-key-0001',
    ctx,
  );
  assert.deepEqual(
    [walkIn.fullName, walkIn.phone, walkIn.email],
    ['Trần Bình', '0901234567', null],
  );
  assert.deepEqual(
    await identity.createWalkIn(
      { fullName: 'Trần Bình', phone: '0901234567' },
      'walkin-key-0001',
      ctx,
    ),
    walkIn,
  );
  await rejection(
    identity.createWalkIn({ fullName: 'Người khác', phone: '0901234567' }, 'walkin-key-0001', ctx),
    409,
    'IDEMPOTENCY_CONFLICT',
  );
  const after = await identity.searchCustomers(
    { ...counter, phone: '0901234567', page: 1, pageSize: 20 },
    ctx,
  );
  assert.equal(after.total, 3, 'walk-in tạo hồ sơ mới, không gộp theo SĐT');
  for (const item of after.items) assertContract('identity', 'Customer', item);
});
