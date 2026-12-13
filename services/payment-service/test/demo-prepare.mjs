// T-M5-D7 (#35): prepare the cashier/email demo on a running stack (docker compose) through the
// gateway: two technicians for branch A1, 08:00–20:00 shifts and published workforce days.
// Catalog days are published by the catalog demo seed (tomorrow and the day after).
// Safe to run again: existing staff, shifts and published days are kept.
//
//   $env:DEMO_PASSWORD = '<mật khẩu fixture trong docs/04>'
//   node services/payment-service/test/demo-prepare.mjs [YYYY-MM-DD ...]
import { randomUUID } from 'node:crypto';

const GATEWAY = process.env.GATEWAY_URL ?? 'http://localhost:3000/api';
const OWNER_EMAIL = 'owner@annhien.vn';
const id = (prefix, n) => `${prefix}000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A1 = id('20', 1);
const SERVICES = [id('40', 1), id('40', 2)]; // massage, chăm sóc da
const STAFF = [
  { userId: id('90', 5), fullName: 'KTV Lan', phone: '0901234561' },
  { userId: id('90', 8), fullName: 'KTV Điều động', phone: '0901234562' },
];
const COMMISSION_RATE = 0.1;
const SHIFT = ['08:00', '20:00'];
const VN_OFFSET_MS = 7 * 3_600_000;

const vietnamDate = (offsetDays) =>
  new Date(Date.now() + VN_OFFSET_MS + offsetDays * 86_400_000).toISOString().slice(0, 10);
const at = (date, time) => new Date(`${date}T${time}:00+07:00`).toISOString();

async function call(service, method, path, token, body) {
  const response = await fetch(`${GATEWAY}/${service}${path}`, {
    method,
    signal: AbortSignal.timeout(15_000),
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(method !== 'GET' && token ? { 'idempotency-key': randomUUID() } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
function expect(response, statuses, label) {
  if (!statuses.includes(response.status))
    throw new Error(`${label}: HTTP ${response.status} ${JSON.stringify(response.body)}`);
  return response;
}

async function ensureStaff(token) {
  const listed = expect(
    await call('workforce', 'GET', `/staff?branchId=${A1}&pageSize=100`, token),
    [200],
    'list staff',
  ).body.items;
  const ids = [];
  for (const staff of STAFF) {
    const existing = listed.find((row) => row.userId === staff.userId);
    if (existing) {
      ids.push(existing.id);
      console.log(`staff ${staff.fullName}: đã có`);
      continue;
    }
    const created = expect(
      await call('workforce', 'POST', '/staff', token, {
        ...staff,
        branchId: A1,
        serviceIds: SERVICES,
        commissionRate: COMMISSION_RATE,
      }),
      [201],
      `create ${staff.fullName}`,
    );
    ids.push(created.body.id);
    console.log(`staff ${staff.fullName}: đã tạo`);
  }
  return ids;
}

async function ensureDay(token, staffIds, date) {
  const shifts = expect(
    await call('workforce', 'GET', `/work-shifts?branchId=${A1}&from=${date}&to=${date}`, token),
    [200],
    `list shifts ${date}`,
  ).body.items;
  for (const staffId of staffIds) {
    if (shifts.some((shift) => shift.staffId === staffId)) continue;
    expect(
      await call('workforce', 'POST', '/work-shifts', token, {
        staffId,
        branchId: A1,
        date,
        startAt: at(date, SHIFT[0]),
        endAt: at(date, SHIFT[1]),
      }),
      [201],
      `shift ${date}`,
    );
  }
  const published = await call('workforce', 'POST', `/branches/${A1}/planning-days`, token, {
    date,
  });
  // A day already published answers 409; the snapshot is kept as it is.
  expect(published, [201, 409], `publish ${date}`);
  console.log(`ngày ${date}: ca đủ, ${published.status === 201 ? 'vừa công bố' : 'đã công bố'}`);
}

const password = process.env.DEMO_PASSWORD;
if (!password) throw new Error('Đặt DEMO_PASSWORD (mật khẩu fixture của seed identity)');
const dates = process.argv.slice(2).length
  ? process.argv.slice(2)
  : [vietnamDate(1), vietnamDate(2)];
const login = expect(
  await call('identity', 'POST', '/auth/login', null, {
    email: OWNER_EMAIL,
    password,
    portal: 'ADMIN',
  }),
  [200],
  'login TO',
);
const staffIds = await ensureStaff(login.body.accessToken);
for (const date of dates) await ensureDay(login.body.accessToken, staffIds, date);
console.log('Sẵn sàng demo thu ngân/email cho', dates.join(', '));
