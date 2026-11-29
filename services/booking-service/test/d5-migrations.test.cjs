// D5 / ADR13: kiểm tra DB đã có dữ liệu, không sửa migration lịch sử hoặc DB demo.
// Chạy sau integration.test.cjs trong runner PostgreSQL dùng một lần của booking.
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const { Client } = require('pg');
const { DataSource } = require('typeorm');
const { MOCK, mockCatalogDays, mockStaffDays } = require('../dist/infrastructure/mock/fixtures');
const { appointmentCreatedEvent } = require('../dist/application/events');
const { databaseOptions } = require('../dist/infrastructure/database/config');
const { TypeormOccupancyStore } = require('../dist/infrastructure/database/occupancy-store');
const { occupancyDrafts } = require('../dist/domain/occupancy');

if (!/^booking_[a-z0-9_]+_test$/.test(process.env.DB_NAME ?? ''))
  throw new Error('D5 migration test chỉ chạy trên booking_*_test dùng một lần');

const TABLES = [
  'planning_snapshot',
  'slot_hold',
  'appointment',
  'appointment_item',
  'appointment_item_resource',
  'occupancy',
  'appointment_status_history',
  'idempotency_record',
  'audit_log',
  'outbox_event',
  'typeorm_migrations',
];
const RLS_TABLES = TABLES.filter(
  (name) => !['idempotency_record', 'typeorm_migrations'].includes(name),
);
let runtime;
let inspect;
let source;
const fixtures = [];

function client(user, password) {
  return new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    database: process.env.DB_NAME,
    user,
    password,
  });
}

function cli(command) {
  const result = spawnSync(
    process.execPath,
    [
      require.resolve('typeorm/cli.js'),
      command,
      '-d',
      'dist/infrastructure/database/data-source.js',
      ...(command === 'migration:show' ? [] : ['--transaction', 'each']),
    ],
    { cwd: join(__dirname, '..'), encoding: 'utf8', env: process.env },
  );
  if (result.error) throw result.error;
  return result;
}

// Tên bảng ở danh sách nội bộ cố định; toàn bộ dữ liệu fixture dùng tham số SQL.
async function databaseSnapshot() {
  const result = {};
  for (const table of TABLES) {
    const { rows } = await inspect.query(`SELECT * FROM ${table} ORDER BY id`);
    result[table] = rows;
  }
  return result;
}

async function securitySnapshot() {
  const rls = await inspect.query(
    `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
     WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1::text[])
     ORDER BY relname`,
    [RLS_TABLES],
  );
  const grants = await inspect.query(
    `SELECT table_name, column_name, privilege_type FROM information_schema.column_privileges
     WHERE table_schema = 'public' AND grantee = 'booking_app'
     ORDER BY table_name, column_name, privilege_type`,
  );
  const roles = await inspect.query(
    `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles
     WHERE rolname IN ('booking_app', 'booking_migrator') ORDER BY rolname`,
  );
  return { rls: rls.rows, grants: grants.rows, roles: roles.rows };
}

async function withTenant(tenantId, work) {
  await runtime.query('BEGIN');
  try {
    await runtime.query(
      `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true),
              set_config('app.customer_id', '', true), set_config('app.role', 'RECEPTIONIST', true)`,
      [tenantId, MOCK.users.receptionistA1],
    );
    const result = await work();
    await runtime.query('COMMIT');
    return result;
  } catch (error) {
    await runtime.query('ROLLBACK');
    throw error;
  }
}

