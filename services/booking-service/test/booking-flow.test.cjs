// Integration D2 (issue #23) trên PostgreSQL dùng một lần, runtime role booking_app (NOBYPASSRLS):
// slots → hold → confirm, đặt hộ, idempotency, TTL, nguyên tử khi consume, race 100 cặp và HTTP.
// Chạy sau integration.test.cjs qua `pnpm --filter @spa/booking-service test:integration`.
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHmac, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const Ajv = require('ajv');
const addFormats = require('ajv-formats');
const { DataSource } = require('typeorm');
const { databaseOptions } = require('../dist/infrastructure/database/config');
const { TypeormBookingStore } = require('../dist/infrastructure/database/booking-store');
const { BookingService } = require('../dist/application/booking-service');
const { BookingError } = require('../dist/domain/errors');
const { toIsoUtc } = require('../dist/domain/time');
const { toAppointmentDto, toHoldDto } = require('../dist/presentation/dtos');
const { createBookingApp } = require('../dist/presentation/app');
const {
  InMemoryCatalogPlanning,
  InMemoryWorkforcePlanning,
  InMemoryIdentity,
} = require('../dist/infrastructure/mock/dependencies');
const { mockCalendar, vnTime } = require('../dist/infrastructure/mock/fixtures');
const { assertContract } = require('./contract-schemas.cjs');

if (!/^booking_[a-z0-9_]+_test$/.test(process.env.DB_NAME ?? ''))
  throw new Error('Integration test chỉ chạy trên booking_*_test');

