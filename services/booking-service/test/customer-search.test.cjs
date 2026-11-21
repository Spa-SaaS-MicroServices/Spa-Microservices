// ADR14/FR-CUST-04 use-case tests. Fake ports giữ ranh giới DB và HTTP độc lập.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { CustomerSearchService } = require('../dist/application/customer-search');
const { BookingError } = require('../dist/domain/errors');

const T = randomUUID();
const B = randomUUID();
const U = randomUUID();
const actor = {
  id: U,
  role: 'RECEPTIONIST',
  tenantId: T,
  branchId: B,
  customerId: null,
  tenant: { id: T, status: 'ACTIVE' },
  bearerToken: 'unit.actor.jwt',
};
const profile = (name, extra = {}) => ({
  id: randomUUID(),
  fullName: name,
  phone: '0933000001',
  email: 'private@example.com',
  healthNotes: 'Thông tin riêng không được trả',
  ...extra,
});
const pagination = { page: 1, pageSize: 20 };
const empty = { ...pagination, items: [], total: 0 };
const meta = () => ({ key: randomUUID(), requestId: randomUUID() });
async function rejects(promise, status, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof BookingError, String(error));
    assert.deepEqual([error.status, error.code], [status, code]);
    return true;
  });
}
function harness({ local = empty, remote = empty } = {}) {
  const calls = [];
  const service = new CustomerSearchService({
    store: {
      searchBranchCustomers: async (...args) => {
        calls.push({ operation: 'local', args });
        return local;
      },
    },
    identity: {
      searchCustomers: async (...args) => {
        calls.push({ operation: 'remote', args });
        return remote;
      },
    },
  });
  const search = (q, page = pagination, who = actor, branchId = B) =>
    service.search(who, branchId, { q, ...page }, randomUUID());
  return { search, calls };
}

test('name search stays local and whitelists response fields even when an adapter returns private data', async () => {
  const customer = profile('Nguyễn An');
  const { search, calls } = harness({ local: { ...empty, items: [customer], total: 1 } });
  const result = await search('Nguyễn');
  assert.deepEqual(result.items, [
    { id: customer.id, fullName: 'Nguyễn An', phone: customer.phone, email: null },
  ]);
  assert.deepEqual(
    calls.map((call) => call.operation),
    ['local'],
  );
  assert.deepEqual(calls[0].args[1].query, { kind: 'NAME', name: 'Nguyễn' });
  const missing = harness();
  assert.deepEqual(await missing.search('Không có tên'), empty);
  assert.deepEqual(
    missing.calls.map((call) => call.operation),
    ['local'],
  );
});

test('local exact-phone matches suppress global lookup, including an empty page beyond the last local result', async () => {
  const customer = profile('Khách local');
  const found = harness({ local: { ...empty, items: [customer], total: 1 } });
  assert.equal((await found.search('0933.000.001')).total, 1);
  assert.deepEqual(
    found.calls.map((call) => call.operation),
    ['local'],
  );
  assert.deepEqual(found.calls[0].args[1].query, { kind: 'PHONE', phone: '0933000001' });
  const beyond = harness({ local: { items: [], total: 1, page: 2, pageSize: 1 } });
  assert.deepEqual(await beyond.search('0933000001', { page: 2, pageSize: 1 }), {
    items: [],
    total: 1,
    page: 2,
    pageSize: 1,
  });
  assert.deepEqual(
    beyond.calls.map((call) => call.operation),
    ['local'],
  );
});

test('no local phone match falls back with actor scope and preserves every global profile and pagination', async () => {
  const customers = [profile('Hồ sơ 1'), profile('Hồ sơ 2')];
  const { search, calls } = harness({ remote: { ...empty, items: customers, total: 3 } });
  const result = await search('0933000001');
  assert.deepEqual(result, {
    ...empty,
    total: 3,
    items: customers.map((customer) => ({
      id: customer.id,
      fullName: customer.fullName,
      phone: customer.phone,
      email: null,
    })),
  });
  assert.deepEqual(
    calls.map((call) => call.operation),
    ['local', 'remote'],
  );
  const [query, context] = calls[1].args;
  assert.deepEqual(query, { tenantId: T, branchId: B, phone: '0933000001', ...pagination });
  assert.equal(context.bearerToken, actor.bearerToken);
  assert.ok(context.requestId);
});

