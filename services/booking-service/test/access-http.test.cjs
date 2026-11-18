// Unit: xác thực JWT HS256 + access-context live (architecture §4) và adapter HTTP nội bộ tới
// catalog/workforce/identity (contracts README: timeout, retry GET, map lỗi, không redirect).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createHmac } = require('node:crypto');
const { BookingError } = require('../dist/domain/errors');
const { verifyAccessToken, JwtAccess } = require('../dist/infrastructure/access');
const {
  InternalServiceClient,
  HttpCatalogPlanning,
  HttpIdentity,
} = require('../dist/infrastructure/http/dependencies');
const { InMemoryIdentity } = require('../dist/infrastructure/mock/dependencies');
const {
  MOCK,
  MOCK_USERS,
  mockCatalogDays,
  mockCalendar,
} = require('../dist/infrastructure/mock/fixtures');

const SECRET = 'booking-unit-test-secret-0123456789abcdef';
const INTERNAL = 'booking-unit-internal-token-0123456789abcdef';
const NOW = 1_800_000_000;
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function sign(claims, { secret = SECRET, header = { alg: 'HS256', typ: 'JWT' } } = {}) {
  const head = b64(header);
  const body = b64(claims);
  const signature = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${signature}`;
}
const userClaims = (id, extra = {}) => {
  const user = MOCK_USERS.find((candidate) => candidate.id === id);
  return { ...user, sub: user.id, iat: NOW - 10, exp: NOW + 900, ...extra };
};
function rejectsWith(fn, status, code) {
  return assert.rejects(fn, (error) => {
    assert.ok(error instanceof BookingError, String(error));
    assert.equal(error.status, status);
    assert.equal(error.code, code);
    return true;
  });
}
const throwsWith = (fn, status, code) =>
  assert.throws(
    fn,
    (error) => error instanceof BookingError && error.status === status && error.code === code,
  );

test('access token: fixed HS256, signature, expiry, issuer/audience when present, claim shapes', () => {
  const claims = userClaims(MOCK.users.customer);
  assert.equal(verifyAccessToken(sign(claims), SECRET, NOW).customerId, MOCK.customers.registered);
  assert.equal(
    verifyAccessToken(sign({ ...claims, iss: 'spa-identity', aud: 'spa-api' }), SECRET, NOW).sub,
    claims.sub,
  );
  for (const [label, token] of [
    ['alg none', sign(claims, { header: { alg: 'none' } })],
    ['alg HS512', sign(claims, { header: { alg: 'HS512' } })],
    ['other secret', sign(claims, { secret: `${SECRET}x` })],
    ['expired', sign({ ...claims, exp: NOW })],
    ['issuer', sign({ ...claims, iss: 'someone-else' })],
    ['audience', sign({ ...claims, aud: 'other-api' })],
    ['id differs from sub', sign({ ...claims, id: MOCK.users.ownerA })],
    ['unknown role', sign({ ...claims, role: 'ROOT' })],
    ['tenant not uuid', sign({ ...claims, tenantId: 'tenant-a' })],
    ['two parts', sign(claims).split('.').slice(0, 2).join('.')],
  ])
    throwsWith(() => verifyAccessToken(token, SECRET, NOW), 401, 'UNAUTHENTICATED', label);
});

test('live access context: every request re-checked; stale tokenVersion, other user or inactive → 401', async () => {
  const identity = new InMemoryIdentity();
  const access = new JwtAccess({ secret: SECRET, nowSeconds: () => NOW }, identity);
  const requestId = '74000000-0000-4000-8000-0000000000d1';
  const customer = await access.authenticate(
    `Bearer ${sign(userClaims(MOCK.users.customer))}`,
    requestId,
  );
  assert.equal(customer.role, 'CUSTOMER');
  assert.equal(customer.tenant, null);
  const receptionist = await access.authenticate(
    `Bearer ${sign(userClaims(MOCK.users.receptionistA1))}`,
    requestId,
  );
  assert.equal(receptionist.branchId, MOCK.branches.a1);
  assert.equal(receptionist.tenant.status, 'ACTIVE');
  assert.equal(identity.calls.at(-1).context.bearerToken.length > 20, true, 'forward JWT gốc');
  await rejectsWith(() => access.authenticate(undefined, requestId), 401, 'UNAUTHENTICATED');
  await rejectsWith(
    () =>
      access.authenticate(
        `Bearer ${sign(userClaims(MOCK.users.customer, { tokenVersion: 2 }))}`,
        requestId,
      ),
    401,
    'UNAUTHENTICATED',
  );
  await rejectsWith(
    () =>
      access.authenticate(
        `Bearer ${sign(userClaims(MOCK.users.customer, { role: 'RECEPTIONIST' }))}`,
        requestId,
      ),
    401,
    'UNAUTHENTICATED',
  );
  identity.available = false;
  await rejectsWith(
    () => access.authenticate(`Bearer ${sign(userClaims(MOCK.users.customer))}`, requestId),
    503,
    'DEPENDENCY_UNAVAILABLE',
  );
  assert.throws(() => new JwtAccess({ secret: 'short' }, identity), /32/);
});

/** Server HTTP tạm: mỗi route trả lời theo kịch bản và ghi lại header nhận được. */
async function withServer(handler, run) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      handler(req, res, seen.length);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(`http://127.0.0.1:${server.address().port}`, seen);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const context = {
  requestId: '74000000-0000-4000-8000-0000000000d2',
  bearerToken: 'actor.jwt.token',
};