/** ID riêng của suite D2: tiền tố 741 (D1 dùng 74000000, payment 75, notification 76). */
const wid = (n) => `74100000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T = wid(1);
const S = wid(2);
const M = wid(11);
const SB = wid(12);
const SERVICE = { massage: wid(21), facial: wid(22) };
const TYPE = { room: wid(31), device: wid(32) };
const STAFF = { lan: wid(41), hoa: wid(42) };
const RES = { room: wid(51), device: wid(52) };
const CUS = { c1: wid(61), c2: wid(62), walkIn: wid(63) };
const USER = { u1: wid(71), u2: wid(72), rc: wid(73), bm: wid(74), rcSuspended: wid(75) };
const ROUNDS = 100;
const raceBranch = (i) => wid(1000 + i);
const raceStaff = (i, k) => wid(2000 + i * 2 + k);
const raceRoom = (i, k) => wid(4000 + i * 2 + k);
const VARIANTS = ['staff+resource', 'staff only', 'resource only'];

const calendar = mockCalendar(new Date());
const { d: D, d1: D1, holiday: HOLIDAY, unpublished: UNPUBLISHED } = calendar;
const at = (date, hhmm) => vnTime(date, hhmm);

const services = [
  {
    id: SERVICE.massage,
    name: 'Massage thư giãn 60 phút',
    durationMinutes: 60,
    unitPrice: 500000,
    commissionRate: 0.05,
    requirements: [{ resourceTypeId: TYPE.room, quantity: 1 }],
  },
  {
    id: SERVICE.facial,
    name: 'Chăm sóc da 45 phút',
    durationMinutes: 45,
    unitPrice: 300000,
    commissionRate: null,
    requirements: [
      { resourceTypeId: TYPE.room, quantity: 1 },
      { resourceTypeId: TYPE.device, quantity: 1 },
    ],
  },
];
const resource = (id, branchId, typeId, name) => ({
  id,
  tenantId: T,
  branchId,
  typeId,
  name,
  status: 'AVAILABLE',
  isActive: true,
});
const catalogDay = (branchId, date, resources, closed = false) => ({
  tenantId: T,
  branchId,
  date,
  revision: 1,
  openAt: closed ? null : at(date, '09:00'),
  closeAt: closed ? null : at(date, '18:00'),
  services,
  resources,
});
const person = (id, fullName, serviceIds, rate, date, from, to) => ({
  id,
  userId: wid(9000 + Number(id.slice(-4))),
  fullName,
  serviceIds,
  commissionRate: rate,
  shifts: [{ startAt: at(date, from), endAt: at(date, to) }],
});
const mainResources = [
  resource(RES.room, M, TYPE.room, 'Phòng 1'),
  resource(RES.device, M, TYPE.device, 'Máy chăm sóc da'),
];
const mainStaff = (date) => [
  person(STAFF.lan, 'KTV Lan', [SERVICE.massage, SERVICE.facial], 0.1, date, '09:00', '18:00'),
  person(STAFF.hoa, 'KTV Hoa', [SERVICE.massage], null, date, '09:00', '13:00'),
];
const raceDays = Array.from({ length: ROUNDS }, (_, i) => {
  const variant = VARIANTS[i % VARIANTS.length];
  const roomCount = variant === 'staff only' ? 2 : 1;
  const staffCount = variant === 'resource only' ? 2 : 1;
  return {
    catalog: catalogDay(
      raceBranch(i),
      D,
      Array.from({ length: roomCount }, (_, k) =>
        resource(raceRoom(i, k), raceBranch(i), TYPE.room, `Phòng ${k}`),
      ),
    ),
    workforce: {
      tenantId: T,
      branchId: raceBranch(i),
      date: D,
      revision: 1,
      staff: Array.from({ length: staffCount }, (_, k) =>
        person(raceStaff(i, k), `KTV ${i}-${k}`, [SERVICE.massage], 0.1, D, '09:00', '18:00'),
      ),
    },
  };
});
const branchTenant = new Map([
  [M, T],
  [SB, S],
  ...raceDays.map((day) => [day.catalog.branchId, T]),
]);
const tenants = [
  {
    id: T,
    name: 'Spa D2',
    subdomain: 'spa-d2',
    status: 'ACTIVE',
    taxRate: 0.08,
    cancelWindowHours: 2,
  },
  {
    id: S,
    name: 'Spa đình chỉ D2',
    subdomain: 'spa-d2-s',
    status: 'SUSPENDED',
    taxRate: 0.08,
    cancelWindowHours: 2,
  },
];
const user = (id, role, tenantId, branchId, customerId = null) => ({
  id,
  email: `${role.toLowerCase()}-${id.slice(-4)}@example.com`,
  role,
  tenantId,
  branchId,
  customerId,
  tokenVersion: 1,
});
const users = [
  user(USER.u1, 'CUSTOMER', null, null, CUS.c1),
  user(USER.u2, 'CUSTOMER', null, null, CUS.c2),
  user(USER.rc, 'RECEPTIONIST', T, M),
  user(USER.bm, 'BRANCH_MANAGER', T, M),
  user(USER.rcSuspended, 'RECEPTIONIST', S, SB),
];
const customers = [
  { id: CUS.c1, fullName: 'Nguyễn An', phone: '0911000001', email: 'an@example.com' },
  { id: CUS.c2, fullName: 'Trần Bình', phone: '0911000002', email: 'binh@example.com' },
  { id: CUS.walkIn, fullName: 'Khách vãng lai', phone: '0911000003', email: null },
];
const catalog = new InMemoryCatalogPlanning(
  [
    catalogDay(M, D, mainResources),
    catalogDay(M, D1, mainResources),
    catalogDay(M, HOLIDAY, mainResources, true),
    ...raceDays.map((day) => day.catalog),
  ],
  branchTenant,
);
const workforce = new InMemoryWorkforcePlanning(
  [
    { tenantId: T, branchId: M, date: D, revision: 1, staff: mainStaff(D) },
    { tenantId: T, branchId: M, date: D1, revision: 1, staff: mainStaff(D1) },
    { tenantId: T, branchId: M, date: HOLIDAY, revision: 1, staff: [] },
    ...raceDays.map((day) => day.workforce),
  ],
  branchTenant,
);
const identity = new InMemoryIdentity(tenants, users, customers, branchTenant);
const tenantInfo = (id) => {
  const { name, subdomain, status, taxRate, cancelWindowHours } = tenants.find((t) => t.id === id);
  return { id, name, subdomain, status, taxRate, cancelWindowHours };
};
const customer = (userId, customerId) => ({
  id: userId,
  role: 'CUSTOMER',
  tenantId: null,
  branchId: null,
  customerId,
  tenant: null,
  bearerToken: 'test.customer.jwt',
});
const staffActor = (userId, role, tenantId, branchId) => ({
  id: userId,
  role,
  tenantId,
  branchId,
  customerId: null,
  tenant: tenantInfo(tenantId),
  bearerToken: 'test.staff.jwt',
});
const C1 = customer(USER.u1, CUS.c1);
const C2 = customer(USER.u2, CUS.c2);
const RC = staffActor(USER.rc, 'RECEPTIONIST', T, M);
const BM = staffActor(USER.bm, 'BRANCH_MANAGER', T, M);
const RC_SUSPENDED = staffActor(USER.rcSuspended, 'RECEPTIONIST', S, SB);
const meta = (key = `key-${randomUUID()}`) => ({ key, requestId: randomUUID() });

function cli(command) {
  const bin = join(__dirname, '..', 'node_modules', '.bin', 'typeorm');
  return spawnSync(
    bin,
    [command, '-d', 'dist/infrastructure/database/data-source.js', '--transaction', 'each'],
    { cwd: join(__dirname, '..'), encoding: 'utf8', env: process.env },
  );
}
async function source(mode, overrides = {}) {
  const dataSource = new DataSource({ ...databaseOptions(mode), ...overrides });
  await dataSource.initialize();
  return dataSource;
}
async function rejects(promise, status, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof BookingError, `expected BookingError, got ${error?.stack ?? error}`);
    assert.deepEqual([error.status, error.code], [status, code], error.message);
    return true;
  });
}
function eventValidator() {
  const text = readFileSync(
    join(__dirname, '..', '..', '..', 'docs', 'contracts', 'events.md'),
    'utf8',
  );
  const [schema] = [...text.matchAll(/```json\s*\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1]));
  const ajv = new Ajv({ allErrors: true, strict: false });
  addFormats(ajv);
  return ajv.compile(schema);
}
const validateEvent = eventValidator();

