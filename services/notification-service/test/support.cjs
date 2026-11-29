// Shared helpers for the notification PostgreSQL/Redis suites (integration + recovery).
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { createHmac } = require('node:crypto');
const { createRequire } = require('node:module');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const rootRequire = createRequire(path.join(ROOT, 'package.json'));
const YAML = rootRequire('yaml');
const Ajv = rootRequire('ajv');
const ajv = new Ajv({ strict: false, allErrors: true });
rootRequire('ajv-formats')(ajv);
const spec = YAML.parse(
  readFileSync(path.join(ROOT, 'docs', 'contracts', 'notification-service.openapi.yaml'), 'utf8'),
);
const logsSchema = spec.paths['/logs'].get.responses['200'].content['application/json'].schema;
const validateLogs = ajv.compile({ ...logsSchema, components: spec.components });
const FIXTURES = path.join(__dirname, 'fixtures', 'events');
const fixture = (name) => JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf8'));

const TENANT_A = '10000000-0000-4000-8000-000000000001';
const TENANT_B = '10000000-0000-4000-8000-000000000002';
const A1 = '20000000-0000-4000-8000-000000000001';
const A2 = '20000000-0000-4000-8000-000000000002';
const B1 = '20000000-0000-4000-8000-000000000003';
const user = (n, role, tenantId, branchId) => ({
  id: `90000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  email: `u${n}@example.com`,
  role,
  tenantId,
  branchId,
  customerId: null,
  tokenVersion: 1,
});
const USERS = {
  sa: user(1, 'SUPER_ADMIN', null, null),
  toA: user(2, 'TENANT_OWNER', TENANT_A, null),
  bmA1: user(3, 'BRANCH_MANAGER', TENANT_A, A1),
  bmA2: user(10, 'BRANCH_MANAGER', TENANT_A, A2),
  rcA1: user(4, 'RECEPTIONIST', TENANT_A, A1),
  toB: user(11, 'TENANT_OWNER', TENANT_B, null),
};
const tenantOf = (id) => ({
  id,
  name: id === TENANT_A ? 'An Nhiên' : 'Lotus',
  subdomain: id === TENANT_A ? 'annhien' : 'lotus',
  status: 'ACTIVE',
  taxRate: 0.08,
  cancelWindowHours: 2,
});
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
function sign(u) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ ...u, sub: u.id, iat: now, exp: now + 900 })}`;
  return `${body}.${createHmac('sha256', process.env.JWT_SECRET).update(body).digest('base64url')}`;
}
const TABLES = 'notification_log, email_request, appointment_projection, inbox_event, dead_letter';
const at = (iso) => ({ now: () => new Date(iso) });

/** Stub of identity /internal/access-context for every user in USERS. */
function identityStub() {
  return http.createServer((req, res) => {
    const match = /^\/internal\/access-context\/([0-9a-f-]+)$/.exec(req.url);
    const caller = match && Object.values(USERS).find((u) => u.id === match[1]);
    const ok = caller && req.headers['x-internal-token'] === process.env.INTERNAL_TOKEN;
    res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify(
        ok
          ? {
              user: caller,
              tenant: caller.tenantId ? tenantOf(caller.tenantId) : null,
              isActive: true,
            }
          : { code: 'UNAUTHENTICATED', message: 'x', requestId: USERS.sa.id },
      ),
    );
  });
}

/** Runtime role + grants like docker/postgres-init.sh; the migration must narrow them. */
async function provisionRuntimeRole(admin) {
  const db = process.env.DB_NAME;
  const [{ sql }] = await admin.query(
    `SELECT format('CREATE ROLE notification_app LOGIN PASSWORD %L NOSUPERUSER NOBYPASSRLS', $1::text) AS sql`,
    [process.env.DB_PASSWORD],
  );
  await admin.query(sql);
  await admin.query(`REVOKE CONNECT ON DATABASE ${db} FROM PUBLIC`);
  await admin.query(`GRANT CONNECT ON DATABASE ${db} TO notification_app`);
  await admin.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  await admin.query('GRANT USAGE ON SCHEMA public TO notification_app');
  await admin.query(
    'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO notification_app',
  );
}

function memoryMail(result = { kind: 'ACCEPTED' }) {
  const sent = [];
  return {
    sent,
    result,
    async send(message) {
      sent.push(message);
      return typeof this.result === 'function' ? this.result(message) : this.result;
    },
  };
}

/**
 * Scripted local SMTP server (no network access). `behaviour`: 'accept' | 'hang-after-data'.
 * stop()/start() close and reopen the same port to model an SMTP outage (connection refused).
 */
async function fakeSmtp() {
  const sockets = new Set();
  const state = { behaviour: 'accept', received: [] };
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.write('220 test ESMTP\r\n');
    let inData = false;
    let buffer = '';
    let message = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      let index;
      while ((index = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (inData) {
          if (line !== '.') {
            message += `${line}\n`;
            continue;
          }
          inData = false;
          state.received.push(message);
          message = '';
          if (state.behaviour !== 'hang-after-data') socket.write('250 queued\r\n');
          continue;
        }
        const verb = line.slice(0, 4).toUpperCase();
        if (verb === 'DATA') {
          inData = true;
          socket.write('354 go\r\n');
        } else if (verb === 'QUIT') socket.end('221 bye\r\n');
        else socket.write('250 ok\r\n');
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    port,
    state,
    async stop() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
    async start() {
      // Idempotent so a `finally { start() }` never hides the error of a failed stop().
      if (server.listening) return;
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.off('error', reject);
          resolve();
        });
      });
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      if (server.listening) await new Promise((resolve) => server.close(resolve));
    },
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls until `probe()` is truthy; returns elapsed ms or null on timeout (no fixed sleeps). */
async function waitUntil(probe, limitMs, stepMs = 100) {
  const started = Date.now();
  while (Date.now() - started < limitMs) {
    if (await probe()) return Date.now() - started;
    await sleep(stepMs);
  }
  return null;
}

/** pause/unpause the disposable Redis container named by the runner (never another one). */
function redisContainer(action) {
  const name = process.env.REDIS_CONTAINER;
  if (!/^spa-notification-redis-[0-9a-f]+$/.test(name ?? ''))
    throw new Error('REDIS_CONTAINER must be the disposable container of this run');
  const result = spawnSync('docker', [action, name], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr || `docker ${action} failed`);
}

const uuid = (prefix, n) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** created-c-v1 with fresh ids (prefix 78000000) so each recovery scenario owns its rows. */
function variantCreated(n, { tenantId = TENANT_A, branchId = A1 } = {}) {
  const event = fixture('created-c-v1.json');
  const appointment = event.payload.appointment;
  event.eventId = uuid('78000000', 200 + n);
  event.aggregateId = appointment.id = uuid('78000000', n);
  event.tenantId = appointment.tenantId = tenantId;
  appointment.branchId = branchId;
  (appointment.items ?? []).forEach((item, i) => (item.id = uuid('78000000', 1000 + n * 10 + i)));
  return event;
}

module.exports = {
  A1,
  A2,
  B1,
  TABLES,
  TENANT_A,
  TENANT_B,
  USERS,
  at,
  fakeSmtp,
  fixture,
  identityStub,
  memoryMail,
  provisionRuntimeRole,
  redisContainer,
  sign,
  validateLogs,
  ajv,
  variantCreated,
  waitUntil,
};
