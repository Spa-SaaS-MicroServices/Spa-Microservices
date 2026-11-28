// Issue #26 / T-M4-D5. PostgreSQL thật, runtime booking_app NOBYPASSRLS.
// Suite riêng: mọi tenant/fixture có UUID ngẫu nhiên; không dùng dữ liệu demo/shared.
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { databaseOptions } = require('../dist/infrastructure/database/config');
const { setDbContext } = require('../dist/infrastructure/database/occupancy-store');
const { TypeormBookingStore } = require('../dist/infrastructure/database/booking-store');
const { BookingService } = require('../dist/application/booking-service');
const { BookingError } = require('../dist/domain/errors');
const { toAppointmentDto, toHoldDto } = require('../dist/presentation/dtos');
const {
  InMemoryCatalogPlanning,
  InMemoryWorkforcePlanning,
  InMemoryIdentity,
} = require('../dist/infrastructure/mock/dependencies');
const { mockCalendar, vnTime } = require('../dist/infrastructure/mock/fixtures');

if (!/^booking_[a-z0-9_]+_test$/.test(process.env.DB_NAME ?? ''))
  throw new Error('D5 integration chỉ chạy trên booking_*_test');

const { d: D, d1: D1 } = mockCalendar(new Date());
const at = (date, time) => vnTime(date, time);
const meta = () => ({ key: `d5-${randomUUID()}`, requestId: randomUUID() });
const visit = (serviceId) => [{ serviceId }];
let runtime;
let inspect;
let store;
test.before(async () => {
  runtime = new DataSource(databaseOptions('runtime'));
  inspect = new DataSource({
    ...databaseOptions('runtime'),
    username: process.env.DB_INSPECT_USER,
    password: process.env.DB_INSPECT_PASSWORD,
  });
  await Promise.all([runtime.initialize(), inspect.initialize()]);
  store = new TypeormBookingStore(runtime);
});
test.after(async () => {
  if (runtime?.isInitialized) await runtime.destroy();
  if (inspect?.isInitialized) await inspect.destroy();
});
const q = (sql, args = []) => inspect.query(sql, args);

function fixture(bottleneck = 'room') {
  const ids = Object.fromEntries(
    [
      'tenant',
      'branch',
      'otherBranch',
      'fullService',
      'partialService',
      'roomType',
      'bedType',
      'deviceType',
      'room1',
      'room2',
      'bed',
      'device',
      'staff',
      'otherStaff',
      'staffUser',
      'otherStaffUser',
      'customer',
      'otherCustomer',
      'customerUser',
      'otherCustomerUser',
      'rc',
    ].map((name) => [name, randomUUID()]),
  );
  const tenant = {
    id: ids.tenant,
    name: 'Spa D5',
    subdomain: `d5-${ids.tenant}`,
    status: 'ACTIVE',
    taxRate: 0.08,
    cancelWindowHours: 2,
  };
  const fullRequirements = [
    { resourceTypeId: ids.roomType, quantity: 2 },
    { resourceTypeId: ids.bedType, quantity: 1 },
    { resourceTypeId: ids.deviceType, quantity: 1 },
  ];
  const type = { room: ids.roomType, bed: ids.bedType, device: ids.deviceType };
  const branchTenant = new Map([
    [ids.branch, ids.tenant],
    [ids.otherBranch, ids.tenant],
  ]);
  const catalogs = [];
  const workforces = [];
  for (const branchId of branchTenant.keys()) {
    for (const date of [D, D1]) {
      const full = {
        id: ids.fullService,
        name: 'Liệu trình dùng bốn tài nguyên',
        durationMinutes: 60,
        unitPrice: date === D ? 500000 : 900000,
        commissionRate: date === D ? 0.05 : 0.3,
        requirements: fullRequirements,
      };
      const partial = {
        id: ids.partialService,
        name: 'Liệu trình tranh riêng một loại tài nguyên',
        durationMinutes: 60,
        unitPrice: 200000,
        commissionRate: null,
        requirements:
          bottleneck === 'staff' ? [] : [{ resourceTypeId: type[bottleneck], quantity: 1 }],
      };
      const resourceIds = [ids.room1, ids.room2, ids.bed, ids.device];
      catalogs.push({
        tenantId: ids.tenant,
        branchId,
        date,
        revision: 1,
        openAt: at(date, '09:00'),
        closeAt: at(date, '18:00'),
        services: [full, partial],
        resources: resourceIds.map((id, index) => ({
          id: branchId === ids.branch ? id : randomUUID(),
          tenantId: ids.tenant,
          branchId,
          typeId: [ids.roomType, ids.roomType, ids.bedType, ids.deviceType][index],
          name: `Tài nguyên ${index + 1}`,
          status: 'AVAILABLE',
          isActive: true,
        })),
      });
      const staff = (id, userId, serviceIds) => ({
        id,
        userId,
        fullName: 'KTV D5',
        serviceIds,
        commissionRate: date === D ? 0 : 0.2,
        shifts: [{ startAt: at(date, '09:00'), endAt: at(date, '18:00') }],
      });
      workforces.push({
        tenantId: ids.tenant,
        branchId,
        date,
        revision: 1,
        staff:
          bottleneck === 'staff'
            ? [staff(ids.staff, ids.staffUser, [ids.fullService, ids.partialService])]
            : [
                staff(ids.staff, ids.staffUser, [ids.fullService]),
                staff(ids.otherStaff, ids.otherStaffUser, [ids.partialService]),
              ],
      });
    }
  }
  const customers = [
    { id: ids.customer, fullName: 'Khách một', phone: '0933000001', email: 'd5-one@example.com' },
    { id: ids.otherCustomer, fullName: 'Khách hai', phone: '0933000002', email: null },
  ];
  const catalog = new InMemoryCatalogPlanning(catalogs, branchTenant);
  const workforce = new InMemoryWorkforcePlanning(workforces, branchTenant);
  const identity = new InMemoryIdentity([tenant], [], customers, branchTenant);
  const service = new BookingService({
    store,
    catalog,
    workforce,
    identity,
    access: null,
    clock: { now: () => new Date() },
  });
  const customer = (id, customerId) => ({
    id,
    role: 'CUSTOMER',
    tenantId: null,
    branchId: null,
    customerId,
    tenant: null,
    bearerToken: 'd5.test.customer',
  });
  const c1 = customer(ids.customerUser, ids.customer);
  const c2 = customer(ids.otherCustomerUser, ids.otherCustomer);
  const rc = (branchId = ids.branch) => ({
    id: ids.rc,
    role: 'RECEPTIONIST',
    tenantId: ids.tenant,
    branchId,
    customerId: null,
    tenant,
    bearerToken: 'd5.test.receptionist',
  });
  const input = (serviceId = ids.fullService, time = '10:00', branchId = ids.branch, date = D) => ({
    tenantId: ids.tenant,
    branchId,
    date,
    startAt: at(date, time),
    items: visit(serviceId),
  });
  const hold = (actor = c1, value = input()) => service.createHold(actor, value, meta(), toHoldDto);
  const reserve = (value = input(), actor = rc(value.branchId)) =>
    service.frontDeskBook(
      actor,
      value.branchId,
      {
        customerId: ids.otherCustomer,
        customerPhone: '0933000002',
        date: value.date,
        startAt: value.startAt,
        items: value.items,
      },
      meta(),
      toAppointmentDto,
    );
  return { ids, tenant, catalog, workforce, service, c1, c2, rc, input, hold, reserve };
}