let runtime;
let inspect;
let store;
let service;
const q = async (sql, args) => inspect.query(sql, args);

test.before(async () => {
  const migrated = cli('migration:run');
  assert.equal(migrated.status, 0, migrated.stderr + migrated.stdout);
  runtime = await source('runtime');
  // Superuser chỉ để đọc kiểm chéo/làm hold hết hạn; mọi ghi nghiệp vụ đi qua booking_app.
  inspect = await source('migration', {
    username: process.env.DB_INSPECT_USER,
    password: process.env.DB_INSPECT_PASSWORD,
  });
  store = new TypeormBookingStore(runtime);
  service = new BookingService({
    store,
    catalog,
    workforce,
    identity,
    access: { authenticate: () => assert.fail('dùng actor trực tiếp') },
    clock: { now: () => new Date() },
  });
});
test.after(async () => {
  await runtime?.destroy();
  await inspect?.destroy();
});

const visit = (...ids) => ids.map((serviceId) => ({ serviceId }));
const holdInput = (
  startAt,
  items = visit(SERVICE.massage),
  date = D,
  branchId = M,
  tenantId = T,
) => ({
  tenantId,
  branchId,
  date,
  startAt: at(date, startAt),
  items,
});
const slotsOf = async (date = D, items = visit(SERVICE.massage)) =>
  (await service.availableSlots(T, M, date, items, randomUUID())).map((slot) =>
    toIsoUtc(slot.startAt),
  );
let confirmed;
let firstHold;

test('IT04 happy path: slots → hold → confirm consumes the hold atomically, NONE → CONFIRMED', async () => {
  const items = visit(SERVICE.massage, SERVICE.facial);
  assert.ok((await slotsOf(D, items)).includes(at(D, '10:00')));
  const holdMeta = meta();
  const hold = await service.createHold(C1, holdInput('10:00', items), holdMeta, toHoldDto);
  assert.equal(hold.status, 201);
  assertContract('booking', 'Hold', hold.body);
  firstHold = { ...hold, meta: holdMeta };
  assert.deepEqual(
    hold.body.items.map((item) => [item.staffId, item.resourceIds, item.unitPrice]),
    [
      [STAFF.lan, [RES.room], 500000],
      [STAFF.lan, [RES.room, RES.device], 300000],
    ],
  );
  assert.equal(hold.body.endAt, at(D, '11:45'));
  const ttl = new Date(hold.body.expiresAt).getTime() - Date.now();
  // TTL tính bằng giờ DB (container); cho phép lệch đồng hồ host ↔ Docker vài giây.
  assert.ok(ttl > 9 * 60_000 && ttl < 10.5 * 60_000, `TTL ${ttl}`);
  // Chỗ đã giữ không còn hiện: 10:00 hết; 12:00 vẫn còn (KTV + phòng đều trống).
  const after = await slotsOf(D, items);
  assert.ok(!after.includes(at(D, '10:00')) && after.includes(at(D, '12:00')));

  const result = await service.bookHold(
    C1,
    { holdId: hold.body.id, note: '  Dị ứng tinh dầu  ' },
    meta(),
    toAppointmentDto,
  );
  assert.equal(result.status, 201);
  confirmed = result.body;
  assertContract('booking', 'Appointment', confirmed);
  assert.equal(confirmed.status, 'CONFIRMED');
  assert.equal(confirmed.version, 1);
  assert.equal(confirmed.code, `APT-${D.replace(/-/g, '')}-0001`);
  assert.deepEqual(
    [confirmed.customerName, confirmed.customerEmail, confirmed.taxRate, confirmed.note],
    ['Nguyễn An', 'an@example.com', 0.08, 'Dị ứng tinh dầu'],
  );
  // ID item cấp lúc giữ chỗ được dùng lại; giá theo hold; item PENDING.
  assert.deepEqual(
    confirmed.items.map((item) => [item.id, item.status, item.unitPrice]),
    hold.body.items.map((item) => [item.id, 'PENDING', item.unitPrice]),
  );
  assert.equal(JSON.stringify(confirmed).includes('CommissionRate'), false);

  const [holdRow] = await q('SELECT consumed_at FROM slot_hold WHERE id = $1', [hold.body.id]);
  assert.ok(holdRow.consumed_at, 'hold đã consume');
  const occupancy = await q(
    `SELECT hold_id, item_id, kind, subject_id, released_at, expires_at FROM occupancy
     WHERE hold_id = $1 OR item_id = ANY($2::uuid[]) ORDER BY kind, subject_id`,
    [hold.body.id, confirmed.items.map((item) => item.id)],
  );
  assert.ok(occupancy.filter((row) => row.hold_id).every((row) => row.released_at));
  const active = occupancy.filter((row) => row.item_id && !row.released_at);
  assert.equal(active.length, 5, '2 dòng KTV + 3 dòng tài nguyên chuyển sang item');
  assert.ok(active.every((row) => row.expires_at === null));
  const [itemRow] = await q(
    `SELECT service_commission_rate, staff_commission_rate, unit_price FROM appointment_item WHERE id = $1`,
    [confirmed.items[0].id],
  );
  assert.deepEqual(
    [
      Number(itemRow.service_commission_rate),
      Number(itemRow.staff_commission_rate),
      Number(itemRow.unit_price),
    ],
    [0.05, 0.1, 500000],
  );
  const [resources] = await q(
    `SELECT count(*)::int AS n FROM appointment_item_resource WHERE appointment_item_id = ANY($1::uuid[])`,
    [confirmed.items.map((item) => item.id)],
  );
  assert.equal(resources.n, 3);
  const history = await q(
    `SELECT from_status, to_status, change_kind, actor_id, reason FROM appointment_status_history WHERE appointment_id = $1`,
    [confirmed.id],
  );
  assert.deepEqual(history, [
    {
      from_status: null,
      to_status: 'CONFIRMED',
      change_kind: 'CREATED',
      actor_id: USER.u1,
      reason: null,
    },
  ]);
  const outbox = await q(`SELECT * FROM outbox_event WHERE aggregate_id = $1`, [confirmed.id]);
  assert.equal(outbox.length, 1);
  const [row] = outbox;
  assert.deepEqual(row.destinations, ['notification']);
  assert.deepEqual(row.delivered_destinations, []);
  const envelope = {
    eventId: row.event_id,
    type: row.event_type,
    schemaVersion: 1,
    aggregateId: row.aggregate_id,
    aggregateVersion: row.aggregate_version,
    occurredAt: toIsoUtc(new Date(row.occurred_at)),
    tenantId: row.tenant_id,
    requestId: row.request_id,
    payload: row.payload,
  };
  assert.ok(validateEvent(envelope), JSON.stringify(validateEvent.errors));
  assert.equal(envelope.type, 'appointment.created.v1');
  assert.equal(envelope.payload.appointment.items[1].serviceCommissionRate, null);
  assert.equal(JSON.stringify(row.payload).includes('0911000001'), false, 'event không chứa SĐT');
  const audit = await q(`SELECT actor_id, action, tenant_id FROM audit_log WHERE entity_id = $1`, [
    confirmed.id,
  ]);
  assert.deepEqual(audit, [{ actor_id: USER.u1, action: 'appointment.created', tenant_id: T }]);
});

