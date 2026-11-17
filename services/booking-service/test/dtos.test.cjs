// DTO HTTP booking: đúng schema OpenAPI 1.0.1 và không lộ dữ liệu nội bộ (architecture §5, ADR14).
const test = require('node:test');
const assert = require('node:assert/strict');
const { assertContract, contract, openApi } = require('./contract-schemas.cjs');
const dtos = require('../dist/presentation/dtos');
const { BookingError } = require('../dist/domain/errors');
const { cancellationPreview } = require('../dist/domain/appointment');
const { MOCK } = require('../dist/infrastructure/mock/fixtures');

const item = (n, overrides = {}) => ({
  id: `74000000-0000-4000-8000-00000000030${n}`,
  serviceId: MOCK.services.massage,
  serviceName: 'Massage thư giãn 60 phút',
  staffId: MOCK.staff.lan,
  staffName: 'KTV Lan',
  resourceIds: [MOCK.resources.roomA1],
  unitPrice: 500000,
  serviceCommissionRate: 0.05,
  staffCommissionRate: 0.1,
  startAt: new Date('2026-11-17T03:00:00Z'),
  endAt: new Date('2026-11-17T04:00:00Z'),
  status: 'PENDING',
  version: 1,
  ...overrides,
});
const appointment = {
  id: '74000000-0000-4000-8000-000000000310',
  code: 'APT-20261117-0001',
  tenantId: MOCK.tenants.a,
  branchId: MOCK.branches.a1,
  customerId: MOCK.customers.registered,
  customerName: 'Nguyễn An',
  customerPhone: '0901234567',
  customerEmail: 'khach@example.com',
  startAt: new Date('2026-11-17T03:00:00Z'),
  endAt: new Date('2026-11-17T04:45:00Z'),
  status: 'CONFIRMED',
  items: [
    item(1),
    item(2, {
      serviceId: MOCK.services.skinCare,
      serviceName: 'Chăm sóc da cơ bản',
      resourceIds: [MOCK.resources.roomA1, MOCK.resources.deviceA1],
      unitPrice: 300000,
      serviceCommissionRate: null,
      startAt: new Date('2026-11-17T04:00:00Z'),
      endAt: new Date('2026-11-17T04:45:00Z'),
    }),
  ],
  depositMode: 'NONE',
  depositAmount: 0,
  taxRate: 0.08,
  note: null,
  bookedBy: MOCK.users.customer,
  cancellation: null,
  version: 1,
};
const LEAKS = /CommissionRate|customerPhone|"cancellation|bookedBy|healthNotes/;

test('appointment DTO matches the contract and never exposes commission rates or phone', () => {
  const dto = dtos.toAppointmentDto(appointment);
  assertContract('booking', 'Appointment', dto);
  assert.deepEqual(Object.keys(dto.items[0]), [
    'id',
    'serviceId',
    'serviceName',
    'staffId',
    'staffName',
    'resourceIds',
    'unitPrice',
    'startAt',
    'endAt',
    'status',
  ]);
  assert.equal(dto.startAt, '2026-11-17T03:00:00Z');
  assert.doesNotMatch(JSON.stringify(dto), LEAKS);
  // Schema contract tự chặn rate nội bộ (additionalProperties=false): mapper phải whitelist.
  const leaked = { ...dto, items: [{ ...dto.items[0], staffCommissionRate: 0.1 }] };
  assert.equal(contract('booking')('Appointment', leaked).ok, false);
  // Khớp đúng ví dụ bookHold của contract khi cùng dữ liệu.
  const example =
    openApi('booking').paths['/me/appointments'].post.responses['201'].content['application/json']
      .example;
  assert.deepEqual(Object.keys(dto).sort(), Object.keys(example).sort());
});

test('hold, slot, assigned item, history and preview DTOs match the contract', () => {
  const hold = dtos.toHoldDto({
    id: '74000000-0000-4000-8000-000000000320',
    tenantId: MOCK.tenants.a,
    customerId: MOCK.customers.registered,
    branchId: MOCK.branches.a1,
    date: '2026-11-17',
    startAt: appointment.startAt,
    endAt: appointment.endAt,
    expiresAt: new Date('2026-11-16T01:10:00Z'),
    consumedAt: null,
    catalogRevision: 1,
    workforceRevision: 1,
    taxRate: 0.08,
    items: appointment.items.map(({ status: _status, version: _version, ...rest }) => rest),
  });
  assertContract('booking', 'Hold', hold);
  assert.ok(hold.items.every((entry) => entry.status === 'PENDING'));
  assert.doesNotMatch(JSON.stringify(hold), /CommissionRate|tenantId|customerId|Revision/);
  assertContract(
    'booking',
    'Slot',
    dtos.toSlotDto({ startAt: appointment.startAt, endAt: appointment.endAt }),
  );
  const assigned = dtos.toAssignedItemDto(appointment.items[0], appointment);
  assertContract('booking', 'AssignedAppointmentItem', assigned);
  assert.doesNotMatch(JSON.stringify(assigned), /CommissionRate|customerPhone|customerEmail/);
  assertContract(
    'booking',
    'History',
    dtos.toHistoryDto({
      id: '74000000-0000-4000-8000-000000000330',
      appointmentId: appointment.id,
      kind: 'CREATED',
      fromStatus: null,
      toStatus: 'CONFIRMED',
      actorId: MOCK.users.customer,
      reason: null,
      createdAt: new Date('2026-11-16T01:05:00Z'),
    }),
  );
  const preview = dtos.toCancellationPreviewDto(
    cancellationPreview(appointment, new Date('2026-11-17T01:00:00Z')),
  );
  assertContract('booking', 'CancellationPreview', preview);
  assert.deepEqual(preview, {
    canSelfCancel: true,
    feeAmount: 0,
    refundAmount: 0,
    hoursUntilStart: 2,
  });
});

test('counter customer lookup is minimal: id/fullName/phone with email null (ADR14)', () => {
  const snapshot = {
    id: MOCK.customers.registered,
    fullName: 'Nguyễn An',
    phone: '0901234567',
    email: 'khach@example.com',
  };
  const counter = dtos.toCustomerDto(snapshot, 'COUNTER');
  assertContract('booking', 'Customer', counter);
  assert.deepEqual(counter, { ...snapshot, email: null });
  assert.equal(dtos.toCustomerDto(snapshot, 'SELF').email, 'khach@example.com');
  const page = dtos.toPageDto({ items: [snapshot], page: 1, pageSize: 20, total: 1 }, (c) =>
    dtos.toCustomerDto(c, 'COUNTER'),
  );
  assert.deepEqual(page, { items: [counter], page: 1, pageSize: 20, total: 1 });
});

test('error DTO follows {code,message,requestId,details?}', () => {
  const requestId = '74000000-0000-4000-8000-000000000340';
  const plain = dtos.toErrorDto(
    new BookingError(409, 'SLOT_TAKEN', 'Khung giờ không còn trống'),
    requestId,
  );
  assertContract('booking', 'Error', plain);
  assert.equal('details' in plain, false);
  const invalid = dtos.toErrorDto(
    new BookingError(400, 'VALIDATION_ERROR', 'Sai', [{ field: 'items', message: 'Sai' }]),
    requestId,
  );
  assertContract('booking', 'Error', invalid);
  assert.deepEqual(invalid.details, [{ field: 'items', message: 'Sai' }]);
});