test('internal HTTP client: headers, GET retry once, no mutation retry, contract error mapping', async () => {
  const calendar = mockCalendar(new Date());
  const day = mockCatalogDays(calendar).find(
    (c) => c.branchId === MOCK.branches.a1 && c.date === calendar.d,
  );
  const scope = { tenantId: MOCK.tenants.a, branchId: MOCK.branches.a1, date: calendar.d };
  await withServer(
    (req, res, n) => {
      if (req.url.includes('/planning-days/') && n === 1) return json(res, 500, { code: 'X' });
      if (req.url.includes('/planning-days/')) return json(res, 200, day);
      if (req.url.startsWith('/internal/walk-in-customers')) return json(res, 502, {});
      if (req.url.startsWith('/internal/tenants/')) return json(res, 404, { code: 'NOT_FOUND' });
      if (req.url.startsWith('/internal/customers/'))
        return json(res, 403, { code: 'TENANT_SUSPENDED' });
      if (req.url.startsWith('/internal/access-context/'))
        return json(res, 404, { code: 'NOT_FOUND' });
      return json(res, 409, { code: 'PLANNING_DAY_NOT_PUBLISHED' });
    },
    async (url, seen) => {
      const client = new InternalServiceClient('catalog-service', url, { internalToken: INTERNAL });
      const snapshot = await new HttpCatalogPlanning(client).publishedDay(scope, context);
      assert.equal(snapshot.revision, 1);
      assert.equal(seen.length, 2, 'GET 5xx được thử lại đúng một lần');
      const request = seen[1];
      assert.equal(
        request.url,
        `/internal/branches/${scope.branchId}/planning-days/${scope.date}?tenantId=${scope.tenantId}`,
      );
      assert.equal(request.headers['x-internal-token'], INTERNAL);
      assert.equal(request.headers.authorization, 'Bearer actor.jwt.token');
      assert.equal(request.headers['x-request-id'], context.requestId);
      const identity = new HttpIdentity(
        new InternalServiceClient('identity-service', url, { internalToken: INTERNAL }),
      );
      const before = seen.length;
      await rejectsWith(
        () =>
          identity.createWalkIn(
            { fullName: 'Khách', phone: '0901234567' },
            'walk-in-key-1',
            context,
          ),
        503,
        'DEPENDENCY_UNAVAILABLE',
      );
      assert.equal(seen.length - before, 1, 'mutation không retry');
      assert.equal(seen.at(-1).headers['idempotency-key'], 'walk-in-key-1');
      await rejectsWith(() => identity.tenant(MOCK.tenants.a, context), 404, 'NOT_FOUND');
      await rejectsWith(
        () =>
          identity.customer(
            MOCK.customers.walkIn,
            { tenantId: MOCK.tenants.a, branchId: MOCK.branches.a1, phone: '0901234567' },
            context,
          ),
        403,
        'TENANT_SUSPENDED',
      );
      assert.match(seen.at(-1).url, /phone=0901234567/);
      await rejectsWith(
        () => identity.accessContext(MOCK.users.customer, context),
        401,
        'UNAUTHENTICATED',
      );
      await rejectsWith(
        () =>
          identity.searchCustomers(
            {
              tenantId: MOCK.tenants.a,
              branchId: MOCK.branches.a1,
              phone: '0901234567',
              page: 1,
              pageSize: 20,
            },
            context,
          ),
        409,
        'PLANNING_DAY_NOT_PUBLISHED',
      );
    },
  );
});

test('internal HTTP client: timeout, redirect, malformed body and scope mismatch are 503, never empty data', async () => {
  const scope = { tenantId: MOCK.tenants.a, branchId: MOCK.branches.a1, date: '2026-11-17' };
  await withServer(
    (req, res) => {
      if (req.url.startsWith('/slow')) return setTimeout(() => json(res, 200, {}), 500);
      if (req.url.startsWith('/redirect')) {
        res.writeHead(302, { location: 'http://127.0.0.1:1/elsewhere' });
        return res.end();
      }
      if (req.url.startsWith('/garbage')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{not json');
      }
      return json(res, 200, { tenantId: MOCK.tenants.b, services: 'oops' });
    },
    async (url) => {
      const client = (path, timeoutMs) =>
        new HttpCatalogPlanning(
          new InternalServiceClient('catalog-service', `${url}${path}`, {
            internalToken: INTERNAL,
            timeoutMs,
          }),
        );
      for (const path of ['/slow', '/redirect', '/garbage', '/shape'])
        await rejectsWith(
          () => client(path, 100).publishedDay(scope, context),
          503,
          'DEPENDENCY_UNAVAILABLE',
        );
    },
  );
  assert.throws(
    () => new InternalServiceClient('catalog-service', 'http://x', { internalToken: 'short' }),
    /INTERNAL_TOKEN/,
  );
});