test('idempotency: same key replays the stored result, other body → 409, consumed hold → SLOT_HOLD_EXPIRED', async () => {
  const replay = await service.createHold(
    C1,
    holdInput('10:00', visit(SERVICE.massage, SERVICE.facial)),
    firstHold.meta,
    toHoldDto,
  );
  assert.deepEqual(replay, { status: 201, body: firstHold.body });
  const [holds] = await q(`SELECT count(*)::int AS n FROM slot_hold WHERE customer_id = $1`, [
    CUS.c1,
  ]);
  assert.equal(holds.n, 1, 'replay không tạo hold mới');
  await rejects(
    service.createHold(C1, holdInput('12:00'), firstHold.meta, toHoldDto),
    409,
    'IDEMPOTENCY_CONFLICT',
  );
  // Hold đã thành lịch: key mới không consume lại được (BR10).
  await rejects(
    service.bookHold(C1, { holdId: firstHold.body.id }, meta(), toAppointmentDto),
    409,
    'SLOT_HOLD_EXPIRED',
  );
});

test('replay of a confirmed booking returns the same appointment without a second outbox row', async () => {
  const key = meta();
  const hold = await service.createHold(C1, holdInput('12:00'), meta(), toHoldDto);
  const first = await service.bookHold(C1, { holdId: hold.body.id }, key, toAppointmentDto);
  const again = await service.bookHold(C1, { holdId: hold.body.id }, key, toAppointmentDto);
  assert.deepEqual(again, first);
  const [events] = await q(`SELECT count(*)::int AS n FROM outbox_event WHERE aggregate_id = $1`, [
    first.body.id,
  ]);
  assert.equal(events.n, 1);
  await rejects(
    service.bookHold(C1, { holdId: hold.body.id, note: 'khác' }, key, toAppointmentDto),
    409,
    'IDEMPOTENCY_CONFLICT',
  );
  await rejects(
    service.bookHold(C1, { holdId: hold.body.id }, meta(), toAppointmentDto),
    409,
    'SLOT_HOLD_EXPIRED',
  );
});

