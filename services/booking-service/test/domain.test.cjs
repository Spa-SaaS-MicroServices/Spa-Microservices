// Unit test domain booking (BR06–BR13) trên dữ liệu mock catalog/workforce, không cần DB/API thật.
const test = require('node:test');
const assert = require('node:assert/strict');
const time = require('../dist/domain/time');
const { planningDay } = require('../dist/domain/planning');
const planner = require('../dist/domain/planner');
const occupancy = require('../dist/domain/occupancy');
const hold = require('../dist/domain/hold');
const appointment = require('../dist/domain/appointment');
const customer = require('../dist/domain/customer');
const { BookingError } = require('../dist/domain/errors');
const {
  createMockDependencies,
  InMemoryCatalogPlanning,
  InMemoryWorkforcePlanning,
} = require('../dist/infrastructure/mock/dependencies');
const {
  MOCK,
  vnTime,
  mockCatalogDays,
  mockStaffDays,
} = require('../dist/infrastructure/mock/fixtures');

// 08:00 giờ VN ngày 2026-11-16 → D = 2026-11-17 như seed (D = hôm nay + 1).
const NOW = new Date('2026-11-16T01:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const deps = createMockDependencies(NOW);
const { d, d1, holiday } = deps.calendar;
const ctx = { requestId: '74000000-0000-4000-8000-0000000000aa', bearerToken: null };
const { massage, skinCare } = MOCK.services;
const { lan, dispatch } = MOCK.staff;
const { roomA1, deviceA1 } = MOCK.resources;
const at = (date, hhmm) => new Date(vnTime(date, hhmm));

async function dayOf({
  branchId = MOCK.branches.a1,
  date = d,
  catalog = deps.catalog,
  workforce = deps.workforce,
} = {}) {
  const scope = { tenantId: MOCK.tenants.a, branchId, date };
  return planningDay(
    scope,
    await catalog.publishedDay(scope, ctx),
    await workforce.publishedDay(scope, ctx),
  );
}
function rejects(fn, status, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof BookingError, `expected BookingError, got ${error}`);
    assert.equal(error.status, status);
    assert.equal(error.code, code);
    return true;
  });
}
const busy = (kind, subjectId, date, from, to) => ({
  kind,
  subjectId,
  startAt: at(date, from),
  endAt: at(date, to),
});

test('VN business day, 15-minute grid and duration rounding (BR04/BR08)', () => {
  assert.equal(d, '2026-11-17');
  assert.equal(time.vnDateOf(new Date('2026-11-16T16:59:59.999Z')), '2026-11-16');
  assert.equal(time.vnDateOf(new Date('2026-11-16T17:00:00Z')), '2026-11-17');
  const range = time.vnDayRange('2026-11-17');
  assert.equal(range.startAt.toISOString(), '2026-11-16T17:00:00.000Z');
  assert.equal(range.endAt.getTime() - range.startAt.getTime(), 24 * HOUR);
  assert.deepEqual(
    [1, 15, 16, 45, 50, 60, 600].map(time.roundUpToSlot),
    [15, 15, 30, 45, 60, 60, 600],
  );
  for (const bad of [0, 601, 1.5]) rejects(() => time.roundUpToSlot(bad), 400, 'VALIDATION_ERROR');
  assert.equal(time.isOnSlotGrid(at(d, '09:15')), true);
  assert.equal(time.isOnSlotGrid(at(d, '09:20')), false);
  assert.equal(time.ceilToSlot(at(d, '09:01')).getTime(), at(d, '09:15').getTime());
  for (const bad of ['2026-02-30', '2026-13-01', '17-11-2026', '2026-1-7'])
    assert.equal(time.isLocalDate(bad), false, bad);
  const a = { startAt: at(d, '09:00'), endAt: at(d, '10:00') };
  assert.equal(time.overlaps(a, { startAt: at(d, '10:00'), endAt: at(d, '11:00') }), false);
  assert.equal(time.overlaps(a, { startAt: at(d, '09:59'), endAt: at(d, '11:00') }), true);
  assert.equal(time.toIsoUtc(at(d, '09:00')), '2026-11-17T02:00:00Z');
});