async function taken(promise) {
  try {
    const result = await promise;
    return { outcome: 'WON', result };
  } catch (error) {
    assert.ok(error instanceof BookingError, error?.stack);
    assert.deepEqual([error.status, error.code], [409, 'SLOT_TAKEN']);
    return { outcome: 'TAKEN' };
  }
}

test('D5 IT04/05: 100 pairs isolate room quantity, second/third resource types and staff across branches', async () => {
  const kinds = ['room', 'bed', 'device', 'staff'];
  const fixtures = Array.from({ length: 100 }, (_, round) => fixture(kinds[round % kinds.length]));
  const results = await Promise.all(
    fixtures.map(async (f, round) => {
      const { ids } = f;
      const branch = kinds[round % kinds.length] === 'staff' ? ids.otherBranch : ids.branch;
      const competing = f.input(ids.partialService, '10:00', branch);
      // Alternate by groups, so every bottleneck is tested against both online and counter writes.
      const counter = Math.floor(round / kinds.length) % 2 === 1;
      const outcome = await Promise.all([
        taken(f.hold()),
        taken(counter ? f.reserve(competing) : f.hold(f.c2, competing)),
      ]);
      assert.deepEqual(
        outcome.map((r) => r.outcome).sort(),
        ['TAKEN', 'WON'],
        `round ${round}: ${kinds[round % kinds.length]}, counter=${counter}`,
      );
      const [winner] = outcome.filter((r) => r.outcome === 'WON');
      if (winner.result.body.expiresAt) {
        const actor = outcome[0].outcome === 'WON' ? f.c1 : f.c2;
        await f.service.bookHold(
          actor,
          { holdId: winner.result.body.id },
          meta(),
          toAppointmentDto,
        );
      }
      const [counts] = await q(
        `SELECT (SELECT count(*)::int FROM appointment WHERE tenant_id=$1) AS appointments,
        (SELECT count(*)::int FROM outbox_event WHERE tenant_id=$1) AS events,
        (SELECT count(*)::int FROM appointment_status_history WHERE tenant_id=$1) AS history`,
        [ids.tenant],
      );
      assert.deepEqual(counts, { appointments: 1, events: 1, history: 1 });
      const overlaps = await q(
        `SELECT a.id FROM occupancy a JOIN occupancy b ON a.id < b.id
       AND a.tenant_id=b.tenant_id AND a.kind=b.kind AND a.subject_id=b.subject_id
       AND tstzrange(a.start_at,a.end_at,'[)') && tstzrange(b.start_at,b.end_at,'[)')
       WHERE a.tenant_id=$1 AND a.released_at IS NULL AND b.released_at IS NULL`,
        [ids.tenant],
      );
      assert.equal(overlaps.length, 0, `round ${round}: no overlapping surviving occupancy`);
      return outcome;
    }),
  );
  assert.equal(results.length, 100);
});

