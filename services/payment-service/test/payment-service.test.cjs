const test = require('node:test');
const assert = require('node:assert/strict');
const { PaymentService } = require('../dist/application/payment-service');
const { PaymentError } = require('../dist/domain/errors');

const TENANT = '10000000-0000-4000-8000-000000000001';
const A1 = '20000000-0000-4000-8000-000000000001';
const A2 = '20000000-0000-4000-8000-000000000002';
const INVOICE = '75000000-0000-4000-8000-000000000901';
const REQUEST_ID = '80000000-0000-4000-8000-000000000001';
const KEY = 'settle-key-0001';
const actor = (role, extra = {}) => ({
  id: '90000000-0000-4000-8000-000000000004',
  role,
  tenantId: role === 'CUSTOMER' ? null : TENANT,
  branchId: ['BRANCH_MANAGER', 'RECEPTIONIST'].includes(role) ? A1 : null,
  customerId: role === 'CUSTOMER' ? '30000000-0000-4000-8000-000000000001' : null,
  tenantStatus: role === 'CUSTOMER' ? null : 'ACTIVE',
  ...extra,
});
const isError = (status, code) => (e) =>
  e instanceof PaymentError && e.status === status && e.code === code;
const PAGE = { page: 1, pageSize: 20 };

function fakeStore(
  locked = { id: INVOICE, status: 'UNPAID', amountDue: '540000.00', customerId: 'c' },
) {
  const log = { contexts: [], calls: [] };
  const tx = {
    invoices: async (filter, page) => {
      log.calls.push(['invoices', filter, page]);
      return { items: [], page: page.page, pageSize: page.pageSize, total: 0 };
    },
    invoice: async () => null,
    lockInvoice: async (branchId, id) => {
      log.calls.push(['lockInvoice', branchId, id]);
      return locked;
    },
    settle: async (invoice, method, actorId, requestId) => {
      log.calls.push(['settle', invoice.id, method, actorId, requestId]);
      return { id: 't1', invoiceId: invoice.id, amount: 540000, method };
    },
    transactions: async (branchId, range, page) => {
      log.calls.push(['transactions', branchId, range, page]);
      return { items: [], page: 1, pageSize: 20, total: 0 };
    },
    audit: async (entry) => log.calls.push(['audit', entry.action, entry.entityId]),
    idempotent: async (request, work) => {
      log.calls.push(['idempotent', request]);
      return work();
    },
  };
  const store = {
    transaction: async (context, work) => {
      log.contexts.push(context);
      return work(tx);
    },
  };
  return { store, log };
}
const service = (store) =>
  new PaymentService(store, { authenticate: async () => actor('RECEPTIONIST') });

test('branch endpoints: only BM/RC of that branch, never TO, ST or CUSTOMER', async () => {
  const { store } = fakeStore();
  const s = service(store);
  for (const role of ['TENANT_OWNER', 'STAFF', 'CUSTOMER', 'SUPER_ADMIN']) {
    await assert.rejects(
      s.branchInvoices(actor(role), A1, undefined, PAGE),
      isError(403, 'FORBIDDEN'),
    );
  }
  await assert.rejects(
    s.branchInvoices(actor('RECEPTIONIST'), A2, undefined, PAGE),
    isError(403, 'FORBIDDEN'),
  );
});

test('branch reads run under the caller tenant/branch RLS context', async () => {
  const { store, log } = fakeStore();
  await service(store).branchInvoices(actor('BRANCH_MANAGER'), A1, INVOICE, PAGE);
  assert.deepEqual(log.contexts[0], {
    role: 'BRANCH_MANAGER',
    tenantId: TENANT,
    branchId: A1,
    customerId: null,
    userId: actor('BRANCH_MANAGER').id,
  });
  assert.deepEqual(log.calls[0], ['invoices', { branchId: A1, appointmentId: INVOICE }, PAGE]);
});

test('invoice detail outside scope is 404', async () => {
  const { store } = fakeStore();
  await assert.rejects(
    service(store).invoiceDetail(actor('RECEPTIONIST'), A1, INVOICE),
    isError(404, 'NOT_FOUND'),
  );
});