test('slots only where staff AND every resource are free inside opening hours (BR08, FR-BOOK-02)', async () => {
  const day = await dayOf();
  const count = (items) => planner.findSlots({ day, items, busy: [], now: NOW }).length;
  // 09:00–18:00, lưới 15': massage 60' → 09:00..17:00; da 45' → 09:00..17:15; nối tiếp 105'.
  assert.equal(count([{ serviceId: massage }]), 33);
  assert.equal(count([{ serviceId: skinCare }]), 34);
  assert.equal(count([{ serviceId: massage }, { serviceId: skinCare }]), 30);
  const slots = planner.findSlots({ day, items: [{ serviceId: massage }], busy: [], now: NOW });
  assert.equal(time.toIsoUtc(slots[0].startAt), vnTime(d, '09:00'));
  assert.equal(time.toIsoUtc(slots.at(-1).endAt), vnTime(d, '18:00'));
  // Đang trong ngày: chỉ từ mốc lưới kế tiếp sau now.
  const later = planner.findSlots({
    day,
    items: [{ serviceId: massage }],
    busy: [],
    now: at(d, '10:07'),
  });
  assert.equal(time.toIsoUtc(later[0].startAt), vnTime(d, '10:15'));
  // Ngày nghỉ vẫn publish nhưng không có slot.
  const closed = await dayOf({ date: holiday });
  assert.deepEqual(
    planner.findSlots({ day: closed, items: [{ serviceId: massage }], busy: [], now: NOW }),
    [],
  );
});

test('sequential plan snapshots price/rates and picks candidates deterministically (FR-RES-05, BR11)', async () => {
  const day = await dayOf();
  const plan = planner.planVisit({
    day,
    items: [{ serviceId: massage }, { serviceId: skinCare }],
    startAt: at(d, '10:00'),
    busy: [],
  });
  assert.equal(time.toIsoUtc(plan.startAt), vnTime(d, '10:00'));
  assert.equal(time.toIsoUtc(plan.endAt), vnTime(d, '11:45'));
  assert.deepEqual(
    plan.items.map((item) => [
      item.serviceId,
      time.toIsoUtc(item.startAt),
      time.toIsoUtc(item.endAt),
      item.staffId,
      item.resourceIds,
      item.unitPrice,
      item.serviceCommissionRate,
      item.staffCommissionRate,
    ]),
    [
      [massage, vnTime(d, '10:00'), vnTime(d, '11:00'), lan, [roomA1], 500000, 0.05, 0.1],
      [
        skinCare,
        vnTime(d, '11:00'),
        vnTime(d, '11:45'),
        lan,
        [roomA1, deviceA1],
        300000,
        null,
        0.1,
      ],
    ],
  );
  assert.deepEqual([plan.catalogRevision, plan.workforceRevision], [1, 1]);
  // Dữ liệu publish bị đóng băng: planner không được sửa input.
  assert.ok(Object.isFrozen(day.catalog.services[0]));
});

test('staff must cover the whole item with one shift and be free across all branches (BR07/BR08)', async () => {
  const day = await dayOf();
  const plan = (startAt, extra) =>
    planner.planVisit({ day, items: [{ serviceId: massage }], startAt, busy: extra });
  // Lan bận → KTV điều động (ca A1 09:00–13:00), rate null.
  const swapped = plan(at(d, '10:00'), [busy('STAFF', lan, d, '10:00', '11:00')]);
  assert.deepEqual(
    [swapped.items[0].staffId, swapped.items[0].staffCommissionRate],
    [dispatch, null],
  );
  // 14:00 điều động không còn ca tại A1 → không xếp được.
  assert.equal(plan(at(d, '14:00'), [busy('STAFF', lan, d, '14:00', '15:00')]), null);
  // 12:30–13:30 vượt quá ca 09:00–13:00 của điều động → không cắt ngang ca.
  assert.equal(plan(at(d, '12:30'), [busy('STAFF', lan, d, '12:00', '14:00')]), null);
  // KTV điều động đang bận ở chi nhánh khác: occupancy theo KTV, không theo branch.
  assert.equal(
    plan(at(d, '10:00'), [
      busy('STAFF', lan, d, '10:00', '11:00'),
      busy('STAFF', dispatch, d, '10:30', '11:30'),
    ]),
    null,
  );
});

