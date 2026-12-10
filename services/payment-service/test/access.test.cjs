const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createHmac } = require('node:crypto');
const { verifyAccessToken, HttpIdentityAccess } = require('../dist/infrastructure/access');
const { PaymentError } = require('../dist/domain/errors');

const SECRET = 'a'.repeat(40);
const INTERNAL = 'b'.repeat(40);
const NOW = 1_800_000_000;
const RC = {
  id: '90000000-0000-4000-8000-000000000004',
  email: 'letan.q1@annhien.vn',
  role: 'RECEPTIONIST',
  tenantId: '10000000-0000-4000-8000-000000000001',
  branchId: '20000000-0000-4000-8000-000000000001',
  customerId: null,
  tokenVersion: 1,
};
const TENANT = {
  id: RC.tenantId,
  name: 'An Nhiên',
  subdomain: 'annhien',
  status: 'ACTIVE',
  taxRate: 0.08,
  cancelWindowHours: 2,
};
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function sign(payload, header = { alg: 'HS256', typ: 'JWT' }, secret = SECRET) {
  const body = `${b64(header)}.${b64(payload)}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}
const claims = (extra = {}) => ({ ...RC, sub: RC.id, iat: NOW - 10, exp: NOW + 900, ...extra });
const isError = (status, code) => (e) =>
  e instanceof PaymentError && e.status === status && (!code || e.code === code);

test('verifyAccessToken accepts the token shape identity issues', () => {
  const result = verifyAccessToken(sign(claims()), SECRET, NOW);
  assert.equal(result.sub, RC.id);
  assert.equal(result.role, 'RECEPTIONIST');
});

test('verifyAccessToken rejects tampered, foreign-alg, expired and malformed tokens', () => {
  const good = sign(claims());
  const [h, p, s] = good.split('.');
  const forged = `${h}.${b64(claims({ role: 'BRANCH_MANAGER' }))}.${s}`;
  const cases = {
    forged,
    'wrong secret': sign(claims(), undefined, 'c'.repeat(40)),
    'alg none': `${b64({ alg: 'none', typ: 'JWT' })}.${p}.`,
    'alg HS512 header': sign(claims(), { alg: 'HS512', typ: 'JWT' }),
    expired: sign(claims({ exp: NOW - 1 })),
    'no exp': sign(claims({ exp: undefined })),
    'sub differs from id': sign(claims({ sub: '90000000-0000-4000-8000-000000000099' })),
    'unknown role': sign(claims({ role: 'ROOT' })),
    'two parts': `${h}.${p}`,
    garbage: 'not.a.jwt',
  };
  for (const [name, token] of Object.entries(cases)) {
    assert.throws(
      () => verifyAccessToken(token, SECRET, NOW),
      isError(401, 'UNAUTHENTICATED'),
      name,
    );
  }
});

// Generous default so a slow CI/dev machine never turns a healthy reply into a timeout + retry;
// only the hang case passes a short timeout on purpose.
const IDENTITY_TIMEOUT_MS = 2000;
const HANG_TIMEOUT_MS = 200;
async function withIdentity(handler, run, timeoutMs = IDENTITY_TIMEOUT_MS) {
  const calls = [];
  const server = http.createServer((req, res) => {
    calls.push({ url: req.url, headers: req.headers });
    handler(req, res, calls.length);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const access = new HttpIdentityAccess({
    secret: SECRET,
    internalToken: INTERNAL,
    identityUrl: `http://127.0.0.1:${server.address().port}`,
    timeoutMs,
    nowSeconds: () => NOW,
  });
  try {
    await run(access, calls);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const context = (user = RC, tenant = TENANT) => ({ user, tenant, isActive: true });
const REQUEST_ID = '80000000-0000-4000-8000-000000000001';

test('live check forwards the bearer token and internal token, returns the actor', async () => {
  const token = sign(claims());
  await withIdentity(
    (req, res) => json(res, 200, context()),
    async (access, calls) => {
      const actor = await access.authenticate(`Bearer ${token}`, REQUEST_ID);
      assert.deepEqual(actor, {
        id: RC.id,
        role: 'RECEPTIONIST',
        tenantId: RC.tenantId,
        branchId: RC.branchId,
        customerId: null,
        tenantStatus: 'ACTIVE',
      });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, `/internal/access-context/${RC.id}`);
      assert.equal(calls[0].headers.authorization, `Bearer ${token}`);
      assert.equal(calls[0].headers['x-internal-token'], INTERNAL);
      assert.equal(calls[0].headers['x-request-id'], REQUEST_ID);
    },
  );
});

