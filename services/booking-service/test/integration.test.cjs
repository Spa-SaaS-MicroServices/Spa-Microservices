// Chạy qua `pnpm --filter @spa/booking-service test:integration` (chỉ PostgreSQL dùng một lần).
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const { Client } = require('pg');
const { DataSource } = require('typeorm');
const { databaseOptions } = require('../dist/infrastructure/database/config');
const { TypeormOccupancyStore } = require('../dist/infrastructure/database/occupancy-store');
const { BookingError } = require('../dist/domain/errors');
const { busyFrom, occupancyDrafts } = require('../dist/domain/occupancy');
const { planningDay } = require('../dist/domain/planning');
const { planVisit } = require('../dist/domain/planner');
const { vnDayRange } = require('../dist/domain/time');
const { createMockDependencies } = require('../dist/infrastructure/mock/dependencies');
const {
  MOCK,
  mockCatalogDays,
  mockStaffDays,
  vnTime,
} = require('../dist/infrastructure/mock/fixtures');

if (!/^booking_[a-z0-9_]+_test$/.test(process.env.DB_NAME ?? ''))
  throw new Error('Integration test chỉ chạy trên booking_*_test');

const A = MOCK.tenants.a;
const B = MOCK.tenants.b;
const A1 = MOCK.branches.a1;
const A2 = MOCK.branches.a2;
const B1 = MOCK.branches.b1;
const CUSTOMER = MOCK.customers.registered;
const OTHER_CUSTOMER = MOCK.customers.walkIn;
const RECEPTIONIST = MOCK.users.receptionistA1;
const deps = createMockDependencies(new Date());
const { d: D, d1: D1 } = deps.calendar;
const at = (date, hhmm) => new Date(vnTime(date, hhmm));
let sequence = 0;
/** ID dữ liệu test booking: tiền tố 74 riêng (payment 75, notification 76). */
const tid = () => `74000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`;
let codeSequence = 0;
const nextCode = () => `APT-${D.replace(/-/g, '')}-${String(++codeSequence).padStart(4, '0')}`;
const ALL_TABLES = [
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
];

function cli(command) {
  const bin = require.resolve('typeorm/cli.js');
  return spawnSync(
    process.execPath,
    [
      bin,
      command,
      '-d',
      'dist/infrastructure/database/data-source.js',
      ...(command === 'migration:show' ? [] : ['--transaction', 'each']),
    ],
    { cwd: join(__dirname, '..'), encoding: 'utf8', env: process.env },
  );
}
async function source(mode, overrides = {}) {
  const dataSource = new DataSource({ ...databaseOptions(mode), ...overrides });
  await dataSource.initialize();
  return dataSource;
}
/** Superuser chỉ để đọc kiểm chéo (bỏ qua RLS); không dùng để ghi nghiệp vụ. */
const inspector = () =>
  source('migration', {
    username: process.env.DB_INSPECT_USER,
    password: process.env.DB_INSPECT_PASSWORD,
  });