test('resource race vector: free staff is not enough when the shared room is taken (FR-RES-03/04)', async () => {
  const day = await dayOf();
  const first = planner.planVisit({
    day,
    items: [{ serviceId: massage }],
    startAt: at(d, '10:00'),
    busy: [],
  });
  const holdOwner = {
    holdId: '74000000-0000-4000-8000-000000000001',
    itemId: null,
    expiresAt: hold.holdExpiresAt(NOW),
  };
  const drafts = occupancy.occupancyDrafts(MOCK.branches.a1, first.items, [holdOwner]);
  assert.deepEqual(
    drafts.map((draft) => [draft.kind, draft.subjectId]),
    [
      ['STAFF', lan],
      ['RESOURCE', roomA1],
    ],
  );
  const taken = occupancy.busyFrom(
    drafts.map((draft, index) => ({
      ...draft,
      id: `74000000-0000-4000-8000-00000000010${index}`,
      releasedAt: null,
    })),
    NOW,
  );
  // Khách thứ hai: KTV điều động rảnh nhưng phòng 101 (yêu cầu của cả hai dịch vụ) đã bị giữ.
  for (const [serviceId, startAt] of [
    [massage, '10:00'],
    [skinCare, '10:15'],
  ])
    assert.equal(
      planner.planVisit({ day, items: [{ serviceId }], startAt: at(d, startAt), busy: taken }),
      null,
    );
  const next = planner.planVisit({
    day,
    items: [{ serviceId: skinCare }],
    startAt: at(d, '11:00'),
    busy: taken,
  });
  assert.deepEqual(next.items[0].resourceIds, [roomA1, deviceA1]);
  // 7 giờ bắt đầu 09:15..10:45 chồng lên phòng đã giữ bị loại khỏi danh sách slot.
  assert.equal(
    planner.findSlots({ day, items: [{ serviceId: massage }], busy: taken, now: NOW }).length,
    26,
  );
});

test('every required resource type and quantity is checked, maintenance is unusable', async () => {
  const catalogDays = mockCatalogDays(deps.calendar).map((day) => ({
    ...day,
    resources: day.resources.map((resource) =>
      resource.id === deviceA1 ? { ...resource, status: 'MAINTENANCE' } : resource,
    ),
  }));
  const day = await dayOf({ catalog: new InMemoryCatalogPlanning(catalogDays) });
  assert.equal(
    planner.findSlots({ day, items: [{ serviceId: skinCare }], busy: [], now: NOW }).length,
    0,
  );
  assert.equal(
    planner.findSlots({ day, items: [{ serviceId: massage }], busy: [], now: NOW }).length,
    33,
  );
  // Thời lượng 50' chiếm trọn 60' (làm tròn lên lưới).
  const rounded = mockCatalogDays(deps.calendar).map((snapshot) => ({
    ...snapshot,
    services: snapshot.services.map((service) =>
      service.id === massage ? { ...service, durationMinutes: 50 } : service,
    ),
  }));
  const day50 = await dayOf({ catalog: new InMemoryCatalogPlanning(rounded) });
  const plan = planner.planVisit({
    day: day50,
    items: [{ serviceId: massage }],
    startAt: at(d, '09:00'),
    busy: [],
  });
  assert.equal(time.toIsoUtc(plan.endAt), vnTime(d, '10:00'));
});