test('missing or non-bearer authorization fails before calling identity', async () => {
  await withIdentity(
    (req, res) => json(res, 200, context()),
    async (access, calls) => {
      await assert.rejects(access.authenticate(undefined, REQUEST_ID), isError(401));
      await assert.rejects(access.authenticate('Basic abc', REQUEST_ID), isError(401));
      assert.equal(calls.length, 0);
    },
  );
});

test('context that disagrees with the token claims requires a new login', async () => {
  const token = sign(claims());
  for (const user of [
    { ...RC, branchId: '20000000-0000-4000-8000-000000000002' },
    { ...RC, role: 'BRANCH_MANAGER' },
    { ...RC, tokenVersion: 2 },
  ]) {
    await withIdentity(
      (req, res) => json(res, 200, context(user)),
      (access) => assert.rejects(access.authenticate(`Bearer ${token}`, REQUEST_ID), isError(401)),
    );
  }
  await withIdentity(
    (req, res) => json(res, 200, { ...context(), isActive: false }),
    (access) => assert.rejects(access.authenticate(`Bearer ${token}`, REQUEST_ID), isError(401)),
  );
});

test('identity 401/403 are propagated with their code', async () => {
  const token = `Bearer ${sign(claims())}`;
  await withIdentity(
    (req, res) => json(res, 401, { code: 'UNAUTHENTICATED', message: 'x', requestId: REQUEST_ID }),
    (access) =>
      assert.rejects(access.authenticate(token, REQUEST_ID), isError(401, 'UNAUTHENTICATED')),
  );
  await withIdentity(
    (req, res) => json(res, 403, { code: 'TENANT_SUSPENDED', message: 'x', requestId: REQUEST_ID }),
    (access) =>
      assert.rejects(access.authenticate(token, REQUEST_ID), isError(403, 'TENANT_SUSPENDED')),
  );
});

test('GET is retried once on 5xx, then fails as dependency unavailable', async () => {
  const token = `Bearer ${sign(claims())}`;
  await withIdentity(
    (req, res, n) => (n === 1 ? json(res, 502, {}) : json(res, 200, context())),
    async (access, calls) => {
      assert.equal((await access.authenticate(token, REQUEST_ID)).id, RC.id);
      assert.equal(calls.length, 2);
    },
  );
  await withIdentity(
    (req, res) => json(res, 500, {}),
    async (access, calls) => {
      await assert.rejects(
        access.authenticate(token, REQUEST_ID),
        isError(503, 'DEPENDENCY_UNAVAILABLE'),
      );
      assert.equal(calls.length, 2);
    },
  );
});

test('timeout and malformed responses fail closed with 503', async () => {
  const token = `Bearer ${sign(claims())}`;
  await withIdentity(
    () => {},
    (access) => assert.rejects(access.authenticate(token, REQUEST_ID), isError(503)),
    HANG_TIMEOUT_MS,
  );
  await withIdentity(
    (req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{not json');
    },
    (access) => assert.rejects(access.authenticate(token, REQUEST_ID), isError(503)),
  );
});

test('tenant-scoped caller without a live tenant status fails closed', async () => {
  const token = `Bearer ${sign(claims())}`;
  await withIdentity(
    (req, res) => json(res, 200, { user: RC, tenant: null, isActive: true }),
    (access) => assert.rejects(access.authenticate(token, REQUEST_ID), isError(503)),
  );
});

test('redirects are refused so the internal token never leaves identity', async () => {
  const token = `Bearer ${sign(claims())}`;
  await withIdentity(
    (req, res) => {
      res.writeHead(302, { location: 'http://127.0.0.1:1/steal' });
      res.end();
    },
    async (access, calls) => {
      await assert.rejects(access.authenticate(token, REQUEST_ID), isError(503));
      assert.ok(calls.every((c) => c.url.startsWith('/internal/access-context/')));
    },
  );
});

test('constructor refuses weak secrets', () => {
  const ok = { secret: SECRET, internalToken: INTERNAL, identityUrl: 'http://x' };
  assert.throws(() => new HttpIdentityAccess({ ...ok, secret: 'short' }), /JWT_SECRET/);
  assert.throws(() => new HttpIdentityAccess({ ...ok, internalToken: 'short' }), /INTERNAL_TOKEN/);
  assert.throws(() => new HttpIdentityAccess({ ...ok, internalToken: SECRET }), /INTERNAL_TOKEN/);
});