// Fixture đại diện dữ liệu đã tồn tại trước khi deploy D5: hai tenant, hồ sơ trùng SĐT,
// email/rate nullable, staff rate 0, rate bốn chữ số, giá cũ và event chưa giao.
// Không phải production seed: booking không sở hữu master hoặc tài khoản khách.
async function createUpgradeFixture(tenantId, branchId, index) {
  const item = {
    id: randomUUID(),
    serviceId: MOCK.services.massage,
    serviceName: 'Giá lịch sử không được lấy lại từ master',
    staffId: MOCK.staff.lan,
    staffName: 'KTV lịch sử',
    unitPrice: index === 0 ? 0 : 999999999,
    serviceCommissionRate: index === 0 ? null : 0.0003,
    staffCommissionRate: index === 0 ? 0 : null,
    resourceIds: [randomUUID(), randomUUID()],
    startAt: new Date('2000-01-01T03:00:00.000Z'),
    endAt: new Date('2000-01-01T04:00:00.000Z'),
    status: 'PENDING',
    version: 1,
  };
  const appointment = {
    id: randomUUID(),
    code: `APT-20000101-${900001 + index}`,
    tenantId,
    branchId,
    customerId: randomUUID(),
    customerName: 'Khách lịch sử',
    customerPhone: '0901234567',
    customerEmail: null,
    startAt: item.startAt,
    endAt: item.endAt,
    status: 'CONFIRMED',
    items: [item],
    depositMode: 'NONE',
    depositAmount: 0,
    taxRate: 0.0003,
    note: null,
    bookedBy: MOCK.users.receptionistA1,
    cancellation: null,
    version: 1,
  };
  const event = appointmentCreatedEvent(appointment, {
    eventId: randomUUID(),
    requestId: randomUUID(),
    occurredAt: new Date('2000-01-01T02:00:00.000Z'),
  });
  await withTenant(tenantId, async () => {
    await runtime.query(
      `INSERT INTO appointment (id, tenant_id, branch_id, customer_id, customer_name,
         customer_phone, customer_email, code, start_at, end_at, tax_rate, booked_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        appointment.id,
        tenantId,
        branchId,
        appointment.customerId,
        appointment.customerName,
        appointment.customerPhone,
        null,
        appointment.code,
        item.startAt,
        item.endAt,
        appointment.taxRate,
        appointment.bookedBy,
      ],
    );
    await runtime.query(
      `INSERT INTO appointment_item (id, tenant_id, appointment_id, service_id, service_name,
         staff_id, staff_name, unit_price, service_commission_rate, staff_commission_rate,
         start_at, end_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        item.id,
        tenantId,
        appointment.id,
        item.serviceId,
        item.serviceName,
        item.staffId,
        item.staffName,
        item.unitPrice,
        item.serviceCommissionRate,
        item.staffCommissionRate,
        item.startAt,
        item.endAt,
      ],
    );
    for (const resourceId of item.resourceIds)
      await runtime.query(
        `INSERT INTO appointment_item_resource (tenant_id, appointment_item_id, resource_id)
         VALUES ($1,$2,$3)`,
        [tenantId, item.id, resourceId],
      );
    for (const [kind, subjectId] of [
      ['STAFF', item.staffId],
      ...item.resourceIds.map((id) => ['RESOURCE', id]),
    ])
      await runtime.query(
        `INSERT INTO occupancy (tenant_id, branch_id, kind, subject_id, start_at, end_at, item_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [tenantId, branchId, kind, subjectId, item.startAt, item.endAt, item.id],
      );
    await runtime.query(
      `INSERT INTO appointment_status_history (tenant_id, appointment_id, from_status,
         to_status, change_kind, actor_id) VALUES ($1,$2,NULL,'CONFIRMED','CREATED',$3)`,
      [tenantId, appointment.id, appointment.bookedBy],
    );
    await runtime.query(
      `INSERT INTO audit_log (tenant_id, actor_id, action, entity_type, entity_id, request_id)
       VALUES ($1,$2,'BOOKING_CREATED','appointment',$3,$4)`,
      [tenantId, appointment.bookedBy, appointment.id, event.requestId],
    );
    await runtime.query(
      `INSERT INTO outbox_event (tenant_id, event_id, event_type, aggregate_id,
         aggregate_version, occurred_at, request_id, payload, destinations)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        tenantId,
        event.eventId,
        event.type,
        event.aggregateId,
        event.aggregateVersion,
        event.occurredAt,
        event.requestId,
        JSON.stringify(event.payload),
        JSON.stringify(event.destinations),
      ],
    );
  });
  return { appointment, event };
}

test.before(async () => {
  runtime = client(process.env.DB_USER, process.env.DB_PASSWORD);
  inspect = client(process.env.DB_INSPECT_USER, process.env.DB_INSPECT_PASSWORD);
  await runtime.connect();
  await inspect.connect();
  source = new DataSource(databaseOptions('runtime'));
  await source.initialize();
  fixtures.push(await createUpgradeFixture(MOCK.tenants.a, MOCK.branches.a1, 0));
  fixtures.push(await createUpgradeFixture(MOCK.tenants.b, MOCK.branches.b1, 1));
});

