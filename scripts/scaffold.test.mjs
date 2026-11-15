import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createMockServer } from './mock-server.mjs';

test('mock uses contract route/response examples and supports failure selection', async (t) => {
  const server = createMockServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/identity/auth/login`, { method: 'POST' });
  assert.equal(login.status, 200);
  assert.equal((await login.json()).expiresIn, 900);
  const customer = await fetch(`${base}/api/identity/auth/login`, {
    method: 'POST',
    headers: { 'X-Mock-Role': 'CUSTOMER' },
  });
  assert.equal((await customer.json()).user.customerId, '30000000-0000-4000-8000-000000000001');
  const hold = await fetch(`${base}/api/booking/me/slot-holds`, { method: 'POST' });
  assert.ok(Date.parse((await hold.json()).expiresAt) > Date.now());
  const tenant = await fetch(
    `${base}/api/identity/internal/tenants/10000000-0000-4000-8000-000000000001`,
  );
  assert.equal((await tenant.json()).status, 'ACTIVE');
  const branch = await fetch(
    `${base}/api/catalog/internal/branches/20000000-0000-4000-8000-000000000001?tenantId=10000000-0000-4000-8000-000000000001`,
  );
  assert.equal((await branch.json()).tenantId, '10000000-0000-4000-8000-000000000001');
  const conflict = await fetch(`${base}/api/booking/me/slot-holds`, {
    method: 'POST',
    headers: { 'X-Mock-Status': '409' },
  });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).code, 'SLOT_TAKEN');
});

test('gateway routes, blocks internal API, drops spoofed identity and handles upstream failure', async (t) => {
  const upstream = http
    .createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          path: req.url,
          role: req.headers['x-user-role'] ?? null,
          requestId: req.headers['x-request-id'],
        }),
      );
    })
    .listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const reservation = http.createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise((r) => reservation.close(r));
  const child = spawn(process.execPath, ['apps/api-gateway/src/main.mjs'], {
    env: {
      ...process.env,
      PORT: String(port),
      IDENTITY_URL: `http://127.0.0.1:${upstream.address().port}`,
      CATALOG_URL: 'http://127.0.0.1:1',
    },
    stdio: 'pipe',
  });
  t.after(async () => {
    child.kill();
    await new Promise((r) => upstream.close(r));
  });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 50; i++) {
    try {
      ready = (await fetch(`${base}/health`)).ok;
      if (ready) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(ready, true);
  assert.equal((await fetch(`${base}/api/identity/internal/access-context/123`)).status, 404);
  assert.equal((await fetch(`${base}/api/identity/%69nternal/access-context/123`)).status, 404);
  assert.equal((await fetch(`${base}/api/identity/INTERNAL/access-context/123`)).status, 404);
  const proxied = await fetch(`${base}/api/identity/auth/me?x=1`, {
    headers: { 'X-User-Role': 'SUPER_ADMIN', Origin: 'https://evil.test' },
  });
  assert.equal(proxied.headers.get('Access-Control-Allow-Origin'), null);
  const body = await proxied.json();
  assert.equal(body.path, '/auth/me?x=1');
  assert.equal(body.role, null);
  assert.match(body.requestId, /^[a-f\d-]{36}$/);
  assert.equal((await fetch(`${base}/api/catalog/health`)).status, 503);
});