test('D5 IT05: every resource and staff row is protected by EXCLUDE under the runtime role; adjacent visits work', async () => {
  const f = fixture();
  const held = await f.hold();
  assert.equal(
    held.body.items[0].resourceIds.length,
    4,
    'quantity=2 plus two other resource types',
  );
  const subjects = await q(
    `SELECT kind,subject_id FROM occupancy WHERE hold_id=$1 ORDER BY kind,subject_id`,
    [held.body.id],
  );
  assert.equal(subjects.length, 5);
  for (const row of subjects) {
    await assert.rejects(
      runtime.transaction(async (manager) => {
        await setDbContext(manager, {
          tenantId: f.ids.tenant,
          userId: f.ids.rc,
          role: 'RECEPTIONIST',
          customerId: null,
        });
        // Deliberately bypass planner/advisory locks: the DB must independently reject each subject.
        await manager.query(
          `INSERT INTO occupancy (tenant_id,kind,subject_id,branch_id,start_at,end_at,hold_id,expires_at)
           SELECT tenant_id,kind,subject_id,branch_id,start_at,end_at,hold_id,expires_at
           FROM occupancy WHERE hold_id=$1 AND kind=$2 AND subject_id=$3`,
          [held.body.id, row.kind, row.subject_id],
        );
      }),
      (error) =>
        error.driverError?.code === '23P01' &&
        error.driverError?.constraint === 'occupancy_no_overlap',
      `${row.kind} ${row.subject_id}`,
    );
  }
  assert.equal((await f.hold(f.c2, f.input(f.ids.fullService, '11:00'))).status, 201);
});

async function expire(holdId) {
  // Inspector may age a fixture; every business write still uses booking_app.
  await q(
    `UPDATE slot_hold SET created_at=now()-interval '11 minutes', expires_at=now()-interval '1 minute' WHERE id=$1`,
    [holdId],
  );
  await q(`UPDATE occupancy SET expires_at=now()-interval '1 minute' WHERE hold_id=$1`, [holdId]);
}

test('D5 IT04: stale holds release all four resources without cleanup; counter booking takes the same slot', async () => {
  const f = fixture();
  const stale = await f.hold();
  await expire(stale.body.id);
  const before = await q(`SELECT released_at FROM occupancy WHERE hold_id=$1`, [stale.body.id]);
  assert.ok(before.length === 5 && before.every((row) => row.released_at === null));
  const slots = await f.service.availableSlots(
    f.ids.tenant,
    f.ids.branch,
    D,
    visit(f.ids.fullService),
    randomUUID(),
  );
  assert.ok(slots.some((slot) => slot.startAt.getTime() === new Date(at(D, '10:00')).getTime()));
  const booked = await f.reserve();
  assert.equal(booked.status, 201);
  const expiredRows = await q(`SELECT released_at FROM occupancy WHERE hold_id=$1`, [
    stale.body.id,
  ]);
  assert.ok(expiredRows.length === 5 && expiredRows.every((row) => row.released_at));
  const active = await q(
    `SELECT kind,subject_id FROM occupancy WHERE tenant_id=$1 AND released_at IS NULL`,
    [f.ids.tenant],
  );
  assert.equal(active.length, 5);
  await assert.rejects(
    f.service.bookHold(f.c1, { holdId: stale.body.id }, meta(), toAppointmentDto),
    (error) => error.status === 409 && error.code === 'SLOT_HOLD_EXPIRED',
  );
});

test('D5 snapshot: hold and confirmation keep published price, zero staff rate and service rate despite newer-day masters', async () => {
  const f = fixture();
  const held = await f.hold();
  // Newer published days carry a different price/rate. Confirmation must use the held day.
  const nextDay = await f.hold(f.c2, f.input(f.ids.fullService, '10:00', f.ids.branch, D1));
  assert.equal(nextDay.body.items[0].unitPrice, 900000);
  const booked = await f.service.bookHold(f.c1, { holdId: held.body.id }, meta(), toAppointmentDto);
  const [stored] = await q(
    `SELECT unit_price,service_commission_rate,staff_commission_rate FROM appointment_item WHERE id=$1`,
    [booked.body.items[0].id],
  );
  assert.deepEqual(
    [
      Number(stored.unit_price),
      Number(stored.service_commission_rate),
      Number(stored.staff_commission_rate),
    ],
    [500000, 0.05, 0],
  );
  const [event] = await q(`SELECT payload FROM outbox_event WHERE aggregate_id=$1`, [
    booked.body.id,
  ]);
  const item = event.payload.appointment.items[0];
  assert.deepEqual(
    [item.unitPrice, item.serviceCommissionRate, item.staffCommissionRate],
    [500000, 0.05, 0],
  );
  assert.equal(JSON.stringify(booked.body).includes('CommissionRate'), false);
});
