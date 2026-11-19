// Exercise actual Nest transport with fake application ports: routing, validation and response DTOs.
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { Module, ValidationPipe } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { BookingController } = require('../dist/presentation/controller');
const { BookingService } = require('../dist/application/booking-service');
const { BookingLifecycleService } = require('../dist/application/lifecycle-service');
const { CustomerSearchService } = require('../dist/application/customer-search');
const { BookingError } = require('../dist/domain/errors');
const { validationError } = require('../dist/presentation/requests');
const { toErrorDto } = require('../dist/presentation/dtos');
const { assertContract, openApi } = require('./contract-schemas.cjs');
const { MOCK } = require('../dist/infrastructure/mock/fixtures');

const APT = '74000000-0000-4000-8000-000000000711';
const ITEM = '74000000-0000-4000-8000-000000000712';
const REQ = '74000000-0000-4000-8000-000000000713';
const appointment = {
  id: APT,
  code: 'APT-20261117-0001',
  tenantId: MOCK.tenants.a,
  branchId: MOCK.branches.a1,
  customerId: MOCK.customers.registered,
  customerName: 'Khách tại quầy',
  customerPhone: '0901234567',
  customerEmail: null,
  startAt: new Date('2026-11-17T02:00:00Z'),
  endAt: new Date('2026-11-17T03:00:00Z'),
  status: 'CONFIRMED',
  items: [
    {
      id: ITEM,
      serviceId: MOCK.services.massage,
      serviceName: 'Massage',
      staffId: MOCK.staff.lan,
      staffName: 'Lan',
      resourceIds: [MOCK.resources.roomA1],
      unitPrice: 500000,
      serviceCommissionRate: 0.05,
      staffCommissionRate: 0.1,
      startAt: new Date('2026-11-17T02:00:00Z'),
      endAt: new Date('2026-11-17T03:00:00Z'),
      status: 'PENDING',
      version: 1,
    },
  ],
  depositMode: 'NONE',
  depositAmount: 0,
  taxRate: 0.08,
  note: null,
  bookedBy: MOCK.users.receptionistA1,
  cancellation: null,
  version: 1,
};