test('hold ownership and release: other customer 404, release frees the slot, consumed hold cannot be released', async () => {
  const hold = await service.createHold(C1, holdInput('14:00'), meta(), toHoldDto);
  await rejects(
    service.bookHold(C2, { holdId: hold.body.id }, meta(), toAppointmentDto),
    404,
    'NOT_FOUND',
  );
  await rejects(service.releaseHold(C2, hold.body.id, meta()), 404, 'NOT_FOUND');
  await rejects(service.createHold(C2, holdInput('14:00'), meta(), toHoldDto), 409, 'SLOT_TAKEN');
  const key = meta();
  assert.deepEqual(await service.releaseHold(C1, hold.body.id, key), { status: 204, body: null });
  const rows = await q(`SELECT released_at FROM occupancy WHERE hold_id = $1`, [hold.body.id]);
  assert.ok(rows.length === 2 && rows.every((row) => row.released_at));
  assert.deepEqual(await service.releaseHold(C1, hold.body.id, key), { status: 204, body: null });
  assert.deepEqual(await service.releaseHold(C1, hold.body.id, meta()), {
    status: 204,
    body: null,
  });
  assert.equal((await service.createHold(C2, holdInput('14:00'), meta(), toHoldDto)).status, 201);
  await rejects(
    service.bookHold(C1, { holdId: hold.body.id }, meta(), toAppointmentDto),
    409,
    'SLOT_HOLD_EXPIRED',
  );
  await rejects(service.releaseHold(C1, firstHold.body.id, meta()), 409, 'CONFLICT');
  await rejects(service.releaseHold(RC, hold.body.id, meta()), 403, 'FORBIDDEN');
});

test('10-minute TTL: a stale hold stops blocking without any cleanup job and cannot be confirmed (BR09)', async () => {
  const stale = await service.createHold(C1, holdInput('15:00'), meta(), toHoldDto);
  // Đưa hold về quá khứ 11 phút (TTL vẫn đúng 10 phút); không có worker dọn dẹp nào chạy.
  await q(
    `UPDATE slot_hold SET created_at = now() - interval '11 minutes', expires_at = now() - interval '1 minute'
     WHERE id = $1`,
    [stale.body.id],
  );
  await q(`UPDATE occupancy SET expires_at = now() - interval '1 minute' WHERE hold_id = $1`, [
    stale.body.id,
  ]);
  assert.ok((await slotsOf()).includes(at(D, '15:00')), 'slot đọc không tính hold hết hạn');
  const taken = await service.createHold(C2, holdInput('15:00'), meta(), toHoldDto);
  assert.equal(taken.status, 201);
  const rows = await q(`SELECT released_at FROM occupancy WHERE hold_id = $1`, [stale.body.id]);
  assert.ok(
    rows.every((row) => row.released_at),
    'prepareDays đã nhả chỗ của hold hết hạn',
  );
  await rejects(
    service.bookHold(C1, { holdId: stale.body.id }, meta(), toAppointmentDto),
    409,
    'SLOT_HOLD_EXPIRED',
  );
});

test('front desk booking (FR-BOOK-03): CONFIRMED at once, chosen staff, customer verified by exact phone (ADR14)', async () => {
  const reservation = (overrides = {}) => ({
    customerId: CUS.walkIn,
    customerPhone: '0911000003',
    date: D,
    startAt: at(D, '09:00'),
    items: [{ serviceId: SERVICE.massage, staffId: STAFF.hoa }],
    ...overrides,
  });
  const walkIn = await service.frontDeskBook(RC, M, reservation(), meta(), toAppointmentDto);
  assert.equal(walkIn.status, 201);
  assertContract('booking', 'Appointment', walkIn.body);
  assert.deepEqual(
    [
      walkIn.body.status,
      walkIn.body.items[0].staffId,
      walkIn.body.customerName,
      walkIn.body.customerEmail,
    ],
    ['CONFIRMED', STAFF.hoa, 'Khách vãng lai', null],
  );
  const [row] = await q(`SELECT booked_by, customer_phone FROM appointment WHERE id = $1`, [
    walkIn.body.id,
  ]);
  assert.deepEqual([row.booked_by, row.customer_phone], [USER.rc, '0911000003']);
  // Không gửi SĐT: chỉ dùng snapshot lịch cũ của khách tại branch (có email từ lịch khách tự đặt).
  const returning = await service.frontDeskBook(
    RC,
    M,
    { customerId: CUS.c1, date: D, startAt: at(D, '16:00'), items: visit(SERVICE.massage) },
    meta(),
    toAppointmentDto,
  );
  assert.deepEqual(
    [returning.body.customerName, returning.body.customerEmail],
    ['Nguyễn An', 'an@example.com'],
  );
  assert.ok(returning.body.code > walkIn.body.code, 'mã lịch tăng theo ngày trong tenant');
  const withoutLocal = {
    customerId: CUS.c2,
    date: D,
    startAt: at(D, '13:00'),
    items: visit(SERVICE.massage),
  };
  await rejects(
    service.frontDeskBook(RC, M, withoutLocal, meta(), toAppointmentDto),
    404,
    'NOT_FOUND',
  );
  await rejects(
    service.frontDeskBook(
      RC,
      M,
      { ...withoutLocal, customerPhone: '0911000009' },
      meta(),
      toAppointmentDto,
    ),
    404,
    'NOT_FOUND',
  );
  await rejects(
    service.frontDeskBook(BM, M, reservation(), meta(), toAppointmentDto),
    403,
    'FORBIDDEN',
  );
  await rejects(
    service.frontDeskBook(RC, raceBranch(0), reservation(), meta(), toAppointmentDto),
    403,
    'FORBIDDEN',
  );
  await rejects(
    service.frontDeskBook(RC_SUSPENDED, SB, reservation(), meta(), toAppointmentDto),
    403,
    'TENANT_SUSPENDED',
  );
  await rejects(
    service.frontDeskBook(
      RC,
      M,
      reservation({
        items: [{ serviceId: SERVICE.facial, staffId: STAFF.hoa }],
        startAt: at(D, '13:00'),
      }),
      meta(),
      toAppointmentDto,
    ),
    400,
    'VALIDATION_ERROR',
  );
  // Phòng duy nhất đã bị lịch khách giữ 10:00–11:45: quầy không chen được dù KTV Hoa rảnh.
  await rejects(
    service.frontDeskBook(
      RC,
      M,
      reservation({ startAt: at(D, '10:00') }),
      meta(),
      toAppointmentDto,
    ),
    409,
    'SLOT_TAKEN',
  );
});

