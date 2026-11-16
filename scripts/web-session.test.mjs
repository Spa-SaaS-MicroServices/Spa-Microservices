import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function client(app, portal, transport) {
  const source = readFileSync(`apps/${app}/src/lib/session.ts`, 'utf8');
  const javascript = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const context = { exports: {}, Headers, crypto };
  vm.runInNewContext(javascript, context);
  const entries = new Map();
  const storage = {
    getItem: (k) => entries.get(k) ?? null,
    setItem: (k, v) => entries.set(k, v),
    removeItem: (k) => entries.delete(k),
  };
  return {
    session: context.exports.createSession('http://test/api', portal, transport, storage),
    entries,
  };
}
const user = {
  id: 'u',
  email: 'a@example.com',
  role: 'CUSTOMER',
  tenantId: null,
  branchId: null,
  customerId: 'c',
  tokenVersion: 1,
};
const tokens = { accessToken: 'old', refreshToken: 'refresh-old', expiresIn: 900, user };
const response = (status, body) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
for (const app of ['web-admin', 'web-client']) {
  test(`${app}: late refresh cannot resurrect logout or replace a new login`, async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const { session, entries } = client(app, 'CUSTOMER', async (path) => {
      if (path.endsWith('/login')) return response(200, tokens);
      if (path.endsWith('/logout')) return response(204);
      await gate;
      return response(200, { ...tokens, accessToken: 'late', refreshToken: 'late-refresh' });
    });
    await session.login('a@example.com', 'password');
    const restore = session.restore();
    // Attach rejection handler before releasing the delayed response.
    const rejected = assert.rejects(restore, (error) => error.code === 'SESSION_CHANGED');
    await session.logout();
    assert.equal(session.snapshot(), null);
    assert.equal(entries.size, 0);
    await session.login('a@example.com', 'password');
    release();
    await rejected;
    assert.equal(session.snapshot().email, user.email);
    assert.equal([...entries.values()][0], 'refresh-old');
  });
  test(`${app}: returnTo stays on this site and avoids login loops`, () => {
    const source = readFileSync(`apps/${app}/src/lib/navigation.ts`, 'utf8');
    const javascript = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const context = { exports: {}, URL };
    vm.runInNewContext(javascript, context);
    const safe = context.exports.safeReturnTo;
    assert.equal(safe('/profile?tab=info'), '/profile?tab=info');
    for (const path of [
      null,
      '//example.com',
      '/\\example.com',
      '/\n//example.com',
      'https://example.com',
      '/login',
      '/register',
    ])
      assert.equal(safe(path), '/');
  });
  test(`${app}: concurrent401 shares refresh, keeps mutation key and retries once`, async () => {
    let refreshes = 0;
    const calls = [];
    const { session, entries } = client(app, 'CUSTOMER', async (path, options) => {
      calls.push([path, options]);
      if (path.endsWith('/login')) return response(200, tokens);
      if (path.endsWith('/refresh')) {
        refreshes++;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return response(200, { ...tokens, accessToken: 'new', refreshToken: 'refresh-new' });
      }
      if (options.headers.Authorization === 'Bearer old')
        return response(401, { message: 'Expired' });
      return response(200, { ok: true });
    });
    await session.login('a@example.com', 'password');
    assert.equal([...entries.values()][0], 'refresh-old');
    assert(![...entries.values()].includes('old'));
    await Promise.all(
      [1, 2, 3].map(() =>
        session.request('/identity/me/profile', {
          method: 'PUT',
          headers: { 'Idempotency-Key': 'same-request-key' },
          body: '{}',
        }),
      ),
    );
    assert.equal(refreshes, 1);
    assert.equal([...entries.values()][0], 'refresh-new');
    assert(
      calls
        .filter(([path]) => path.endsWith('/profile'))
        .every(([, options]) => options.headers['idempotency-key'] === 'same-request-key'),
    );
  });
  test(`${app}:403 never refreshes, failed refresh clears session and no loops`, async () => {
    let mode = 403,
      refreshes = 0,
      requests = 0;
    const { session, entries } = client(app, 'CUSTOMER', async (path) => {
      if (path.endsWith('/login')) return response(200, tokens);
      if (path.endsWith('/refresh')) {
        refreshes++;
        return response(401, { code: 'REFRESH_TOKEN_INVALID', message: 'Hết hạn' });
      }
      requests++;
      return response(mode, { message: 'Denied' });
    });
    await session.login('a@example.com', 'password');
    await assert.rejects(session.request('/protected'), (error) => error.status === 403);
    assert.equal(refreshes, 0);
    mode = 401;
    await assert.rejects(session.request('/protected'), (error) => error.status === 401);
    assert.equal(refreshes, 1);
    assert.equal(session.snapshot(), null);
    assert.equal(entries.size, 0);
    assert.equal(requests, 2);
  });
  test(`${app}: restore failure503 retains refresh for retry, wrong portal rejected`, async () => {
    const { session, entries } = client(app, 'CUSTOMER', async (path) =>
      path.endsWith('/login') ? response(200, tokens) : response(503, { message: 'Tạm ngừng' }),
    );
    await session.login('a@example.com', 'password');
    await assert.rejects(session.restore(), (error) => error.status === 503);
    assert.equal(entries.size, 1);
    const admin = client(app, 'ADMIN', async () => response(200, tokens));
    await assert.rejects(
      admin.session.login('a@example.com', 'password'),
      (error) => error.status === 403,
    );
    assert.equal(admin.session.snapshot(), null);
  });
  test(`${app}:401 after successful refresh stops after one retry`, async () => {
    let refreshes = 0,
      requests = 0;
    const { session } = client(app, 'CUSTOMER', async (path) => {
      if (path.endsWith('/login')) return response(200, tokens);
      if (path.endsWith('/refresh')) {
        refreshes++;
        return response(200, { ...tokens, accessToken: 'new' });
      }
      requests++;
      return response(401, { message: 'Denied' });
    });
    await session.login('a@example.com', 'password');
    await assert.rejects(session.request('/protected'));
    assert.equal(refreshes, 1);
    assert.equal(requests, 2);
    assert.equal(session.snapshot(), null);
  });
}