test.after(async () => {
  await runtime?.end();
  await inspect?.end();
  await source?.destroy();
});

test('D5 upgrade existing schema: repeated migration run preserves all rows, money, snapshots and queued event IDs', async () => {
  // D5 không thêm schema: upgrade của bản triển khai này phải có 0 pending migrations.
  // Đây không phải bằng chứng backfill hoặc upgrade từ schema giả định chưa tồn tại.
  const before = await databaseSnapshot();
  const security = await securitySnapshot();
  assert.ok(before.appointment.length >= 2);
  assert.equal(before.typeorm_migrations.length, 1);
  for (let run = 0; run < 2; run++) {
    const result = cli('migration:run');
    assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
    assert.match(result.stdout, /No migrations are pending/);
    assert.deepEqual(await databaseSnapshot(), before);
    assert.deepEqual(await securitySnapshot(), security);
  }
  const show = cli('migration:show');
  assert.equal(show.status, 0, `${show.stderr}${show.stdout}`);
  assert.match(show.stdout, /\[X\].*InitialBooking1794933404773/);
  assert.doesNotMatch(show.stdout, /\[ \]/);
  for (const { appointment, event } of fixtures) {
    const stored = before.outbox_event.find((row) => row.event_id === event.eventId);
    assert.deepEqual(stored.payload, event.payload, 'event cũ giữ nguyên snapshot/null/rate');
    assert.deepEqual(stored.delivered_destinations, [], 'event chưa ACK vẫn có thể giao lại');
    const item = before.appointment_item.find((row) => row.appointment_id === appointment.id);
    assert.equal(Number(item.unit_price), appointment.items[0].unitPrice);
    assert.equal(
      item.staff_commission_rate === null ? null : Number(item.staff_commission_rate),
      appointment.items[0].staffCommissionRate,
    );
  }
});

test('D5 recovery: populated down fails atomically and restores FORCE RLS, grants, history and every row', async () => {
  const before = await databaseSnapshot();
  const security = await securitySnapshot();
  assert.equal(security.rls.length, RLS_TABLES.length);
  assert.ok(security.rls.every((row) => row.relrowsecurity && row.relforcerowsecurity));
  assert.equal(security.roles.length, 2);
  assert.ok(security.roles.every((row) => !row.rolsuper && !row.rolbypassrls));
  const result = cli('migration:revert');
  assert.notEqual(result.status, 0);
  assert.match(
    `${result.stderr}${result.stdout}`,
    /Không thể down khi đã có dữ liệu booking; dùng forward-fix hoặc restore đã review/,
  );
  assert.deepEqual(await databaseSnapshot(), before, 'rollback thất bại không làm mất dữ liệu');
  assert.deepEqual(await securitySnapshot(), security, 'NO FORCE tạm thời phải rollback');

  // Kiểm RLS bằng runtime sau lần down thất bại; không chỉ đọc catalog bằng inspector.
  const hidden = await runtime.query('SELECT id FROM appointment WHERE id = ANY($1::uuid[])', [
    fixtures.map(({ appointment }) => appointment.id),
  ]);
  assert.equal(hidden.rowCount, 0);
  await withTenant(MOCK.tenants.a, async () => {
    const visible = await runtime.query('SELECT id FROM appointment WHERE id = ANY($1::uuid[])', [
      fixtures.map(({ appointment }) => appointment.id),
    ]);
    assert.deepEqual(
      visible.rows.map((row) => row.id),
      [fixtures[0].appointment.id],
    );
    await runtime.query('SAVEPOINT price_guard');
    await assert.rejects(
      runtime.query('UPDATE appointment_item SET unit_price = 1 WHERE id = $1', [
        fixtures[0].appointment.items[0].id,
      ]),
      (error) => error.code === '42501',
      'runtime vẫn không được sửa giá lịch sử sau recovery bị từ chối',
    );
    await runtime.query('ROLLBACK TO SAVEPOINT price_guard');
  });
});