test('request rules: auto-assigned staff for customers, real future dates/starts, holiday, unpublished, suspended, 503', async () => {
  const { addDays } = require('../dist/domain/time');
  await rejects(
    service.createHold(
      C1,
      holdInput('13:00', [{ serviceId: SERVICE.massage, staffId: STAFF.hoa }]),
      meta(),
      toHoldDto,
    ),
    400,
    'VALIDATION_ERROR',
  );
  const yesterday = addDays(calendar.today, -1);
  await rejects(
    service.createHold(C1, holdInput('10:00', undefined, yesterday), meta(), toHoldDto),
    400,
    'VALIDATION_ERROR',
  );
  await rejects(
    service.availableSlots(T, M, yesterday, visit(SERVICE.massage), randomUUID()),
    400,
    'VALIDATION_ERROR',
  );
  await rejects(
    service.createHold(C1, holdInput('13:07'), meta(), toHoldDto),
    400,
    'VALIDATION_ERROR',
  );
  await rejects(
    service.createHold(C1, { ...holdInput('13:00'), startAt: at(D1, '13:00') }, meta(), toHoldDto),
    400,
    'VALIDATION_ERROR',
  );
  await rejects(
    service.createHold(
      C1,
      holdInput('13:00', visit(SERVICE.massage, SERVICE.massage)),
      meta(),
      toHoldDto,
    ),
    400,
    'VALIDATION_ERROR',
  );
  await rejects(
    service.createHold(C1, holdInput('13:00', visit(wid(29))), meta(), toHoldDto),
    404,
    'NOT_FOUND',
  );
  assert.deepEqual(await slotsOf(HOLIDAY), [], 'ngày nghỉ đã publish: không có slot');
  await rejects(
    service.createHold(C1, holdInput('10:00', undefined, HOLIDAY), meta(), toHoldDto),
    409,
    'SLOT_TAKEN',
  );
  await rejects(slotsOf(UNPUBLISHED), 409, 'PLANNING_DAY_NOT_PUBLISHED');
  await rejects(
    service.createHold(C1, holdInput('10:00', undefined, UNPUBLISHED), meta(), toHoldDto),
    409,
    'PLANNING_DAY_NOT_PUBLISHED',
  );
  await rejects(
    service.createHold(C1, holdInput('10:00', undefined, D, SB, S), meta(), toHoldDto),
    403,
    'TENANT_SUSPENDED',
  );
  await rejects(
    service.availableSlots(wid(999), M, D, visit(SERVICE.massage), randomUUID()),
    404,
    'NOT_FOUND',
  );
  await rejects(
    service.createHold(C1, holdInput('13:00', undefined, D, SB), meta(), toHoldDto),
    404,
    'NOT_FOUND',
  );
  await rejects(service.createHold(RC, holdInput('13:00'), meta(), toHoldDto), 403, 'FORBIDDEN');
  const [before] = await q(`SELECT count(*)::int AS n FROM slot_hold`);
  catalog.available = false;
  try {
    await rejects(
      service.createHold(C1, holdInput('13:00'), meta(), toHoldDto),
      503,
      'DEPENDENCY_UNAVAILABLE',
    );
    await rejects(slotsOf(), 503, 'DEPENDENCY_UNAVAILABLE');
  } finally {
    catalog.available = true;
  }
  const [after] = await q(`SELECT count(*)::int AS n FROM slot_hold`);
  assert.equal(after.n, before.n, 'lỗi phụ thuộc không ghi gì');
});