test('request validation: 1..5 distinct services, known service, valid chosen staff', async () => {
  const day = await dayOf();
  const plan = (items) => planner.planVisit({ day, items, startAt: at(d, '10:00'), busy: [] });
  rejects(() => plan([]), 400, 'VALIDATION_ERROR');
  rejects(
    () =>
      plan(
        Array.from({ length: 6 }, (_, i) => ({
          serviceId: `74000000-0000-4000-8000-00000000020${i}`,
        })),
      ),
    400,
    'VALIDATION_ERROR',
  );
  rejects(() => plan([{ serviceId: massage }, { serviceId: massage }]), 400, 'VALIDATION_ERROR');
  rejects(() => plan([{ serviceId: MOCK.services.hotStone }]), 404, 'NOT_FOUND');
  rejects(
    () => plan([{ serviceId: massage, staffId: '74000000-0000-4000-8000-000000000299' }]),
    404,
    'NOT_FOUND',
  );
  assert.equal(plan([{ serviceId: massage, staffId: dispatch }]).items[0].staffId, dispatch);
  const staffDays = mockStaffDays(deps.calendar).map((snapshot) => ({
    ...snapshot,
    staff: snapshot.staff.map((member) =>
      member.id === dispatch ? { ...member, serviceIds: [massage] } : member,
    ),
  }));
  const limited = await dayOf({ workforce: new InMemoryWorkforcePlanning(staffDays) });
  rejects(
    () =>
      planner.planVisit({
        day: limited,
        items: [{ serviceId: skinCare, staffId: dispatch }],
        startAt: at(d, '10:00'),
        busy: [],
      }),
    400,
    'VALIDATION_ERROR',
  );
});

test('requested start: real date >= today(VN), on grid, inside the date, not in the past', async () => {
  const day = await dayOf();
  rejects(() => planner.assertBookableDate('2026-11-15', NOW), 400, 'VALIDATION_ERROR');
  rejects(() => planner.assertBookableDate('2026-02-30', NOW), 400, 'VALIDATION_ERROR');
  assert.equal(planner.assertBookableDate('2026-11-16', NOW), '2026-11-16');
  rejects(() => planner.assertBookableStart(day, at(d, '10:05'), NOW), 400, 'VALIDATION_ERROR');
  rejects(() => planner.assertBookableStart(day, at(d1, '10:00'), NOW), 400, 'VALIDATION_ERROR');
  rejects(
    () => planner.assertBookableStart(day, at(d, '10:00'), at(d, '10:15')),
    400,
    'VALIDATION_ERROR',
  );
  assert.doesNotThrow(() => planner.assertBookableStart(day, at(d, '10:00'), at(d, '10:00')));
});

test('reschedule keeps the service list and booked prices, takes the new staff rate (BR13)', async () => {
  // Đổi thứ tự được; bớt, thêm hoặc thay dịch vụ thì không.
  planner.assertSameServices(
    [massage, skinCare],
    [{ serviceId: skinCare }, { serviceId: massage }],
  );
  const changes = [
    [[massage, skinCare], [{ serviceId: massage }]],
    [[massage], [{ serviceId: massage }, { serviceId: skinCare }]],
    [[massage], [{ serviceId: skinCare }]],
  ];
  for (const [booked, requested] of changes)
    rejects(() => planner.assertSameServices(booked, requested), 400, 'VALIDATION_ERROR');
  const repriced = mockCatalogDays(deps.calendar).map((snapshot) => ({
    ...snapshot,
    services: snapshot.services.map((service) =>
      service.id === massage ? { ...service, unitPrice: 550000, commissionRate: 0.07 } : service,
    ),
  }));
  const newDay = await dayOf({ date: d1, catalog: new InMemoryCatalogPlanning(repriced) });
  const plan = planner.planVisit({
    day: newDay,
    items: [{ serviceId: massage, staffId: dispatch }],
    startAt: at(d1, '09:00'),
    busy: [],
  });
  assert.deepEqual([plan.items[0].unitPrice, plan.items[0].serviceCommissionRate], [550000, 0.07]);
  const kept = planner.keepBookedPrices(plan, [
    { serviceId: massage, unitPrice: 500000, serviceCommissionRate: 0.05 },
  ]);
  assert.deepEqual(
    [
      kept.items[0].unitPrice,
      kept.items[0].serviceCommissionRate,
      kept.items[0].staffCommissionRate,
    ],
    [500000, 0.05, null],
  );
});