test('D5 expiry during planning: a hold expiring after prepareDays cannot remain an EXCLUDE blocker', async () => {
  const calendar = {
    today: '2000-01-01',
    d: '2000-01-02',
    d1: '2000-01-03',
    holiday: '2000-01-04',
    unpublished: '2000-01-05',
  };
  const tenantId = MOCK.tenants.a;
  const branchId = MOCK.branches.a1;
  const date = calendar.d;
  const catalog = mockCatalogDays(calendar).find(
    (day) => day.tenantId === tenantId && day.branchId === branchId && day.date === date,
  );
  const workforce = mockStaffDays(calendar).find(
    (day) => day.tenantId === tenantId && day.branchId === branchId && day.date === date,
  );
  const holdIds = [randomUUID(), randomUUID()];
  const staffId = randomUUID();
  const resourceId = randomUUID();
  const startAt = new Date(`${date}T03:00:00.000Z`);
  const endAt = new Date(`${date}T04:00:00.000Z`);
  let expiry;
  let replacementExpiry;
  await withTenant(tenantId, async () => {
    await runtime.query(
      `INSERT INTO planning_snapshot (tenant_id, branch_id, local_date, catalog_revision,
         workforce_revision, catalog_data, workforce_data)
       VALUES ($1,$2,$3,1,1,$4,$5)`,
      [tenantId, branchId, date, JSON.stringify(catalog), JSON.stringify(workforce)],
    );
    for (const [index, id] of holdIds.entries()) {
      const { rows } = await runtime.query(
        `INSERT INTO slot_hold (id, tenant_id, branch_id, customer_id, local_date,
           start_at, end_at, expires_at, planned_items, catalog_revision, workforce_revision, tax_rate)
         VALUES ($1,$2,$3,$4,$5,$6,$7,
           now() + CASE WHEN $8 THEN interval '2 seconds' ELSE interval '10 minutes' END,
           $9,1,1,0.08) RETURNING expires_at`,
        [
          id,
          tenantId,
          branchId,
          MOCK.customers.registered,
          date,
          startAt,
          endAt,
          index === 0,
          JSON.stringify(fixtures[0].event.payload.appointment.items),
        ],
      );
      if (index === 0) expiry = rows[0].expires_at;
      else replacementExpiry = rows[0].expires_at;
    }
    for (const [kind, subjectId] of [
      ['STAFF', staffId],
      ['RESOURCE', resourceId],
    ])
      await runtime.query(
        `INSERT INTO occupancy (tenant_id, branch_id, kind, subject_id, start_at, end_at,
           hold_id, expires_at)
         SELECT $1,$2,$3,$4,$5,$6,id,expires_at FROM slot_hold WHERE id = $7`,
        [tenantId, branchId, kind, subjectId, startAt, endAt, holdIds[0]],
      );
  });
  const store = new TypeormOccupancyStore(source);
  await store.transaction({ tenantId }, async (tx) => {
    const prepared = await tx.prepareDays([date]);
    assert.equal(prepared.releasedExpired, 0, 'hold vẫn còn hạn lúc prepareDays');
    const active = await inspect.query(
      `SELECT expires_at > clock_timestamp() AS active, released_at FROM occupancy
       WHERE hold_id = $1`,
      [holdIds[0]],
    );
    assert.equal(active.rowCount, 2);
    assert.ok(active.rows.every((row) => row.active && row.released_at === null));
    // Chờ đúng biên hạn, không chạy cleanup nền hoặc chuẩn bị ngày lần thứ hai.
    await inspect.query(
      `SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM ($1::timestamptz - clock_timestamp()))) + 0.03)`,
      [expiry],
    );
    const busy = await tx.blocking({
      range: { startAt, endAt },
      staffIds: [staffId],
      resourceIds: [resourceId],
    });
    assert.equal(busy.length, 0, 'planner loại hold vừa hết hạn');
    const ids = await tx.insert(
      occupancyDrafts(
        branchId,
        [{ startAt, endAt, staffId, resourceIds: [resourceId] }],
        [{ holdId: holdIds[1], itemId: null, expiresAt: replacementExpiry }],
      ),
    );
    assert.equal(ids.length, 2, 'cả KTV và tài nguyên mới được ghi, không có SLOT_TAKEN giả');
  });
  const released = await inspect.query('SELECT released_at FROM occupancy WHERE hold_id = $1', [
    holdIds[0],
  ]);
  assert.equal(released.rowCount, 2);
  assert.ok(released.rows.every((row) => row.released_at !== null));
});