test('/me/invoices only for CUSTOMER and filtered by the identity customerId', async () => {
  const { store, log } = fakeStore();
  const s = service(store);
  await assert.rejects(s.myInvoices(actor('RECEPTIONIST'), PAGE), isError(403, 'FORBIDDEN'));
  await assert.rejects(
    s.myInvoices(actor('CUSTOMER', { customerId: null }), PAGE),
    isError(403, 'FORBIDDEN'),
  );
  await s.myInvoices(actor('CUSTOMER'), PAGE);
  const customerId = actor('CUSTOMER').customerId;
  assert.equal(log.contexts.at(-1).role, 'CUSTOMER');
  assert.equal(log.contexts.at(-1).customerId, customerId);
  assert.deepEqual(log.calls.at(-1), ['invoices', { customerId }, PAGE]);
});

test('settle: idempotent 201, server amount, audit, same hash for same body', async () => {
  const { store, log } = fakeStore();
  const s = service(store);
  const result = await s.settle(actor('RECEPTIONIST'), A1, INVOICE, 'CASH', KEY, REQUEST_ID);
  assert.equal(result.amount, 540000);
  const [, request] = log.calls.find((c) => c[0] === 'idempotent');
  assert.equal(request.operation, 'settleInvoice');
  assert.equal(request.status, 201);
  assert.equal(request.key, KEY);
  assert.match(request.hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(
    log.calls.filter((c) => c[0] !== 'idempotent').map((c) => c[0]),
    ['lockInvoice', 'settle', 'audit'],
  );
  const again = fakeStore();
  await service(again.store).settle(actor('RECEPTIONIST'), A1, INVOICE, 'CASH', KEY, REQUEST_ID);
  const card = fakeStore();
  await service(card.store).settle(actor('RECEPTIONIST'), A1, INVOICE, 'CARD', KEY, REQUEST_ID);
  const hashOf = (l) => l.calls.find((c) => c[0] === 'idempotent')[1].hash;
  assert.equal(hashOf(again.log), request.hash);
  assert.notEqual(hashOf(card.log), request.hash);
});

test('settle: paid invoice 409, unknown invoice 404, suspended tenant 403', async () => {
  const paid = fakeStore({ id: INVOICE, status: 'PAID', amountDue: '0.00', customerId: 'c' });
  await assert.rejects(
    service(paid.store).settle(actor('RECEPTIONIST'), A1, INVOICE, 'CASH', KEY, REQUEST_ID),
    isError(409, 'INVOICE_ALREADY_PAID'),
  );
  assert.equal(
    paid.log.calls.some((c) => c[0] === 'settle'),
    false,
  );
  const missing = fakeStore(null);
  await assert.rejects(
    service(missing.store).settle(actor('RECEPTIONIST'), A1, INVOICE, 'CASH', KEY, REQUEST_ID),
    isError(404, 'NOT_FOUND'),
  );
  const suspended = fakeStore();
  await assert.rejects(
    service(suspended.store).settle(
      actor('RECEPTIONIST', { tenantStatus: 'SUSPENDED' }),
      A1,
      INVOICE,
      'CASH',
      KEY,
      REQUEST_ID,
    ),
    isError(403, 'TENANT_SUSPENDED'),
  );
  assert.equal(suspended.log.contexts.length, 0);
});

test('transactions: VN calendar days become a UTC half-open range', async () => {
  const { store, log } = fakeStore();
  await service(store).transactions(actor('RECEPTIONIST'), A1, '2026-11-16', '2026-11-17', PAGE);
  const [, branchId, range] = log.calls[0];
  assert.equal(branchId, A1);
  assert.equal(range.from.toISOString(), '2026-11-15T17:00:00.000Z');
  assert.equal(range.to.toISOString(), '2026-11-17T17:00:00.000Z');
});

test('transactions: invalid or reversed dates are 400', async () => {
  const { store } = fakeStore();
  const s = service(store);
  for (const [from, to] of [
    ['2026-02-30', '2026-03-01'],
    ['2026-11-16', '16-11-2026'],
    ['0050-01-01', '2026-11-16'],
    ['2026-11-17', '2026-11-16'],
    [undefined, '2026-11-16'],
  ]) {
    await assert.rejects(
      s.transactions(actor('RECEPTIONIST'), A1, from, to, PAGE),
      isError(400, 'VALIDATION_ERROR'),
      `${from}..${to}`,
    );
  }
});