test('hold TTL vector: active until 9:59.999, expired at exactly 10:00 even without cleanup (BR09)', () => {
  const expiresAt = hold.holdExpiresAt(NOW);
  assert.equal(expiresAt.getTime() - NOW.getTime(), 10 * MIN);
  const row = { expiresAt, releasedAt: null };
  assert.equal(occupancy.isBlocking(row, new Date(NOW.getTime() + 10 * MIN - 1)), true);
  assert.equal(occupancy.isBlocking(row, expiresAt), false);
  assert.equal(occupancy.isBlocking({ expiresAt, releasedAt: NOW }, NOW), false);
  assert.equal(
    occupancy.isBlocking({ expiresAt: null, releasedAt: null }, new Date(8.64e15)),
    true,
  );
  const base = {
    kind: 'STAFF',
    subjectId: lan,
    branchId: MOCK.branches.a1,
    startAt: at(d, '10:00'),
    endAt: at(d, '11:00'),
    releasedAt: null,
  };
  const rows = [
    { ...base, id: 'own', holdId: 'H-own', itemId: null, expiresAt },
    { ...base, id: 'other', holdId: 'H-other', itemId: null, expiresAt },
    { ...base, id: 'item', holdId: null, itemId: 'I-1', expiresAt: null },
    { ...base, id: 'stale', holdId: 'H-stale', itemId: null, expiresAt: NOW },
    { ...base, id: 'released', holdId: 'H-done', itemId: null, expiresAt, releasedAt: NOW },
  ];
  // Lúc consume chỉ bỏ chỗ của chính hold đó; hold khách khác và item vẫn chặn.
  assert.equal(occupancy.busyFrom(rows, NOW, { holdId: 'H-own' }).length, 2);
  assert.equal(occupancy.busyFrom(rows, NOW, { itemIds: ['I-1'] }).length, 2);
});

test('only the owner consumes an unexpired, unreleased, unconsumed hold (BR10, IT04)', () => {
  const state = {
    id: '74000000-0000-4000-8000-000000000001',
    tenantId: MOCK.tenants.a,
    customerId: MOCK.customers.registered,
    branchId: MOCK.branches.a1,
    date: d,
    startAt: at(d, '10:00'),
    endAt: at(d, '11:00'),
    expiresAt: hold.holdExpiresAt(NOW),
    consumedAt: null,
    holdsOccupancy: true,
  };
  const owner = MOCK.customers.registered;
  assert.doesNotThrow(() => hold.assertHoldConsumable(state, owner, NOW));
  rejects(() => hold.assertHoldConsumable(state, MOCK.customers.walkIn, NOW), 404, 'NOT_FOUND');
  rejects(() => hold.assertHoldConsumable(null, owner, NOW), 404, 'NOT_FOUND');
  rejects(() => hold.assertHoldConsumable(state, owner, state.expiresAt), 409, 'SLOT_HOLD_EXPIRED');
  rejects(
    () => hold.assertHoldConsumable({ ...state, consumedAt: NOW }, owner, NOW),
    409,
    'SLOT_HOLD_EXPIRED',
  );
  rejects(
    () => hold.assertHoldConsumable({ ...state, holdsOccupancy: false }, owner, NOW),
    409,
    'SLOT_HOLD_EXPIRED',
  );
  assert.equal(hold.releaseDecision(state, owner, NOW), 'RELEASE');
  assert.equal(hold.releaseDecision(state, owner, state.expiresAt), 'NOTHING_TO_RELEASE');
  rejects(() => hold.releaseDecision(state, MOCK.customers.walkIn, NOW), 404, 'NOT_FOUND');
  rejects(() => hold.releaseDecision({ ...state, consumedAt: NOW }, owner, NOW), 409, 'CONFLICT');
});

const START = at(d, '10:00');
const stateOf = (status, itemStatuses = ['PENDING']) => ({
  status,
  startAt: START,
  endAt: at(d, '11:00'),
  items: itemStatuses.map((itemStatus, index) => ({
    id: `item-${index}`,
    staffId: index === 0 ? lan : dispatch,
    status: itemStatus,
    startAt: START,
    endAt: at(d, '11:00'),
  })),
});