test('all booking OpenAPI operations are wired, body/query validation is strict, checkout returns 202', async () => {
  const calls = [];
  const actor = { id: MOCK.users.receptionistA1, role: 'RECEPTIONIST' };
  const page = { items: [appointment], page: 1, pageSize: 20, total: 1 };
  const proxy = (methods) =>
    new Proxy(methods, {
      get(target, prop) {
        if (!(prop in target)) return undefined;
        return async (...args) => {
          calls.push({ method: prop, args });
          return target[prop](...args);
        };
      },
    });
  const lifecycle = proxy({
    myAppointments: () => page,
    myAppointment: () => appointment,
    branchAppointments: () => page,
    branchAppointment: () => appointment,
    history: () => ({
      ...page,
      items: [
        {
          id: ITEM,
          appointmentId: APT,
          kind: 'CREATED',
          fromStatus: null,
          toStatus: 'CONFIRMED',
          actorId: actor.id,
          reason: null,
          createdAt: new Date('2026-11-16T01:00:00Z'),
        },
      ],
    }),
    cancellationPreview: () => ({
      canSelfCancel: true,
      feeAmount: 0,
      refundAmount: 0,
      hoursUntilStart: 25,
    }),
    rescheduleSlots: () => [{ startAt: appointment.startAt, endAt: appointment.endAt }],
    reschedule: (_a, _id, _body, _meta, present) => ({ status: 200, body: present(appointment) }),
    cancel: (_a, _id, _body, _meta, present) => ({
      status: 200,
      body: present({ ...appointment, status: 'CANCELLED' }),
    }),
    checkIn: (_a, _b, _id, _meta, present) => ({
      status: 200,
      body: present({ ...appointment, status: 'IN_PROGRESS' }),
    }),
    noShow: (_a, _b, _id, _meta, present) => ({
      status: 200,
      body: present({ ...appointment, status: 'NO_SHOW' }),
    }),
    checkOut: (_a, _b, _id, _meta, present) => ({
      status: 202,
      body: present({ ...appointment, status: 'COMPLETED' }),
    }),
    itemStatus: (_a, _id, _status, _meta, present) => ({ status: 200, body: present(appointment) }),
    myAppointmentItems: () => ({ ...page, items: [{ item: appointment.items[0], appointment }] }),
  });
  const customers = proxy({
    search: () => ({
      ...page,
      items: [
        {
          id: appointment.customerId,
          fullName: 'Khách',
          phone: '0901234567',
          email: 'must-be-hidden@example.com',
        },
      ],
    }),
    createWalkIn: (_a, _branch, body, _meta, present) => ({
      status: 201,
      body: present({ id: appointment.customerId, ...body, email: null }),
    }),
  });
  class TestModule {}
  Module({
    controllers: [BookingController],
    providers: [
      {
        provide: BookingService,
        useValue: {
          authenticate: async (token) => {
            if (token !== 'Bearer valid')
              throw new BookingError(401, 'UNAUTHENTICATED', 'Chưa đăng nhập');
            return actor;
          },
        },
      },
      { provide: BookingLifecycleService, useValue: lifecycle },
      { provide: CustomerSearchService, useValue: customers },
    ],
  })(TestModule);
  const app = await NestFactory.create(TestModule, { logger: false });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: validationError,
    }),
  );
  app.useGlobalFilters({
    catch(error, host) {
      const res = host.switchToHttp().getResponse();
      res
        .status(error.status ?? 500)
        .json(error instanceof BookingError ? toErrorDto(error, REQ) : { message: error.message });
    },
  });
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const request = async (method, path, body, headers = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: 'Bearer valid',
        'idempotency-key': 'http-test-key-1',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const branch = `/branches/${appointment.branchId}/appointments/${APT}`;
  try {
    // Compare decorator registration to the frozen contract, including verbs (not only paths).
    const registered = [];
    const methodName = { 0: 'get', 1: 'post', 2: 'put', 3: 'delete', 4: 'patch' };
    for (const name of Object.getOwnPropertyNames(BookingController.prototype)) {
      const method = BookingController.prototype[name];
      if (typeof method !== 'function') continue;
      const verb = Reflect.getMetadata('method', method);
      const path = Reflect.getMetadata('path', method);
      if (verb === undefined || path === undefined) continue;
      registered.push(`${methodName[verb]} /${path.replace(/:([A-Za-z]+)/g, '{$1}')}`);
    }
    const expected = Object.entries(openApi('booking').paths).flatMap(([p, methods]) =>
      Object.entries(methods)
        .filter(([, value]) => value.operationId)
        .map(([m]) => `${m} ${p}`),
    );
    assert.deepEqual(registered.sort(), expected.sort());
    const mine = await request('GET', '/me/appointments?page=2&pageSize=3');
    assert.equal(mine.status, 200);
    assert.equal(calls.at(-1).method, 'myAppointments');
    assert.deepEqual(calls.at(-1).args.slice(1), [2, 3]);
    assertContract('booking', 'Appointment', mine.body.items[0]);
    for (const path of [
      '/me/appointments?page=0',
      '/me/appointments?pageSize=101',
      '/me/appointments?page=1&page=2',
      '/me/appointments?customerId=fake',
    ])
      assert.equal((await request('GET', path)).status, 400, path);
    assert.equal(
      (await request('GET', `/me/appointments/${APT}`, undefined, { authorization: '' })).status,
      401,
    );
    assert.equal((await request('POST', `${branch}/check-in`)).status, 200);
    assert.equal((await request('POST', `${branch}/no-show`)).status, 200);
    assert.equal(
      (await request('POST', `${branch}/check-in`, { tenantId: MOCK.tenants.b })).status,
      400,
    );
    const checkout = await request('POST', `${branch}/check-out`);
    assert.equal(checkout.status, 202);
    assertContract('booking', 'CheckoutResult', checkout.body);
    assert.equal(checkout.body.invoiceStatus, 'PROCESSING');
    assert.equal(
      checkout.body.pollUrl,
      `/api/payment/branches/${appointment.branchId}/invoices?appointmentId=${APT}`,
    );
    assert.doesNotMatch(JSON.stringify(checkout.body), /CommissionRate|customerPhone|bookedBy/);
    const lookup = await request('GET', `/branches/${appointment.branchId}/customers?q=0901234567`);
    assert.equal(lookup.status, 200);
    assert.equal(lookup.body.items[0].email, null);
    for (const [method, path, body] of [
      ['POST', `/me/appointments/${APT}/cancel`, { reason: 'Khách bận', cause: 'BRANCH' }],
      ['POST', `${branch}/cancel`, { cause: 'ANY', reason: 'x' }],
      ['POST', `${branch}/cancel`, { cause: 'CUSTOMER', reason: '' }],
      ['PATCH', `${branch}/items/${ITEM}/status`, { status: 'PENDING' }],
      [
        'PATCH',
        `/me/appointment-items/${ITEM}/status`,
        { status: 'DONE', staffId: MOCK.staff.lan },
      ],
      [
        'PUT',
        branch,
        {
          date: '2026-11-17',
          startAt: '2026-11-17T02:00:00Z',
          items: [{ serviceId: MOCK.services.massage }],
          reason: 'x',
          note: 'not in contract',
        },
      ],
      [
        'POST',
        `/branches/${appointment.branchId}/walk-in-customers`,
        { fullName: 'Khách', phone: '+84901234567' },
      ],
    ])
      assert.equal((await request(method, path, body)).status, 400, path);
    assert.equal(
      (await request('PATCH', `/me/appointment-items/${ITEM}/status`, { status: 'DONE' })).status,
      200,
    );
    assert.equal(
      (await request('POST', `/me/appointments/${APT}/cancel`, { reason: 'Khách bận' })).status,
      200,
    );
    assert.deepEqual(calls.at(-1).args[2], { cause: 'CUSTOMER', reason: 'Khách bận' });
  } finally {
    await app.close();
  }
});
