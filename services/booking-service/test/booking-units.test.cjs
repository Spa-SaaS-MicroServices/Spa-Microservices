// Unit D2 (không DB): revalidate phương án đã giữ (BR10), event appointment.created.v1 theo
// JSON Schema events.md, và validate body request theo booking OpenAPI (additionalProperties=false).
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const Ajv = require('ajv');
const addFormats = require('ajv-formats');
const { ValidationPipe } = require('@nestjs/common');
const { planningDay } = require('../dist/domain/planning');
const planner = require('../dist/domain/planner');
const { busyFrom } = require('../dist/domain/occupancy');
const { BookingError } = require('../dist/domain/errors');
const { appointmentCreatedEvent, outboxEnvelope } = require('../dist/application/events');
const { createMockDependencies } = require('../dist/infrastructure/mock/dependencies');
const { MOCK, vnTime } = require('../dist/infrastructure/mock/fixtures');
const requests = require('../dist/presentation/requests');
const { assertContract } = require('./contract-schemas.cjs');

const NOW = new Date('2026-11-16T01:00:00Z');
const deps = createMockDependencies(NOW);
const { d, holiday } = deps.calendar;
const ctx = { requestId: '74000000-0000-4000-8000-0000000000b1', bearerToken: null };
const at = (date, hhmm) => new Date(vnTime(date, hhmm));
const { massage, skinCare } = MOCK.services;
const { lan, dispatch } = MOCK.staff;
const { roomA1, deviceA1 } = MOCK.resources;

async function dayOf(date = d) {
  const scope = { tenantId: MOCK.tenants.a, branchId: MOCK.branches.a1, date };
  return planningDay(
    scope,
    await deps.catalog.publishedDay(scope, ctx),
    await deps.workforce.publishedDay(scope, ctx),
  );
}
const busy = (kind, subjectId, from, to, date = d) => ({
  kind,
  subjectId,
  startAt: at(date, from),
  endAt: at(date, to),
});

test('held plan revalidation: exact assignment still valid, any drift or conflict is rejected (BR10)', async () => {
  const day = await dayOf();
  const plan = planner.planVisit({
    day,
    items: [{ serviceId: massage }, { serviceId: skinCare }],
    startAt: at(d, '10:00'),
    busy: [],
  });
  assert.ok(plan);
  assert.deepEqual(
    plan.items.map((item) => [item.staffId, item.resourceIds]),
    [
      [lan, [roomA1]],
      [lan, [roomA1, deviceA1]],
    ],
  );
  assert.equal(planner.isPlanStillValid(day, plan, []), true);
  // Một KTV hoặc một tài nguyên bất kỳ của phương án bị chiếm → không xác nhận được.
  assert.equal(planner.isPlanStillValid(day, plan, [busy('STAFF', lan, '10:30', '10:45')]), false);
  assert.equal(
    planner.isPlanStillValid(day, plan, [busy('RESOURCE', deviceA1, '11:00', '11:15')]),
    false,
  );
  // Chạm biên [) không chồng; chỗ của KTV/tài nguyên khác không ảnh hưởng.
  assert.equal(
    planner.isPlanStillValid(day, plan, [
      busy('STAFF', lan, '09:00', '10:00'),
      busy('STAFF', dispatch, '10:00', '11:00'),
    ]),
    true,
  );
  // Chỗ của chính hold được loại khi consume, hold của khách khác thì không.
  const rows = plan.items.flatMap((item) =>
    [['STAFF', item.staffId], ...item.resourceIds.map((id) => ['RESOURCE', id])].map(
      ([kind, subjectId]) => ({
        kind,
        subjectId,
        startAt: item.startAt,
        endAt: item.endAt,
        holdId: 'mine',
        itemId: null,
        expiresAt: at(d, '23:00'),
        releasedAt: null,
      }),
    ),
  );
  assert.equal(planner.isPlanStillValid(day, plan, busyFrom(rows, NOW)), false);
  assert.equal(planner.isPlanStillValid(day, plan, busyFrom(rows, NOW, { holdId: 'mine' })), true);
  const drifted = (change) => ({ ...plan, items: plan.items.map(change) });
  // KTV không có chuyên môn/ca, thiếu hoặc thừa tài nguyên, lệch giờ đều không hợp lệ.
  for (const [label, candidate] of [
    ['staff not in snapshot', drifted((item) => ({ ...item, staffId: MOCK.users.staffLan }))],
    ['missing resource', drifted((item) => ({ ...item, resourceIds: item.resourceIds.slice(1) }))],
    [
      'extra resource',
      drifted((item) => ({ ...item, resourceIds: [...item.resourceIds, roomA1] })),
    ],
    [
      'shifted item',
      drifted((item, index) =>
        index === 1 ? { ...item, startAt: at(d, '11:15'), endAt: at(d, '12:00') } : item,
      ),
    ],
  ])
    assert.equal(planner.isPlanStillValid(day, candidate, []), false, label);
  // KTV điều động chỉ có ca 09:00–13:00 tại A1.
  const late = planner.planVisit({
    day,
    items: [{ serviceId: massage }],
    startAt: at(d, '14:00'),
    busy: [],
  });
  assert.equal(
    planner.isPlanStillValid(
      day,
      { ...late, items: late.items.map((i) => ({ ...i, staffId: dispatch })) },
      [],
    ),
    false,
  );
  const closed = await dayOf(holiday);
  assert.equal(planner.isPlanStillValid(closed, plan, []), false);
});

