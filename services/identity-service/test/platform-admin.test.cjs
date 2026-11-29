const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const {
  assertPlatformAdmin,
  assertTenantManager,
  assertTenantAction,
  adminReason,
} = require('../dist/domain/platform-admin');
const { PrivateDocuments } = require('../dist/infrastructure/private-documents');
const { PlatformAdminService } = require('../dist/application/platform-admin-service');
const actor = {
  id: '90000000-0000-4000-8000-000000000001',
  role: 'SUPER_ADMIN',
  tenantId: null,
  branchId: null,
};
const code = (expected) => (e) => e.code === expected;
test('platform role requires global SA scope; manager requires tenant', () => {
  assert.doesNotThrow(() => assertPlatformAdmin(actor));
  for (const a of [
    { ...actor, role: 'TENANT_OWNER' },
    { ...actor, tenantId: 'x' },
    { ...actor, branchId: 'x' },
  ])
    assert.throws(() => assertPlatformAdmin(a), code('FORBIDDEN'));
  assert.throws(() => assertTenantManager({ ...actor, role: 'TENANT_OWNER' }), code('FORBIDDEN'));
  assert.doesNotThrow(() =>
    assertTenantManager({ ...actor, role: 'BRANCH_MANAGER', tenantId: 'x' }),
  );
});
test('review requires legal document and pending review; resume requires valid term', () => {
  const t = { status: 'PENDING', reviewPending: true, legal: null, subscription: null };
  assert.throws(
    () => assertTenantAction(t, 'approve', new Date()),
    code('LEGAL_DOCUMENT_REQUIRED'),
  );
  assert.doesNotThrow(() => assertTenantAction({ ...t, legal: {} }, 'approve', new Date()));
  assert.throws(
    () => assertTenantAction({ ...t, reviewPending: false }, 'reject', new Date()),
    code('TENANT_INVALID_TRANSITION'),
  );
  assert.throws(
    () => assertTenantAction({ ...t, status: 'SUSPENDED', legal: {} }, 'resume', new Date()),
    code('SUBSCRIPTION_EXPIRED'),
  );
  assert.doesNotThrow(() =>
    assertTenantAction(
      { ...t, status: 'SUSPENDED', legal: {}, subscription: { endAt: '2099-01-01T00:00:00Z' } },
      'resume',
      new Date(),
    ),
  );
  assert.throws(
    () => assertTenantAction(t, 'suspend', new Date()),
    code('TENANT_INVALID_TRANSITION'),
  );
});
test('administrative decisions always need a bounded nonblank reason', () => {
  assert.equal(adminReason('  Đối chiếu đầy đủ  '), 'Đối chiếu đầy đủ');
  for (const value of [' ', 'x'.repeat(501)])
    assert.throws(() => adminReason(value), code('VALIDATION_ERROR'));
});
test('private document storage checks bytes, bounds and traversal and preserves exact content', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'spa-private-doc-test-'));
  try {
    const store = new PrivateDocuments(dir);
    for (const bytes of [
      Buffer.from('<script>alert(1)</script>'),
      Buffer.alloc(10485761),
      Buffer.alloc(3),
    ])
      await assert.rejects(store.put(bytes), code('INVALID_DOCUMENT'));
    const bytes = Buffer.from('%PDF-1.7\nprivate test document');
    const saved = await store.put(bytes);
    assert.equal(saved.mimeType, 'application/pdf');
    assert.equal(saved.sha256.length, 64);
    assert.deepEqual(await store.read(saved.key), bytes);
    await assert.rejects(store.read('../secret'), code('NOT_FOUND'));
    await store.remove(saved.key);
    await assert.rejects(store.read(saved.key), code('NOT_FOUND'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test('approval without explicit legal verification cannot enter a transaction', () => {
  const service = new PlatformAdminService(
    {
      transaction() {
        throw Error('unexpected transaction');
      },
    },
    {},
    {},
    {},
    {},
  );
  assert.throws(
    () => service.tenantAction(actor, 'id', 'approve', 'Checked', false, 'key', 'rid'),
    code('LEGAL_VERIFICATION_REQUIRED'),
  );
});
test('BM cannot create manager or cross-branch staff; catalog lookup precedes writes', async () => {
  let touched = false;
  const service = new PlatformAdminService(
    {
      transaction() {
        touched = true;
      },
    },
    {},
    {},
    {},
    {
      branch() {
        throw Error('catalog unavailable');
      },
    },
  );
  const bm = { ...actor, role: 'BRANCH_MANAGER', tenantId: 'tenant', branchId: 'own' };
  await assert.rejects(
    service.createStaff(bm, { role: 'BRANCH_MANAGER', branchId: 'own' }, 'key', 'rid', 'token'),
    code('FORBIDDEN'),
  );
  await assert.rejects(
    service.createStaff(bm, { role: 'STAFF', branchId: 'other' }, 'key', 'rid', 'token'),
    code('FORBIDDEN'),
  );
  await assert.rejects(
    service.createStaff(bm, { role: 'STAFF', branchId: 'own' }, 'key', 'rid', 'token'),
    /catalog unavailable/,
  );
  assert.equal(touched, false);
});

test('an unexpired tenant may resubmit legal documents on its existing retired plan', async () => {
  const old = {
    id: 'tenant',
    status: 'ACTIVE',
    legal: {},
    subscription: { planId: 'retired', endAt: '2099-01-01T00:00:00Z' },
  };
  let saved = false;
  const tx = {
    idempotent: (_a, _op, _key, _hash, _status, work) => work(),
    tenant: async () => old,
    plan: async () => ({ id: 'retired', isActive: false }),
    updateApplication: async () => {
      saved = true;
      return old;
    },
    recordAudit: async () => {},
  };
  const service = new PlatformAdminService(
    { transaction: (_a, work) => work(tx) },
    { hash: () => 'hash' },
    {},
    { put: async () => ({ key: 'private', sha256: 'digest' }) },
    {},
  );
  await service.resubmit(
    { ...actor, role: 'TENANT_OWNER', tenantId: 'tenant' },
    { planId: 'retired' },
    Buffer.from('fixture'),
    'key',
    'rid',
  );
  assert.equal(saved, true);
});