test('scope, phone, and pagination validation run before accessing either dependency', async () => {
  const { search, calls } = harness();
  for (const role of ['CUSTOMER', 'STAFF', 'TENANT_OWNER', 'SUPER_ADMIN'])
    await rejects(search('Nguyễn', pagination, { ...actor, role }), 403, 'FORBIDDEN');
  await rejects(search('Nguyễn', pagination, actor, randomUUID()), 403, 'FORBIDDEN');
  await rejects(search('0933'), 400, 'VALIDATION_ERROR');
  await rejects(search('+84933000001'), 400, 'VALIDATION_ERROR');
  await rejects(search('Nguyễn', { page: 0, pageSize: 20 }), 400, 'VALIDATION_ERROR');
  await rejects(search('Nguyễn', { page: 1, pageSize: 101 }), 400, 'VALIDATION_ERROR');
  await rejects(
    search('Nguyễn', pagination, { ...actor, tenant: { id: T, status: 'SUSPENDED' } }),
    403,
    'TENANT_SUSPENDED',
  );
  assert.deepEqual(calls, []);
});

test('walk-in creates a fresh profile per key; a failed local commit reuses the same remote key outside the transaction', async () => {
  const remoteByKey = new Map();
  const storedByKey = new Map();
  const remoteCalls = [];
  let inTransaction = false;
  let failCommit = true;
  const service = new CustomerSearchService({
    store: {
      storedOutcome: async (request) => storedByKey.get(request.key) ?? null,
      transaction: async (_context, work) => {
        inTransaction = true;
        let pending;
        try {
          const result = await work({
            idempotent: async (request, mutate) => {
              pending = { request, result: await mutate() };
              return pending.result;
            },
          });
          if (failCommit) throw new Error('local commit failed');
          storedByKey.set(pending.request.key, pending.result);
          return result;
        } finally {
          inTransaction = false;
        }
      },
    },
    identity: {
      createWalkIn: async (input, key, context) => {
        assert.equal(inTransaction, false, 'không HTTP khi đang giữ khóa local');
        remoteCalls.push({ input, key, context });
        const body = JSON.stringify(input);
        const stored = remoteByKey.get(key);
        if (stored && stored.body !== body)
          throw new BookingError(409, 'IDEMPOTENCY_CONFLICT', 'Khác nội dung');
        if (!stored)
          remoteByKey.set(key, { body, customer: profile(input.fullName, { phone: input.phone }) });
        return remoteByKey.get(key).customer;
      },
    },
  });
  const input = { fullName: ' Khách mới ', phone: '0933000001' };
  const request = meta();
  const present = (customer) => customer;
  await assert.rejects(
    service.createWalkIn(actor, B, input, request, present),
    /local commit failed/,
  );
  await rejects(
    service.createWalkIn(actor, B, { ...input, fullName: 'Khách khác' }, request, present),
    409,
    'IDEMPOTENCY_CONFLICT',
  );
  failCommit = false;
  const first = await service.createWalkIn(actor, B, input, request, present);
  assert.equal(first.status, 201);
  assert.equal(first.body.fullName, 'Khách mới');
  assert.equal(first.body.email, null);
  assert.equal(Object.hasOwn(first.body, 'healthNotes'), false);
  assert.equal(remoteByKey.size, 1);
  assert.equal(
    new Set(remoteCalls.map((call) => call.key)).size,
    1,
    'remote key không chứa body hoặc requestId',
  );
  assert.equal(remoteCalls[0].context.bearerToken, actor.bearerToken);
  const count = remoteCalls.length;
  assert.deepEqual(await service.createWalkIn(actor, B, input, request, present), first);
  assert.equal(remoteCalls.length, count, 'replay DONE không gọi lại identity');
  const second = await service.createWalkIn(actor, B, input, meta(), present);
  assert.notEqual(second.body.id, first.body.id, 'cùng SĐT không tự gộp profile');
  assert.equal(remoteByKey.size, 2);
});