function eventSchema() {
  const text = readFileSync(
    join(__dirname, '..', '..', '..', 'docs', 'contracts', 'events.md'),
    'utf8',
  );
  const [schema] = [...text.matchAll(/```json\s*\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1]));
  const ajv = new Ajv({ allErrors: true, strict: false });
  addFormats(ajv);
  return ajv.compile(schema);
}

test('appointment.created.v1 envelope matches events.md, carries rate snapshots, never the phone', () => {
  const appointment = {
    id: '74000000-0000-4000-8000-0000000000c1',
    code: 'APT-20261117-0001',
    tenantId: MOCK.tenants.a,
    branchId: MOCK.branches.a1,
    customerId: MOCK.customers.registered,
    customerName: 'Nguyễn An',
    customerPhone: '0901234567',
    customerEmail: 'khach@example.com',
    startAt: at(d, '10:00'),
    endAt: at(d, '11:00'),
    status: 'CONFIRMED',
    items: [
      {
        id: '74000000-0000-4000-8000-0000000000c2',
        serviceId: massage,
        serviceName: 'Massage thư giãn 60 phút',
        staffId: lan,
        staffName: 'KTV Lan',
        resourceIds: [roomA1],
        unitPrice: 500000,
        serviceCommissionRate: 0.05,
        staffCommissionRate: 0.1,
        startAt: at(d, '10:00'),
        endAt: at(d, '11:00'),
        status: 'PENDING',
        version: 1,
      },
    ],
    depositMode: 'NONE',
    depositAmount: 0,
    taxRate: 0.08,
    note: null,
    bookedBy: MOCK.users.customer,
    cancellation: null,
    version: 1,
  };
  const event = appointmentCreatedEvent(appointment, {
    eventId: '74000000-0000-4000-8000-0000000000c3',
    requestId: '74000000-0000-4000-8000-0000000000c4',
    occurredAt: NOW,
  });
  assert.deepEqual(event.destinations, ['notification']);
  const envelope = outboxEnvelope(event);
  const validate = eventSchema();
  assert.ok(validate(envelope), JSON.stringify(validate.errors));
  assert.equal(envelope.aggregateId, appointment.id);
  assert.equal(envelope.aggregateVersion, 1);
  assert.equal(envelope.payload.appointment.tenantId, envelope.tenantId);
  assert.equal(envelope.payload.appointment.items[0].staffCommissionRate, 0.1);
  assert.equal(JSON.stringify(envelope).includes('0901234567'), false, 'không đưa SĐT vào event');
});

const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  exceptionFactory: requests.validationError,
});
const validate = (metatype, value) => pipe.transform(value, { type: 'body', metatype });
async function rejected(metatype, value, field) {
  await assert.rejects(validate(metatype, value), (error) => {
    assert.ok(error instanceof BookingError, String(error));
    assert.equal(error.status, 400);
    assert.equal(error.code, 'VALIDATION_ERROR');
    assert.ok(
      error.details.some((detail) => detail.field === field),
      `${field} ∉ ${JSON.stringify(error.details)}`,
    );
    return true;
  });
}

test('request bodies follow the OpenAPI schemas strictly, with field-level details', async () => {
  const hold = {
    tenantId: MOCK.tenants.a,
    branchId: MOCK.branches.a1,
    date: d,
    startAt: vnTime(d, '10:00'),
    items: [{ serviceId: massage, staffId: null }],
  };
  assertContract('booking', 'HoldInput', hold);
  assert.deepEqual({ ...(await validate(requests.HoldInputBody, hold)) }.items.length, 1);
  await rejected(requests.HoldInputBody, { ...hold, extra: 1 }, 'extra');
  await rejected(
    requests.HoldInputBody,
    { ...hold, items: [{ serviceId: massage, x: 1 }] },
    'items[0].x',
  );
  await rejected(requests.HoldInputBody, { ...hold, items: [] }, 'items');
  await rejected(
    requests.HoldInputBody,
    { ...hold, items: Array(6).fill({ serviceId: massage }) },
    'items',
  );
  await rejected(
    requests.HoldInputBody,
    { ...hold, items: [{ serviceId: 'massage' }] },
    'items[0].serviceId',
  );
  await rejected(
    requests.HoldInputBody,
    { ...hold, startAt: '2026-11-17T10:00:00+07:00' },
    'startAt',
  );
  await rejected(requests.HoldInputBody, { ...hold, date: '17/11/2026' }, 'date');
  await rejected(
    requests.ConfirmHoldBody,
    { holdId: hold.tenantId, note: 'x'.repeat(1001) },
    'note',
  );
  await rejected(requests.ConfirmHoldBody, { holdId: hold.tenantId, note: null }, 'note');
  const reservation = {
    customerId: MOCK.customers.walkIn,
    customerPhone: '0901234567',
    date: d,
    startAt: vnTime(d, '10:00'),
    items: [{ serviceId: massage, staffId: lan }],
  };
  assertContract('booking', 'ReservationInput', reservation);
  await validate(requests.ReservationInputBody, reservation);
  const { customerPhone, ...withoutPhone } = reservation;
  await validate(requests.ReservationInputBody, withoutPhone);
  await rejected(
    requests.ReservationInputBody,
    { ...reservation, customerPhone: '+84901234567' },
    'customerPhone',
  );
  await rejected(
    requests.ReservationInputBody,
    { ...reservation, tenantId: MOCK.tenants.a },
    'tenantId',
  );
  // Body không phải object (mảng) vẫn bị từ chối 400, không lọt qua như danh sách item.
  await rejected(requests.VisitRequestBody, [{ serviceId: massage }], 'items');
});