test('self-service 2h boundary vector: exactly 2h allowed, 1 ms less blocked (BR11, IT11)', () => {
  const cases = [
    [2 * HOUR, true],
    [2 * HOUR - 1, false],
    [2 * HOUR - MIN, false],
    [2 * HOUR + MIN, true],
    [-MIN, false],
  ];
  for (const [before, allowed] of cases)
    assert.equal(
      appointment.canSelfService(START, new Date(START.getTime() - before)),
      allowed,
      `${before}`,
    );
  assert.equal(appointment.canSelfService(START, new Date(START.getTime() - 2.5 * HOUR), 3), false);
  assert.equal(appointment.canSelfService(START, new Date(START.getTime() - 3 * HOUR), 3), true);
  const confirmed = stateOf('CONFIRMED');
  assert.doesNotThrow(() =>
    appointment.assertSelfService(confirmed, new Date(START.getTime() - 2 * HOUR)),
  );
  rejects(
    () => appointment.assertSelfService(confirmed, new Date(START.getTime() - 119 * MIN)),
    403,
    'CANCELLATION_WINDOW_CLOSED',
  );
  rejects(
    () => appointment.assertSelfService(stateOf('IN_PROGRESS'), NOW),
    409,
    'APPOINTMENT_INVALID_TRANSITION',
  );
  assert.deepEqual(
    appointment.cancellationPreview(confirmed, new Date(START.getTime() - 2 * HOUR)),
    {
      canSelfCancel: true,
      feeAmount: 0,
      refundAmount: 0,
      hoursUntilStart: 2,
    },
  );
  const late = appointment.cancellationPreview(
    confirmed,
    new Date(START.getTime() - 2 * HOUR + 1000),
  );
  assert.deepEqual([late.canSelfCancel, late.hoursUntilStart], [false, 1.99]);
  assert.equal(
    appointment.cancellationPreview(confirmed, new Date(START.getTime() + 30 * MIN))
      .hoursUntilStart,
    -0.5,
  );
  assert.equal(appointment.cancellationPreview(stateOf('CANCELLED'), NOW).canSelfCancel, false);
});