async function runtimeClient() {
  const client = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
  });
  await client.connect();
  return client;
}
/** Chạy `work` bằng booking_app trong một transaction với context SET LOCAL; commit nếu thành công. */
async function asContext(client, context, work, { commit = true } = {}) {
  await client.query('BEGIN');
  try {
    await client.query(
      `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true),
              set_config('app.role', $3, true), set_config('app.customer_id', $4, true)`,
      [context.tenantId ?? '', context.userId ?? '', context.role ?? '', context.customerId ?? ''],
    );
    const result = await work();
    await client.query(commit ? 'COMMIT' : 'ROLLBACK');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
async function sqlState(promise) {
  try {
    await promise;
  } catch (error) {
    return error.code ?? error.message;
  }
  return null;
}
const staffOf = (tenantId) => ({ tenantId, userId: RECEPTIONIST, role: 'RECEPTIONIST' });

async function ensureSnapshot(client, tenantId, branchId, date) {
  const catalog = mockCatalogDays(deps.calendar).find(
    (s) => s.branchId === branchId && s.date === date,
  );
  const staff = mockStaffDays(deps.calendar).find(
    (s) => s.branchId === branchId && s.date === date,
  );
  await asContext(client, staffOf(tenantId), () =>
    client.query(
      `INSERT INTO planning_snapshot (tenant_id, branch_id, local_date, catalog_revision, workforce_revision, catalog_data, workforce_data)
       VALUES ($1, $2, $3, 1, 1, $4, $5) ON CONFLICT DO NOTHING`,
      [tenantId, branchId, date, catalog, staff],
    ),
  );
}
async function createHold(
  client,
  {
    tenantId = A,
    branchId = A1,
    customerId = CUSTOMER,
    date = D,
    from,
    to,
    startAt,
    endAt,
    expired = false,
  },
) {
  const start = startAt ?? at(date, from);
  const end = endAt ?? at(date, to);
  const { rows } = await asContext(client, { tenantId, customerId, role: 'CUSTOMER' }, () =>
    client.query(
      `INSERT INTO slot_hold (tenant_id, customer_id, branch_id, local_date, start_at, end_at, created_at, expires_at,
         planned_items, catalog_revision, workforce_revision, tax_rate)
       VALUES ($1, $2, $3, $4, $5, $6,
         CASE WHEN $7 THEN now() - interval '11 minutes' ELSE now() END,
         CASE WHEN $7 THEN now() - interval '1 minute' ELSE now() + interval '10 minutes' END,
         '[{"serviceId":"x"}]', 1, 1, 0.08)
       RETURNING id, expires_at`,
      [tenantId, customerId, branchId, date, start, end, expired],
    ),
  );
  return { holdId: rows[0].id, itemId: null, expiresAt: new Date(rows[0].expires_at) };
}
async function createAppointment(
  client,
  {
    tenantId = A,
    branchId = A1,
    customerId = CUSTOMER,
    date = D,
    from = '10:00',
    to = '11:00',
    services = [MOCK.services.massage],
  },
) {
  return asContext(client, staffOf(tenantId), async () => {
    const { rows } = await client.query(
      `INSERT INTO appointment (tenant_id, branch_id, customer_id, customer_name, customer_phone, code, start_at, end_at, tax_rate, booked_by)
       VALUES ($1, $2, $3, 'Nguyễn An', '0901234567', $4, $5, $6, 0.08, $7) RETURNING id`,
      [tenantId, branchId, customerId, nextCode(), at(date, from), at(date, to), RECEPTIONIST],
    );
    const items = [];
    for (const serviceId of services) {
      const item = await client.query(
        `INSERT INTO appointment_item (tenant_id, appointment_id, service_id, service_name, staff_id, staff_name, unit_price,
           service_commission_rate, staff_commission_rate, start_at, end_at)
         VALUES ($1, $2, $3, 'Massage thư giãn 60 phút', $4, 'KTV Lan', 500000, 0.05, 0.1, $5, $6) RETURNING id`,
        [tenantId, rows[0].id, serviceId, MOCK.staff.lan, at(date, from), at(date, to)],
      );
      items.push(item.rows[0].id);
    }
    return { appointmentId: rows[0].id, itemIds: items };
  });
}
async function insertOccupancy(
  client,
  tenantId,
  owner,
  { kind = 'STAFF', subjectId, branchId = A1, date = D, from, to },
) {
  return client.query(
    `INSERT INTO occupancy (tenant_id, kind, subject_id, branch_id, start_at, end_at, hold_id, item_id, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [
      tenantId,
      kind,
      subjectId,
      branchId,
      at(date, from),
      at(date, to),
      owner.holdId,
      owner.itemId,
      owner.expiresAt,
    ],
  );
}

let client;
let runtime;
let store;
test.before(async () => {
  client = await runtimeClient();
});
test.after(async () => {
  await client?.end();
  await runtime?.destroy();
});

test('fresh schema: migrate, lossless down while empty, migrate again (mode each)', () => {
  for (const step of ['migration:run', 'migration:revert', 'migration:run']) {
    const result = cli(step);
    assert.equal(result.status, 0, `${step}: ${result.stderr}${result.stdout}`);
  }
  const show = cli('migration:show');
  assert.equal(show.status, 0, show.stderr);
  assert.match(show.stdout, /\[X\].*InitialBooking1794933404773/);
  assert.doesNotMatch(show.stdout, /\[ \]/);
});

test('TypeORM records match the migrated schema exactly (entity/record khớp schema)', async () => {
  runtime = await source('runtime');
  store = new TypeormOccupancyStore(runtime);
  const inspect = await inspector();
  try {
    const columns = await inspect.query(
      `SELECT table_name, column_name, is_nullable FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name <> 'typeorm_migrations'`,
    );
    const byTable = new Map();
    for (const row of columns) {
      if (!byTable.has(row.table_name)) byTable.set(row.table_name, new Map());
      byTable.get(row.table_name).set(row.column_name, row.is_nullable === 'YES');
    }
    assert.deepEqual([...byTable.keys()].sort(), [...ALL_TABLES].sort());
    assert.equal(runtime.entityMetadatas.length, ALL_TABLES.length);
    for (const metadata of runtime.entityMetadatas) {
      const table = byTable.get(metadata.tableName);
      assert.ok(table, `record ${metadata.name} không có bảng ${metadata.tableName}`);
      const recordColumns = new Map(metadata.columns.map((c) => [c.databaseName, c.isNullable]));
      assert.deepEqual(
        [...recordColumns.keys()].sort(),
        [...table.keys()].sort(),
        metadata.tableName,
      );
      for (const [name, nullable] of recordColumns)
        assert.equal(nullable, table.get(name), `${metadata.tableName}.${name} nullable`);
    }
  } finally {
    await inspect.destroy();
  }
});

test('least privilege: non-superuser roles, FORCE RLS, append-only and immutable columns', async () => {
  const inspect = await inspector();
  try {
    const roles = await inspect.query(
      `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('booking_app','booking_migrator') ORDER BY rolname`,
    );
    assert.deepEqual(
      roles.map((r) => [r.rolname, r.rolsuper, r.rolbypassrls]),
      [
        ['booking_app', false, false],
        ['booking_migrator', false, false],
      ],
    );
    const forced = await inspect.query(
      `SELECT relname FROM pg_class WHERE relkind = 'r' AND relrowsecurity AND relforcerowsecurity ORDER BY relname`,
    );
    assert.deepEqual(
      forced.map((r) => r.relname),
      ALL_TABLES.filter((t) => t !== 'idempotency_record').sort(),
    );
    const can = async (sql, args) => (await inspect.query(sql, args))[0].allowed;
    const table = (name, privilege) =>
      can(`SELECT has_table_privilege('booking_app', $1, $2) AS allowed`, [name, privilege]);
    const column = (name, col, privilege) =>
      can(`SELECT has_column_privilege('booking_app', $1, $2, $3) AS allowed`, [
        name,
        col,
        privilege,
      ]);
    for (const name of ['appointment_status_history', 'audit_log', 'planning_snapshot'])
      for (const privilege of ['UPDATE', 'DELETE', 'TRUNCATE'])
        assert.equal(await table(name, privilege), false, `${name} ${privilege}`);
    for (const name of [
      'appointment',
      'appointment_item',
      'slot_hold',
      'occupancy',
      'outbox_event',
    ])
      assert.equal(await table(name, 'DELETE'), false, `${name} DELETE`);
    assert.equal(await table('appointment_item_resource', 'DELETE'), true);
    for (const [name, col, allowed] of [
      ['appointment_item', 'unit_price', false],
      ['appointment_item', 'service_commission_rate', false],
      ['appointment_item', 'service_id', false],
      ['appointment_item', 'staff_commission_rate', true],
      ['appointment_item', 'status', true],
      ['appointment', 'customer_id', false],
      ['appointment', 'tax_rate', false],
      ['appointment', 'code', false],
      ['appointment', 'status', true],
      ['occupancy', 'start_at', false],
      ['occupancy', 'subject_id', false],
      ['occupancy', 'released_at', true],
      ['slot_hold', 'expires_at', false],
      ['slot_hold', 'planned_items', false],
      ['slot_hold', 'consumed_at', true],
      ['outbox_event', 'payload', false],
      ['outbox_event', 'delivered_destinations', true],
    ])
      assert.equal(await column(name, col, 'UPDATE'), allowed, `${name}.${col} UPDATE`);
    assert.equal(await table('typeorm_migrations', 'SELECT'), true);
    assert.equal(await table('typeorm_migrations', 'INSERT'), false);
  } finally {
    await inspect.destroy();
  }
});

test('RLS: staff see only their tenant; customer sees own appointments across spas, nothing else', async () => {
  for (const [tenant, branch] of [
    [A, A1],
    [B, B1],
  ])
    await ensureSnapshot(client, tenant, branch, D);
  const mineA = await createAppointment(client, { from: '15:00', to: '16:00' });
  const mineB = await createAppointment(client, {
    tenantId: B,
    branchId: B1,
    from: '15:00',
    to: '16:00',
    services: [MOCK.services.hotStone],
  });
  const other = await createAppointment(client, {
    customerId: OTHER_CUSTOMER,
    from: '16:00',
    to: '17:00',
    services: [MOCK.services.skinCare],
  });
  await asContext(client, staffOf(A), () =>
    client.query(
      `INSERT INTO appointment_item_resource (tenant_id, appointment_item_id, resource_id) VALUES ($1, $2, $3), ($1, $4, $3)`,
      [A, mineA.itemIds[0], MOCK.resources.roomA1, other.itemIds[0]],
    ),
  );
  const ids = (rows) => rows.map((row) => row.id).sort();
  const visible = (context, sql) =>
    asContext(client, context, async () => (await client.query(sql)).rows, { commit: false });
  const staffA = await visible(staffOf(A), 'SELECT id FROM appointment');
  assert.ok(
    staffA.some((r) => r.id === mineA.appointmentId) &&
      staffA.some((r) => r.id === other.appointmentId),
  );
  assert.ok(!staffA.some((r) => r.id === mineB.appointmentId), 'tenant B không lộ sang A');
  const customer = { customerId: CUSTOMER, userId: MOCK.users.customer, role: 'CUSTOMER' };
  assert.deepEqual(
    ids(await visible(customer, 'SELECT id FROM appointment')),
    [mineA.appointmentId, mineB.appointmentId].sort(),
  );
  assert.deepEqual(
    ids(await visible(customer, 'SELECT id FROM appointment_item')),
    [...mineA.itemIds, ...mineB.itemIds].sort(),
  );
  assert.equal((await visible(customer, 'SELECT id FROM appointment_item_resource')).length, 1);
  for (const table of [
    'occupancy',
    'planning_snapshot',
    'appointment_status_history',
    'outbox_event',
  ])
    assert.equal((await visible(customer, `SELECT id FROM ${table}`)).length, 0, table);
  assert.equal(
    (await visible({}, 'SELECT id FROM appointment')).length,
    0,
    'không context → không thấy gì',
  );
  // Nhân sự tenant A không thấy nên không sửa được lịch tenant B; khách không có tenant context
  // thì đọc được lịch của mình nhưng mọi ghi bị WITH CHECK chặn.
  const crossTenant = await asContext(client, staffOf(A), () =>
    client.query(`UPDATE appointment SET status = 'IN_PROGRESS' WHERE id = $1`, [
      mineB.appointmentId,
    ]),
  );
  assert.equal(crossTenant.rowCount, 0);
  assert.equal(
    await sqlState(
      asContext(client, customer, () =>
        client.query(`UPDATE appointment SET status = 'IN_PROGRESS' WHERE id = $1`, [
          mineA.appointmentId,
        ]),
      ),
    ),
    '42501',
    'khách không có tenant context không được ghi',
  );
});

test('occupancy is the single authority for holds AND appointment items (BR09)', async () => {
  const hold = await createHold(client, { from: '09:00', to: '10:00' });
  const appointment = await createAppointment(client, { from: '09:30', to: '10:30' });
  const item = { holdId: null, itemId: appointment.itemIds[0], expiresAt: null };
  const subject = MOCK.staff.lan;
  await asContext(client, staffOf(A), () =>
    insertOccupancy(client, A, hold, { subjectId: subject, from: '09:00', to: '10:00' }),
  );
  // Item của lịch tại quầy không được chồng lên hold của khách (và ngược lại): cùng một bảng.
  assert.equal(
    await sqlState(
      asContext(client, staffOf(A), () =>
        insertOccupancy(client, A, item, { subjectId: subject, from: '09:30', to: '10:30' }),
      ),
    ),
    '23P01',
  );
  // KTV chiếm chỗ toàn tenant: branch A2 cùng giờ vẫn bị chặn.
  assert.equal(
    await sqlState(
      asContext(client, staffOf(A), () =>
        insertOccupancy(client, A, item, {
          subjectId: subject,
          branchId: A2,
          from: '09:45',
          to: '10:15',
        }),
      ),
    ),
    '23P01',
  );
  // Chạm đầu-cuối [) không chồng; tài nguyên khác cùng giờ không xung đột; tenant khác độc lập.
  await asContext(client, staffOf(A), async () => {
    await insertOccupancy(client, A, item, { subjectId: subject, from: '10:00', to: '10:30' });
    await insertOccupancy(client, A, item, {
      kind: 'RESOURCE',
      subjectId: MOCK.resources.roomA1,
      from: '10:00',
      to: '10:30',
    });
  });
  // Mỗi dòng đúng một chủ; dòng của hold bắt buộc có hạn, của item không có hạn.
  for (const [owner, label] of [
    [
      { holdId: hold.holdId, itemId: appointment.itemIds[0], expiresAt: hold.expiresAt },
      'two owners',
    ],
    [{ holdId: null, itemId: null, expiresAt: null }, 'no owner'],
    [{ holdId: hold.holdId, itemId: null, expiresAt: null }, 'hold without expiry'],
    [
      { holdId: null, itemId: appointment.itemIds[0], expiresAt: hold.expiresAt },
      'item with expiry',
    ],
  ])
    assert.equal(
      await sqlState(
        asContext(client, staffOf(A), () =>
          insertOccupancy(client, A, owner, { subjectId: tid(), from: '12:00', to: '13:00' }),
        ),
      ),
      '23514',
      label,
    );
  // Dòng đã nhả không còn chặn.
  await asContext(client, staffOf(A), () =>
    client.query(`UPDATE occupancy SET released_at = now() WHERE hold_id = $1`, [hold.holdId]),
  );
  await asContext(client, staffOf(A), () =>
    insertOccupancy(client, A, item, { subjectId: subject, from: '09:00', to: '09:30' }),
  );
});

test('expired hold stops blocking inside prepareDays even when no cleanup worker runs (10m vector)', async () => {
  const subject = tid();
  const stale = await createHold(client, { from: '13:00', to: '14:00', expired: true });
  await asContext(client, staffOf(A), () =>
    insertOccupancy(client, A, stale, { subjectId: subject, from: '13:00', to: '14:00' }),
  );
  // Đọc: hold quá hạn không còn là chỗ bận, kể cả trước khi được nhả.
  const blocking = await store.transaction({ tenantId: A }, (tx) =>
    tx.blocking({ range: vnDayRange(D), staffIds: [subject], resourceIds: [] }),
  );
  assert.equal(blocking.length, 0);
  // Không nhả mà ghi thẳng: EXCLUDE vẫn thấy dòng chưa nhả (vì predicate không dùng now()).
  const appointment = await createAppointment(client, { from: '13:00', to: '14:00' });
  const item = { holdId: null, itemId: appointment.itemIds[0], expiresAt: null };
  assert.equal(
    await sqlState(
      asContext(client, staffOf(A), () =>
        insertOccupancy(client, A, item, { subjectId: subject, from: '13:00', to: '14:00' }),
      ),
    ),
    '23P01',
  );
  // Đúng quy trình: prepareDays nhả hold hết hạn trong khóa ngày rồi mới ghi.
  const outcome = await store.transaction(staffOf(A), async (tx) => {
    const { releasedExpired } = await tx.prepareDays([D]);
    const ids = await tx.insert(
      occupancyDrafts(
        A1,
        [{ startAt: at(D, '13:00'), endAt: at(D, '14:00'), staffId: subject, resourceIds: [] }],
        [item],
      ),
    );
    return { releasedExpired, ids };
  });
  assert.ok(outcome.releasedExpired >= 1);
  assert.equal(outcome.ids.length, 1);
  const inspect = await inspector();
  try {
    const [row] = await inspect.query(`SELECT released_at FROM occupancy WHERE hold_id = $1`, [
      stale.holdId,
    ]);
    assert.ok(row.released_at, 'occupancy của hold hết hạn đã được nhả');
  } finally {
    await inspect.destroy();
  }
  // Hold vượt TTL 10 phút bị DB từ chối.
  assert.equal(
    await sqlState(
      asContext(client, { tenantId: A, customerId: CUSTOMER }, () =>
        client.query(
          `INSERT INTO slot_hold (tenant_id, customer_id, branch_id, local_date, start_at, end_at, expires_at, planned_items,
             catalog_revision, workforce_revision, tax_rate)
           VALUES ($1, $2, $3, $4, $5, $6, now() + interval '10 minutes 1 second', '[{}]', 1, 1, 0.08)`,
          [A, CUSTOMER, A1, D, at(D, '15:00'), at(D, '16:00')],
        ),
      ),
    ),
    '23514',
  );
});

/** Một bên tranh chấp: khóa ngày → nhả hết hạn → đọc chỗ bận dưới khóa → ghi nếu còn trống. */
function contend(
  owner,
  { staffId, resourceId, from = '10:00', to = '11:00', context = staffOf(A) },
) {
  return store
    .transaction(context, async (tx) => {
      await tx.prepareDays([D]);
      const now = await tx.now();
      const rows = await tx.blocking({
        range: { startAt: at(D, from), endAt: at(D, to) },
        staffIds: [staffId],
        resourceIds: [resourceId],
      });
      if (busyFrom(rows, now).length)
        throw new BookingError(409, 'SLOT_TAKEN', 'Khung giờ không còn trống');
      await tx.insert(
        occupancyDrafts(
          A1,
          [{ startAt: at(D, from), endAt: at(D, to), staffId, resourceIds: [resourceId] }],
          [owner],
        ),
      );
      return 'WON';
    })
    .catch((error) => {
      if (error instanceof BookingError && error.code === 'SLOT_TAKEN') return 'TAKEN';
      throw error;
    });
}

test('race vector (NFR-11): 100 concurrent pairs on the same staff and/or resource → exactly one wins', async () => {
  const variants = ['staff+resource', 'staff only', 'resource only'];
  const pairs = [];
  for (let round = 0; round < 100; round++) {
    const variant = variants[round % variants.length];
    const staff = [tid(), tid()];
    const rooms = [tid(), tid()];
    const shared = {
      staff: variant === 'resource only' ? staff : [staff[0], staff[0]],
      rooms: variant === 'staff only' ? rooms : [rooms[0], rooms[0]],
    };
    // Vòng lẻ: khách giữ chỗ (hold) tranh với quầy đặt hộ (item) trên cùng occupancy.
    const first = await createHold(client, { from: '10:00', to: '11:00' });
    const second =
      round % 2
        ? {
            holdId: null,
            itemId: (await createAppointment(client, { from: '10:00', to: '11:00' })).itemIds[0],
            expiresAt: null,
          }
        : await createHold(client, { customerId: OTHER_CUSTOMER, from: '10:00', to: '11:00' });
    pairs.push({ variant, contenders: [first, second], shared });
  }
  const outcomes = await Promise.all(
    pairs.map(({ contenders, shared }) =>
      Promise.all(
        contenders.map((owner, index) =>
          contend(owner, { staffId: shared.staff[index], resourceId: shared.rooms[index] }),
        ),
      ),
    ),
  );
  outcomes.forEach((result, round) =>
    assert.deepEqual(
      result.slice().sort(),
      ['TAKEN', 'WON'],
      `round ${round} (${pairs[round].variant})`,
    ),
  );
});

test('EXCLUDE is the final layer: concurrent writers without planning still get one row, mapped to SLOT_TAKEN', async () => {
  const subject = tid();
  const owners = [
    await createHold(client, { from: '11:00', to: '12:00' }),
    await createHold(client, { customerId: OTHER_CUSTOMER, from: '11:00', to: '12:00' }),
  ];
  // Hai session thô (không advisory lock): session sau chờ dòng chưa commit rồi nhận 23P01.
  const other = await runtimeClient();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [A]);
    await insertOccupancy(client, A, owners[0], { subjectId: subject, from: '11:00', to: '12:00' });
    await other.query('BEGIN');
    await other.query(`SELECT set_config('app.tenant_id', $1, true)`, [A]);
    const pending = sqlState(
      insertOccupancy(other, A, owners[1], { subjectId: subject, from: '11:30', to: '12:30' }),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    await client.query('COMMIT');
    assert.equal(await pending, '23P01');
    await other.query('ROLLBACK');
  } finally {
    await other.end();
  }
  // Qua store, bỏ bước lập lịch: vi phạm EXCLUDE được trả 409 SLOT_TAKEN, transaction rollback.
  const owner = await createHold(client, {
    customerId: OTHER_CUSTOMER,
    from: '11:00',
    to: '12:00',
  });
  await assert.rejects(
    store.transaction(staffOf(A), async (tx) => {
      await tx.prepareDays([D]);
      await tx.insert(
        occupancyDrafts(
          A1,
          [{ startAt: at(D, '11:15'), endAt: at(D, '11:45'), staffId: subject, resourceIds: [] }],
          [owner],
        ),
      );
    }),
    (error) => error instanceof BookingError && error.status === 409 && error.code === 'SLOT_TAKEN',
  );
});

test('store protocol guards: lock before write, one prepare per transaction, release only locked days', async () => {
  const owner = await createHold(client, { from: '16:00', to: '17:00' });
  const draft = occupancyDrafts(
    A1,
    [{ startAt: at(D, '16:00'), endAt: at(D, '17:00'), staffId: tid(), resourceIds: [] }],
    [owner],
  );
  await assert.rejects(
    store.transaction(staffOf(A), (tx) => tx.insert(draft)),
    /prepareDays/,
  );
  await assert.rejects(
    store.transaction(staffOf(A), async (tx) => {
      await tx.prepareDays([D1]);
      await tx.insert(draft);
    }),
    /prepareDays/,
  );
  await assert.rejects(
    store.transaction(staffOf(A), async (tx) => {
      await tx.prepareDays([D]);
      await tx.prepareDays([D1]);
    }),
    /một lần/,
  );
  // Nhả chỗ ngoài ngày đã khóa → lỗi và rollback (chỗ vẫn còn).
  await store.transaction(staffOf(A), async (tx) => {
    await tx.prepareDays([D]);
    await tx.insert(draft);
  });
  await assert.rejects(
    store.transaction(staffOf(A), async (tx) => {
      await tx.prepareDays([D1]);
      await tx.release({ holdId: owner.holdId });
    }),
    /prepareDays/,
  );
  const released = await store.transaction(staffOf(A), async (tx) => {
    await tx.prepareDays([D1, D]);
    return tx.release({ holdId: owner.holdId });
  });
  assert.equal(released, 1);
});

test('planner + store end to end on mock snapshots: second customer cannot take the shared room', async () => {
  const scope = { tenantId: A, branchId: A1, date: D1 };
  const ctx = { requestId: tid(), bearerToken: null };
  const day = planningDay(
    scope,
    await deps.catalog.publishedDay(scope, ctx),
    await deps.workforce.publishedDay(scope, ctx),
  );
  await ensureSnapshot(client, A, A1, D1);
  const reserve = (customerId, serviceId, from) =>
    store.transaction({ tenantId: A, customerId, role: 'CUSTOMER' }, async (tx) => {
      await tx.prepareDays([D1]);
      const now = await tx.now();
      const rows = await tx.blocking({
        range: vnDayRange(D1),
        staffIds: day.workforce.staff.map((s) => s.id),
        resourceIds: day.catalog.resources.map((r) => r.id),
      });
      const plan = planVisit({
        day,
        items: [{ serviceId }],
        startAt: at(D1, from),
        busy: busyFrom(rows, now),
      });
      if (!plan) throw new BookingError(409, 'SLOT_TAKEN', 'Khung giờ không còn trống');
      // Bản ghi hold do use case D2 tạo trong cùng giao dịch; ở đây chỉ cần làm chủ cho occupancy.
      const hold = await createHold(client, {
        customerId,
        date: D1,
        startAt: plan.startAt,
        endAt: plan.endAt,
      });
      await tx.insert(
        occupancyDrafts(
          A1,
          plan.items,
          plan.items.map(() => hold),
        ),
      );
      return plan;
    });
  const first = await reserve(CUSTOMER, MOCK.services.massage, '10:00');
  assert.deepEqual(
    [first.items[0].staffId, first.items[0].resourceIds],
    [MOCK.staff.lan, [MOCK.resources.roomA1]],
  );
  // KTV điều động còn rảnh nhưng phòng 101 (cả hai dịch vụ cần) đã bị giữ.
  await assert.rejects(
    reserve(OTHER_CUSTOMER, MOCK.services.skinCare, '10:15'),
    (e) => e.code === 'SLOT_TAKEN',
  );
  const later = await reserve(OTHER_CUSTOMER, MOCK.services.skinCare, '11:00');
  assert.deepEqual(later.items[0].resourceIds, [MOCK.resources.roomA1, MOCK.resources.deviceA1]);
});

test('state machine guards in DB: terminal never reopens, time/staff change only before start', async () => {
  const { appointmentId, itemIds } = await createAppointment(client, {
    from: '17:00',
    to: '18:00',
  });
  const update = (sql, args) =>
    sqlState(asContext(client, staffOf(A), () => client.query(sql, args)));
  assert.equal(
    await update(`UPDATE appointment SET status = 'COMPLETED' WHERE id = $1`, [appointmentId]),
    '23514',
  );
  assert.equal(
    await update(`UPDATE appointment_item SET status = 'DONE' WHERE id = $1`, [itemIds[0]]),
    '23514',
  );
  assert.equal(
    await update(`UPDATE appointment SET status = 'IN_PROGRESS' WHERE id = $1`, [appointmentId]),
    null,
  );
  assert.equal(
    await update(
      `UPDATE appointment SET start_at = start_at + interval '15 minutes' WHERE id = $1`,
      [appointmentId],
    ),
    '23514',
  );
  assert.equal(
    await update(`UPDATE appointment_item SET status = 'IN_PROGRESS' WHERE id = $1`, [itemIds[0]]),
    null,
  );
  assert.equal(
    await update(`UPDATE appointment_item SET staff_id = $2 WHERE id = $1`, [
      itemIds[0],
      MOCK.staff.dispatch,
    ]),
    '23514',
  );
  assert.equal(
    await update(`UPDATE appointment_item SET status = 'DONE' WHERE id = $1`, [itemIds[0]]),
    null,
  );
  assert.equal(
    await update(`UPDATE appointment_item SET status = 'IN_PROGRESS' WHERE id = $1`, [itemIds[0]]),
    '23514',
  );
  assert.equal(
    await update(`UPDATE appointment_item SET unit_price = 1 WHERE id = $1`, [itemIds[0]]),
    '42501',
  );
  assert.equal(
    await update(`UPDATE appointment SET status = 'COMPLETED' WHERE id = $1`, [appointmentId]),
    null,
  );
  assert.equal(
    await update(`UPDATE appointment SET status = 'CONFIRMED' WHERE id = $1`, [appointmentId]),
    '23514',
  );
  // CANCELLED/NO_SHOW bắt buộc cause + reason + actor; trạng thái khác không được mang chúng.
  const cancelled = await createAppointment(client, {
    from: '17:00',
    to: '18:00',
    services: [MOCK.services.skinCare],
  });
  assert.equal(
    await update(`UPDATE appointment SET status = 'CANCELLED' WHERE id = $1`, [
      cancelled.appointmentId,
    ]),
    '23514',
  );
  assert.equal(
    await update(
      `UPDATE appointment SET status = 'NO_SHOW', cancellation_cause = 'CUSTOMER', cancel_reason = 'Khách không đến', cancelled_by = $2 WHERE id = $1`,
      [cancelled.appointmentId, RECEPTIONIST],
    ),
    null,
  );
  // Lịch sử: append-only, chỉ cạnh hợp lệ của state machine.
  const history = (kind, from, to, reason = null) =>
    update(
      `INSERT INTO appointment_status_history (tenant_id, appointment_id, from_status, to_status, change_kind, actor_id, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [A, appointmentId, from, to, kind, RECEPTIONIST, reason],
    );
  assert.equal(await history('CREATED', null, 'CONFIRMED'), null);
  assert.equal(await history('CHECKED_IN', 'CONFIRMED', 'COMPLETED'), '23514');
  assert.equal(await history('CANCELLED', 'CONFIRMED', 'CANCELLED'), '23514', 'thiếu lý do');
  assert.equal(await update(`UPDATE appointment_status_history SET reason = 'x'`), '42501');
  assert.equal(await update(`DELETE FROM appointment_status_history`), '42501');
  // BR08: một dịch vụ chỉ xuất hiện một lần trong một lượt hẹn.
  assert.equal(
    await update(
      `INSERT INTO appointment_item (tenant_id, appointment_id, service_id, service_name, staff_id, staff_name, unit_price, start_at, end_at)
       SELECT tenant_id, appointment_id, service_id, service_name, staff_id, staff_name, unit_price, start_at, end_at
       FROM appointment_item WHERE id = $1`,
      [itemIds[0]],
    ),
    '23505',
  );
});

test('outbox: written in tenant context, delivery columns updated only by the dispatcher context', async () => {
  const event = { eventId: tid(), aggregateId: tid() };
  const insert = (context, destinations) =>
    sqlState(
      asContext(client, context, () =>
        client.query(
          `INSERT INTO outbox_event (tenant_id, event_id, event_type, aggregate_id, aggregate_version, occurred_at, request_id, payload, destinations)
           VALUES ($1, $2, 'appointment.created.v1', $3, 1, now(), $4, '{}', $5)`,
          [A, event.eventId, event.aggregateId, tid(), JSON.stringify(destinations)],
        ),
      ),
    );
  assert.equal(await insert(staffOf(A), ['smtp']), '23514', 'chỉ đích consumer đã chốt');
  assert.equal(await insert(staffOf(B), ['notification']), '42501', 'sai tenant');
  assert.equal(await insert(staffOf(A), ['notification']), null);
  const tenantUpdate = await asContext(client, staffOf(A), () =>
    client.query(`UPDATE outbox_event SET attempts = attempts + 1 WHERE event_id = $1`, [
      event.eventId,
    ]),
  );
  assert.equal(tenantUpdate.rowCount, 0, 'request nghiệp vụ không sửa trạng thái giao nhận');
  const dispatcher = { role: 'OUTBOX_DISPATCHER' };
  const pending = await asContext(client, dispatcher, () =>
    client.query(
      `SELECT event_id FROM outbox_event WHERE jsonb_array_length(delivered_destinations) < jsonb_array_length(destinations) FOR UPDATE SKIP LOCKED`,
    ),
  );
  assert.ok(pending.rows.some((row) => row.event_id === event.eventId));
  const delivered = await asContext(client, dispatcher, () =>
    client.query(
      `UPDATE outbox_event SET delivered_destinations = '["notification"]', attempts = attempts + 1 WHERE event_id = $1`,
      [event.eventId],
    ),
  );
  assert.equal(delivered.rowCount, 1);
  assert.equal(
    await sqlState(
      asContext(client, dispatcher, () =>
        client.query(`UPDATE outbox_event SET payload = '{"x":1}'`),
      ),
    ),
    '42501',
  );
});

test('down is refused once booking data exists (lossy rollback blocked, data intact)', async () => {
  const result = cli('migration:revert');
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /Không thể down khi đã có dữ liệu booking/);
  const inspect = await inspector();
  try {
    const [row] = await inspect.query('SELECT count(*)::int AS n FROM occupancy');
    assert.ok(row.n > 0);
    assert.match(cli('migration:show').stdout, /\[X\].*InitialBooking1794933404773/);
  } finally {
    await inspect.destroy();
  }
});
