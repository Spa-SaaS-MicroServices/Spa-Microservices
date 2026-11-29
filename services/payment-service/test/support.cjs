// Shared helpers for the payment PostgreSQL/Redis suites (integration + recovery).
const assert = require('node:assert/strict');
const http = require('node:http');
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
const spec = (name) =>
  YAML.parse(readFileSync(path.join(ROOT, 'docs', 'contracts', `${name}.openapi.yaml`), 'utf8'));
// Same OpenAPI -> JSON Schema bridge as identity's integration test: `$ref` + `nullable`.
function jsonSchema(value) {
  if (Array.isArray(value)) return value.map(jsonSchema);
  if (!value || typeof value !== 'object') return value;
  if (value.$ref && value.nullable) {
    const { $ref, nullable, ...rest } = value;
    return { ...rest, anyOf: [{ $ref }, { type: 'null' }] };
  }
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, jsonSchema(child)]));
}
function responseValidator(specDoc, route, method, status) {
  const schema = specDoc.paths[route][method].responses[status].content['application/json'].schema;
  return ajv.compile(jsonSchema({ ...schema, components: specDoc.components }));
}
function assertContract(validate, body, label) {
  assert.ok(validate(body), `${label}: ${ajv.errorsText(validate.errors)}`);
}
const FIXTURES = path.join(__dirname, 'fixtures', 'events');
const fixture = (name) => JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf8'));

const TENANT_A = '10000000-0000-4000-8000-000000000001';
const TENANT_B = '10000000-0000-4000-8000-000000000002';
const A1 = '20000000-0000-4000-8000-000000000001';
const A2 = '20000000-0000-4000-8000-000000000002';
const B1 = '20000000-0000-4000-8000-000000000003';
const CUSTOMER = '30000000-0000-4000-8000-000000000001';
const CUSTOMER_2 = '30000000-0000-4000-8000-000000000009';
const user = (n, role, tenantId, branchId, customerId = null) => ({
  id: `90000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  email: `user${n}@example.com`,
  role,
  tenantId,
  branchId,
  customerId,
  tokenVersion: 1,
});
const USERS = {
  rcA1: user(4, 'RECEPTIONIST', TENANT_A, A1),
  bmA2: user(10, 'BRANCH_MANAGER', TENANT_A, A2),
  rcB1: user(11, 'RECEPTIONIST', TENANT_B, B1),
  toA: user(2, 'TENANT_OWNER', TENANT_A, null),
  cu: user(6, 'CUSTOMER', null, null, CUSTOMER),
  cu2: user(12, 'CUSTOMER', null, null, CUSTOMER_2),
  drifted: user(13, 'RECEPTIONIST', TENANT_A, A1),
};
const tenant = (id, subdomain) => ({
  id,
  name: subdomain,
  subdomain,
  status: 'ACTIVE',
  taxRate: 0.08,
  cancelWindowHours: 2,
});
const TENANTS = { [TENANT_A]: tenant(TENANT_A, 'annhien'), [TENANT_B]: tenant(TENANT_B, 'lotus') };
const BUSINESS_TABLES =
  'invoice_item, payment_transaction, invoice, inbox_event, dead_letter, idempotency_record, audit_log';

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function sign(u) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ ...u, sub: u.id, iat: now, exp: now + 900 })}`;
  return `${body}.${createHmac('sha256', process.env.JWT_SECRET).update(body).digest('base64url')}`;
}
function accessContext(u) {
  // "drifted" models a token whose claims no longer match identity (branch moved).
  const live = u === USERS.drifted ? { ...u, branchId: A2 } : u;
  return { user: live, tenant: TENANTS[u.tenantId] ?? null, isActive: true };
}

/** Stub of identity /internal/access-context; `state.down` simulates an outage. */
function identityStub(state = { down: false }) {
  return http.createServer((req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (state.down) return reply(500, {});
    const match = /^\/internal\/access-context\/([0-9a-f-]+)$/.exec(req.url);
    const caller = match && Object.values(USERS).find((u) => u.id === match[1]);
    const authorized =
      req.headers['x-internal-token'] === process.env.INTERNAL_TOKEN &&
      req.headers.authorization?.startsWith('Bearer ');
    if (!authorized || !caller)
      return reply(401, { code: 'UNAUTHENTICATED', message: 'x', requestId: USERS.cu.id });
    return reply(200, accessContext(caller));
  });
}

/** Runtime role + grants exactly like docker/postgres-init.sh; the migration must narrow them. */
async function provisionRuntimeRole(admin) {
  const db = process.env.DB_NAME;
  const [{ sql }] = await admin.query(
    `SELECT format('CREATE ROLE payment_app LOGIN PASSWORD %L NOSUPERUSER NOBYPASSRLS', $1::text) AS sql`,
    [process.env.DB_PASSWORD],
  );
  await admin.query(sql);
  await admin.query(`REVOKE CONNECT ON DATABASE ${db} FROM PUBLIC`);
  await admin.query(`GRANT CONNECT ON DATABASE ${db} TO payment_app`);
  await admin.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  await admin.query('GRANT USAGE ON SCHEMA public TO payment_app');
  await admin.query(
    'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO payment_app',
  );
}

function httpClient(base) {
  return async (method, route, { as, body, key, headers = {} } = {}) => {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: {
        ...(as ? { authorization: `Bearer ${sign(as)}` } : {}),
        ...(key ? { 'idempotency-key': key } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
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

const uuid = (prefix, n) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;

/**
 * A valid completed event cloned from completed-500k.json with fresh ids (prefix 77000000) so
 * every recovery scenario owns its appointment, event and items.
 */
function variantEvent(n, { tenantId = TENANT_A, branchId = A1, customerId } = {}) {
  const event = JSON.parse(JSON.stringify(fixture('completed-500k.json')));
  const appointment = event.payload.appointment;
  event.eventId = uuid('77000000', 200 + n);
  event.aggregateId = appointment.id = uuid('77000000', n);
  event.tenantId = appointment.tenantId = tenantId;
  appointment.branchId = branchId;
  if (customerId) appointment.customerId = customerId;
  appointment.items.forEach((item, i) => (item.id = uuid('77000000', 1000 + n * 10 + i)));
  return event;
}

/** pause/unpause the disposable Redis container named by the runner (never another one). */
function redisContainer(action) {
  const name = process.env.REDIS_CONTAINER;
  if (!/^spa-payment-redis-[0-9a-f]+$/.test(name ?? ''))
    throw new Error('REDIS_CONTAINER must be the disposable container of this run');
  const result = spawnSync('docker', [action, name], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr || `docker ${action} failed`);
}

module.exports = {
  A1,
  A2,
  B1,
  BUSINESS_TABLES,
  CUSTOMER_2,
  TENANT_A,
  TENANT_B,
  USERS,
  accessContext,
  assertContract,
  fixture,
  httpClient,
  identityStub,
  provisionRuntimeRole,
  redisContainer,
  responseValidator,
  sign,
  sleep,
  spec,
  variantEvent,
  waitUntil,
};