test('consume hold atomic: a failure after consuming rolls back appointment, occupancy and idempotency', async () => {
  const hold = await service.createHold(C2, holdInput('17:00'), meta(), toHoldDto);
  const failing = {
    customerHold: (...args) => store.customerHold(...args),
    storedOutcome: (...args) => store.storedOutcome(...args),
    transaction: (context, work) =>
      store.transaction(context, (tx) =>
        work(
          new Proxy(tx, {
            get(target, property) {
              if (property === 'appendOutbox')
                return async () => {
                  throw new Error('outbox write failed');
                };
              const value = Reflect.get(target, property);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          }),
        ),
      ),
  };
  const broken = new BookingService({
    store: failing,
    catalog,
    workforce,
    identity,
    access: null,
    clock: { now: () => new Date() },
  });
  const key = meta();
  await assert.rejects(
    broken.bookHold(C2, { holdId: hold.body.id }, key, toAppointmentDto),
    /outbox write failed/,
  );
  const [holdRow] = await q(`SELECT consumed_at FROM slot_hold WHERE id = $1`, [hold.body.id]);
  assert.equal(holdRow.consumed_at, null);
  const active = await q(
    `SELECT count(*)::int AS n FROM occupancy WHERE hold_id = $1 AND released_at IS NULL`,
    [hold.body.id],
  );
  assert.equal(active[0].n, 2, 'chỗ của hold còn nguyên');
  const [items] = await q(
    `SELECT count(*)::int AS n FROM appointment_item WHERE id = ANY($1::uuid[])`,
    [hold.body.items.map((item) => item.id)],
  );
  assert.equal(items.n, 0);
  const [record] = await q(`SELECT count(*)::int AS n FROM idempotency_record WHERE key = $1`, [
    key.key,
  ]);
  assert.equal(record.n, 0, 'không lưu kết quả của giao dịch đã rollback');
  const retried = await service.bookHold(C2, { holdId: hold.body.id }, key, toAppointmentDto);
  assert.equal(retried.status, 201);
});

test('NFR-11 race: 100 concurrent pairs (customer hold vs receptionist or another customer) → exactly one wins', async () => {
  const contend = (promise) =>
    promise.then(
      () => 'WON',
      (error) => {
        if (error instanceof BookingError && error.code === 'SLOT_TAKEN') return 'TAKEN';
        throw error;
      },
    );
  const rounds = raceDays.map((_, i) => {
    const branchId = raceBranch(i);
    const hold = holdInput('10:00', visit(SERVICE.massage), D, branchId);
    const first = service.createHold(C1, hold, meta(), toHoldDto);
    const second =
      i % 2
        ? service.frontDeskBook(
            staffActor(wid(5000 + i), 'RECEPTIONIST', T, branchId),
            branchId,
            {
              customerId: CUS.walkIn,
              customerPhone: '0911000003',
              date: D,
              startAt: at(D, '10:00'),
              items: visit(SERVICE.massage),
            },
            meta(),
            toAppointmentDto,
          )
        : service.createHold(C2, hold, meta(), toHoldDto);
    return Promise.all([contend(first), contend(second)]);
  });
  const outcomes = await Promise.all(rounds);
  outcomes.forEach((result, i) =>
    assert.deepEqual(result.slice().sort(), ['TAKEN', 'WON'], `round ${i} (${VARIANTS[i % 3]})`),
  );
  // Hold thắng được xác nhận; mỗi branch đúng một lịch và đúng một bộ chỗ còn hiệu lực.
  for (let i = 0; i < ROUNDS; i++) {
    const [winner] = await q(
      `SELECT h.id, h.customer_id FROM slot_hold h WHERE h.branch_id = $1 AND EXISTS (
         SELECT 1 FROM occupancy o WHERE o.hold_id = h.id AND o.released_at IS NULL)`,
      [raceBranch(i)],
    );
    if (winner) {
      const actor = winner.customer_id === CUS.c1 ? C1 : C2;
      const booked = await service.bookHold(actor, { holdId: winner.id }, meta(), toAppointmentDto);
      assert.equal(booked.body.status, 'CONFIRMED');
    }
    const [appointments] = await q(
      `SELECT count(*)::int AS n FROM appointment WHERE branch_id = $1`,
      [raceBranch(i)],
    );
    assert.equal(appointments.n, 1, `branch ${i}`);
    const [rows] = await q(
      `SELECT count(*)::int AS n FROM occupancy WHERE branch_id = $1 AND released_at IS NULL`,
      [raceBranch(i)],
    );
    assert.equal(rows.n, 2, `branch ${i}: một KTV + một phòng`);
  }
});

const SECRET = 'booking-flow-http-secret-0123456789abcdef';
function token(id) {
  const claims = users.find((candidate) => candidate.id === id);
  const head = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = Buffer.from(
    JSON.stringify({ ...claims, sub: id, iat: now, exp: now + 900 }),
  ).toString('base64url');
  const signature = createHmac('sha256', SECRET).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${signature}`;
}

test('HTTP: contract status codes and shapes, auth, Idempotency-Key, validation details, requestId', async () => {
  const app = await createBookingApp({
    eventPublisher: false,
    dependencies: { catalog, workforce, identity },
    env: { ...process.env, JWT_SECRET: SECRET },
  });
  await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  const call = async (method, path, { body, user: who, key, headers = {} } = {}) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(who ? { authorization: `Bearer ${token(who)}` } : {}),
        ...(key ? { 'idempotency-key': key } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await response.text();
    return {
      status: response.status,
      headers: response.headers,
      body: text ? JSON.parse(text) : null,
    };
  };
  const error = (result, status, code) => {
    assert.equal(result.status, status, JSON.stringify(result.body));
    assertContract('booking', 'Error', result.body);
    assert.equal(result.body.code, code);
  };
  try {
    assert.deepEqual((await call('GET', '/health')).body, {
      status: 'ok',
      service: 'booking-service',
      mode: 'business',
    });
    const slotsPath = `/public/tenants/${T}/branches/${M}/available-slots?date=${D1}`;
    const slots = await call('POST', slotsPath, { body: { items: visit(SERVICE.massage) } });
    assert.equal(slots.status, 200);
    slots.body.items.forEach((slot) => assertContract('booking', 'Slot', slot));
    assert.ok(slots.body.items.some((slot) => slot.startAt === at(D1, '09:00')));
    error(
      await call('POST', `${slotsPath}&page=1`, { body: { items: visit(SERVICE.massage) } }),
      400,
      'VALIDATION_ERROR',
    );

    const requestId = randomUUID();
    const holdBody = holdInput('09:00', visit(SERVICE.massage), D1);
    const anonymous = await call('POST', '/me/slot-holds', {
      body: holdBody,
      headers: { 'x-request-id': requestId },
    });
    error(anonymous, 401, 'UNAUTHENTICATED');
    assert.equal(anonymous.body.requestId, requestId);
    assert.equal(anonymous.headers.get('x-request-id'), requestId);
    error(
      await call('POST', '/me/slot-holds', { body: holdBody, user: USER.u1 }),
      400,
      'VALIDATION_ERROR',
    );
    const unknown = await call('POST', '/me/slot-holds', {
      body: { ...holdBody, price: 1 },
      user: USER.u1,
      key: 'http-key-0',
    });
    error(unknown, 400, 'VALIDATION_ERROR');
    assert.ok(unknown.body.details.some((detail) => detail.field === 'price'));
    error(
      await call('POST', '/me/slot-holds', { body: '{"items":', user: USER.u1, key: 'http-key-0' }),
      400,
      'VALIDATION_ERROR',
    );

    const hold = await call('POST', '/me/slot-holds', {
      body: holdBody,
      user: USER.u1,
      key: 'http-key-1',
    });
    assert.equal(hold.status, 201, JSON.stringify(hold.body));
    assertContract('booking', 'Hold', hold.body);
    const replay = await call('POST', '/me/slot-holds', {
      body: holdBody,
      user: USER.u1,
      key: 'http-key-1',
    });
    assert.deepEqual([replay.status, replay.body], [201, hold.body]);
    const booked = await call('POST', '/me/appointments', {
      body: { holdId: hold.body.id },
      user: USER.u1,
      key: 'http-key-2',
    });
    assert.equal(booked.status, 201, JSON.stringify(booked.body));
    assertContract('booking', 'Appointment', booked.body);
    assert.equal(JSON.stringify(booked.body).includes('CommissionRate'), false);
    error(
      await call('DELETE', `/me/slot-holds/${hold.body.id}`, { user: USER.u1, key: 'http-key-3' }),
      409,
      'CONFLICT',
    );

    const other = await call('POST', '/me/slot-holds', {
      body: holdInput('11:00', visit(SERVICE.massage), D1),
      user: USER.u1,
      key: 'http-key-4',
    });
    const released = await call('DELETE', `/me/slot-holds/${other.body.id}`, {
      user: USER.u1,
      key: 'http-key-5',
    });
    assert.deepEqual([released.status, released.body], [204, null]);

    const reservation = {
      customerId: CUS.walkIn,
      customerPhone: '0911000003',
      date: D1,
      startAt: at(D1, '12:00'),
      items: visit(SERVICE.massage),
    };
    const counter = await call('POST', `/branches/${M}/appointments`, {
      body: reservation,
      user: USER.rc,
      key: 'http-key-6',
    });
    assert.equal(counter.status, 201, JSON.stringify(counter.body));
    assertContract('booking', 'Appointment', counter.body);
    error(
      await call('POST', `/branches/${M}/appointments`, {
        body: reservation,
        user: USER.bm,
        key: 'http-key-7',
      }),
      403,
      'FORBIDDEN',
    );
    error(
      await call('POST', `/branches/not-a-uuid/appointments`, {
        body: reservation,
        user: USER.rc,
        key: 'http-key-8',
      }),
      400,
      'VALIDATION_ERROR',
    );
    error(await call('GET', '/me/unknown-route'), 404, 'NOT_FOUND');
  } finally {
    await app.close();
  }
});