test('appointment state machine: check-in, cancel, no-show, check-out, terminal (BR12)', () => {
  assert.deepEqual(appointment.created(), {
    kind: 'CREATED',
    fromStatus: null,
    toStatus: 'CONFIRMED',
    reason: null,
  });
  assert.equal(appointment.checkIn(stateOf('CONFIRMED')).toStatus, 'IN_PROGRESS');
  for (const status of ['IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'NO_SHOW']) {
    rejects(() => appointment.checkIn(stateOf(status)), 409, 'APPOINTMENT_INVALID_TRANSITION');
    rejects(
      () => appointment.cancel(stateOf(status), { cause: 'BRANCH', reason: 'KTV nghỉ' }),
      409,
      'APPOINTMENT_INVALID_TRANSITION',
    );
    rejects(
      () => appointment.markNoShow(stateOf(status), START),
      409,
      'APPOINTMENT_INVALID_TRANSITION',
    );
    rejects(
      () => appointment.reschedule(stateOf(status), 'Đổi giờ'),
      409,
      'APPOINTMENT_INVALID_TRANSITION',
    );
  }
  const cancelled = appointment.cancel(stateOf('CONFIRMED', ['PENDING', 'PENDING']), {
    cause: 'BRANCH',
    reason: '  KTV nghỉ đột xuất  ',
  });
  assert.deepEqual(
    [cancelled.toStatus, cancelled.cancellation, cancelled.cancelledItemIds],
    ['CANCELLED', { cause: 'BRANCH', reason: 'KTV nghỉ đột xuất' }, ['item-0', 'item-1']],
  );
  rejects(
    () => appointment.cancel(stateOf('CONFIRMED'), { cause: 'STAFF', reason: 'x' }),
    400,
    'VALIDATION_ERROR',
  );
  rejects(
    () => appointment.cancel(stateOf('CONFIRMED'), { cause: 'CUSTOMER', reason: '   ' }),
    400,
    'VALIDATION_ERROR',
  );
  rejects(
    () => appointment.markNoShow(stateOf('CONFIRMED'), new Date(START.getTime() - 1)),
    409,
    'APPOINTMENT_INVALID_TRANSITION',
  );
  const noShow = appointment.markNoShow(stateOf('CONFIRMED'), START);
  assert.deepEqual(
    [noShow.toStatus, noShow.cancellation],
    ['NO_SHOW', { cause: 'CUSTOMER', reason: 'Khách không đến' }],
  );
  assert.equal(
    appointment.checkOut(stateOf('IN_PROGRESS', ['DONE', 'DONE'])).toStatus,
    'COMPLETED',
  );
  rejects(
    () => appointment.checkOut(stateOf('IN_PROGRESS', ['DONE', 'IN_PROGRESS'])),
    409,
    'ITEMS_NOT_DONE',
  );
  rejects(() => appointment.checkOut(stateOf('IN_PROGRESS', ['CANCELLED'])), 409, 'ITEMS_NOT_DONE');
  rejects(
    () => appointment.checkOut(stateOf('CONFIRMED', ['DONE'])),
    409,
    'APPOINTMENT_INVALID_TRANSITION',
  );
  assert.equal(appointment.reschedule(stateOf('CONFIRMED'), ' Khách bận ').reason, 'Khách bận');
  rejects(() => appointment.reschedule(stateOf('CONFIRMED'), ''), 400, 'VALIDATION_ERROR');
});

test('item status: only after check-in, sequential, staff only own item, DONE once (BR12, IT05)', () => {
  const staffLan = { role: 'STAFF', staffId: lan };
  rejects(
    () => appointment.changeItemStatus(stateOf('CONFIRMED'), 'item-0', 'IN_PROGRESS', staffLan),
    409,
    'APPOINTMENT_INVALID_TRANSITION',
  );
  const running = stateOf('IN_PROGRESS', ['PENDING', 'IN_PROGRESS']);
  assert.deepEqual(appointment.changeItemStatus(running, 'item-0', 'IN_PROGRESS', staffLan), {
    itemId: 'item-0',
    fromStatus: 'PENDING',
    toStatus: 'IN_PROGRESS',
    completed: false,
  });
  rejects(
    () => appointment.changeItemStatus(running, 'item-0', 'DONE', staffLan),
    409,
    'APPOINTMENT_INVALID_TRANSITION',
  );
  // KTV Lan không thấy item của KTV khác; quầy đổi được.
  rejects(
    () => appointment.changeItemStatus(running, 'item-1', 'DONE', staffLan),
    404,
    'NOT_FOUND',
  );
  assert.equal(
    appointment.changeItemStatus(running, 'item-1', 'DONE', { role: 'RECEPTIONIST' }).completed,
    true,
  );
  rejects(
    () =>
      appointment.changeItemStatus(stateOf('IN_PROGRESS', ['DONE']), 'item-0', 'DONE', staffLan),
    409,
    'APPOINTMENT_INVALID_TRANSITION',
  );
  rejects(
    () => appointment.changeItemStatus(running, 'missing', 'DONE', { role: 'BRANCH_MANAGER' }),
    404,
    'NOT_FOUND',
  );
});

test('appointment code, day lock order and counter phone rules (FR-CUST-04)', () => {
  assert.equal(appointment.appointmentCode('2026-11-16', 1), 'APT-20261116-0001');
  assert.equal(appointment.appointmentCode('2026-11-16', 12345), 'APT-20261116-12345');
  assert.deepEqual(
    occupancy
      .dayLocks(MOCK.tenants.a, ['2026-11-18', '2026-11-17', '2026-11-18'])
      .map((lock) => lock.date),
    ['2026-11-17', '2026-11-18'],
  );
  assert.equal(customer.normalizePhone('090 123.45-67'), '0901234567');
  assert.equal(customer.normalizePhone('09012345678'), '09012345678');
  for (const bad of ['+84901234567', '090123456', '090123456789', '1901234567'])
    assert.equal(customer.normalizePhone(bad), null, bad);
  assert.deepEqual(customer.parseCustomerQuery(' 0901 234 567 '), {
    kind: 'PHONE',
    phone: '0901234567',
  });
  assert.deepEqual(customer.parseCustomerQuery('Nguyễn An'), { kind: 'NAME', name: 'Nguyễn An' });
  // Một phần SĐT không được dùng để quét identity toàn hệ thống.
  rejects(() => customer.parseCustomerQuery('09012'), 400, 'VALIDATION_ERROR');
  rejects(() => customer.parseCustomerQuery('   '), 400, 'VALIDATION_ERROR');
});
