require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { DataSource } = require('typeorm');
const { databaseOptions } = require('../dist/infrastructure/database/config');
const event = require('./fixtures/item-completed.json');

const tenantA = event.tenantId;
const tenantB = '10000000-0000-4000-8000-000000000002';
const branchA = '20000000-0000-4000-8000-000000000001';
const branchB = event.payload.branchId;
const serviceId = event.payload.item.serviceId;
const staffA = event.payload.item.staffId;
const staffB = '50000000-0000-4000-8000-000000000002';
const userA = '60000000-0000-4000-8000-000000000001';
const userB = '60000000-0000-4000-8000-000000000002';
const date = '2026-11-30';
const startAt = event.payload.item.startAt;
const endAt = event.payload.item.endAt;

function asActor(db, tenant, work, role = 'TENANT_OWNER', user = userA) {
  return db.transaction(async (tx) => {
    await tx.query(
      `SELECT set_config('app.tenant_id', $1, true), set_config('app.role', $2, true),
        set_config('app.user_id', $3, true)`,
      [tenant, role, user],
    );
    return work(tx);
  });
}

function shift(tx, tenant, branch, start, end) {
  return tx.query(
    `INSERT INTO work_shift (tenant_id, staff_id, branch_id, local_date, start_at, end_at, created_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [tenant, staffA, branch, date, start, end, userA],
  );
}

const hasCode = (code) => (error) => error.code === code;

test('PostgreSQL 16 applies the schema and enforces the Workforce day-one invariants', async (t) => {
  assert.equal(process.env.DB_NAME, 'workforce_foundation_test');
  const admin = new DataSource(databaseOptions('migration'));
  const runtime = new DataSource(databaseOptions('runtime'));
  t.after(async () => {
    if (runtime.isInitialized) await runtime.destroy();
    if (admin.isInitialized) await admin.destroy();
  });
  await admin.initialize();
  await admin.query('CREATE EXTENSION IF NOT EXISTS btree_gist');
  const [createRole] = await admin.query(
    "SELECT format('CREATE ROLE workforce_app LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD %L', $1::text) AS sql",
    [process.env.DB_PASSWORD],
  );
  await admin.query(createRole.sql);
  await admin.query('REVOKE CONNECT ON DATABASE workforce_foundation_test FROM PUBLIC');
  await admin.query('GRANT CONNECT ON DATABASE workforce_foundation_test TO workforce_app');

  await t.test('fresh apply, empty rollback, then reapply with no pending migration', async () => {
    assert.equal((await admin.runMigrations()).length, 3);
    await admin.undoLastMigration();
    await admin.undoLastMigration();
    await admin.undoLastMigration();
    assert.equal((await admin.runMigrations()).length, 3);
    assert.deepEqual(await admin.runMigrations(), []);
    await runtime.initialize();
    const [role] = await runtime.query(
      'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
    );
    assert.deepEqual(role, { rolsuper: false, rolbypassrls: false });
    assert.equal((await runtime.query('SELECT * FROM typeorm_migrations')).length, 3);
  });

  await t.test('runtime credentials cannot connect to a different database', async () => {
    // Disposable sentinel database on the same test server. It has no service schema or data.
    await admin.query('CREATE DATABASE workforce_connect_denied_test');
    await admin.query('REVOKE CONNECT ON DATABASE workforce_connect_denied_test FROM PUBLIC');
    const other = new DataSource({
      ...databaseOptions('runtime'),
      database: 'workforce_connect_denied_test',
    });
    try {
      await assert.rejects(other.initialize(), hasCode('42501'));
    } finally {
      if (other.isInitialized) await other.destroy();
    }
  });

  const insertProfile = (tx, tenant, staff, user) =>
    tx.query(
      `INSERT INTO staff_profile (id, tenant_id, user_id, branch_id, full_name, phone, service_ids, commission_rate)
        VALUES ($1, $2, $3, $4, 'Nguyễn An', '0900000001', ARRAY[$5::uuid], 0.1)
        ON CONFLICT (tenant_id, id) DO NOTHING`,
      [staff, tenant, user, branchA, serviceId],
    );

  await t.test('tenant RLS isolates data and profiles retain a distinct account ID', async () => {
    await asActor(runtime, tenantA, (tx) => insertProfile(tx, tenantA, staffA, userA));
    await asActor(runtime, tenantA, (tx) => insertProfile(tx, tenantA, staffA, userA));
    await asActor(runtime, tenantB, (tx) => insertProfile(tx, tenantB, staffB, userB));
    const rows = await asActor(runtime, tenantA, (tx) =>
      tx.query('SELECT id, user_id FROM staff_profile'),
    );
    assert.deepEqual(rows, [{ id: staffA, user_id: userA }]);
    assert.deepEqual(await runtime.query('SELECT id FROM staff_profile'), []);
    await assert.rejects(
      asActor(runtime, tenantA, (tx) => insertProfile(tx, tenantA, staffB, staffB)),
      hasCode('23514'),
    );
    await assert.rejects(
      asActor(runtime, tenantA, (tx) => shift(tx, tenantB, branchA, startAt, endAt)),
      hasCode('42501'),
    );
    await assert.rejects(
      asActor(runtime, tenantB, (tx) => shift(tx, tenantB, branchA, startAt, endAt)),
      hasCode('23503'),
    );
  });

  await t.test(
    'identical times across branches cannot both commit and adjacent shifts are allowed',
    async () => {
      const attempts = await Promise.allSettled(
        [branchA, branchB].map((branch) =>
          asActor(runtime, tenantA, (tx) => shift(tx, tenantA, branch, startAt, endAt)),
        ),
      );
      assert.equal(attempts.filter(({ status }) => status === 'fulfilled').length, 1);
      assert.equal(attempts.find(({ status }) => status === 'rejected').reason.code, '23P01');
      await asActor(runtime, tenantA, (tx) =>
        shift(tx, tenantA, branchB, endAt, '2026-11-30T03:00:00Z'),
      );
      await assert.rejects(
        asActor(runtime, tenantA, (tx) =>
          shift(tx, tenantA, branchB, '2026-11-30T16:00:00Z', '2026-11-30T17:00:00Z'),
        ),
        hasCode('23514'),
      );
    },
  );

  await t.test('published JSON retains specialties and rate after a master edit', async () => {
    const snapshot = {
      tenantId: tenantA,
      branchId: branchB,
      date,
      revision: 1,
      staff: [
        {
          id: staffA,
          userId: userA,
          fullName: 'Nguyễn An',
          serviceIds: [serviceId],
          commissionRate: 0.1,
          shifts: [{ startAt: endAt, endAt: '2026-11-30T03:00:00Z' }],
        },
      ],
    };
    const publish = (data) =>
      asActor(runtime, tenantA, (tx) =>
        tx.query(
          'INSERT INTO workforce_planning_day (tenant_id, branch_id, local_date, snapshot) VALUES ($1, $2, $3, $4)',
          [tenantA, branchB, date, data],
        ),
      );
    await assert.rejects(publish({ ...snapshot, tenantId: tenantB }), hasCode('23514'));
    await publish(snapshot);
    await assert.rejects(publish(snapshot), hasCode('23505'));
    await asActor(runtime, tenantA, (tx) =>
      tx.query(
        'UPDATE staff_profile SET commission_rate = 0, service_ids = ARRAY[]::uuid[] WHERE id = $1',
        [staffA],
      ),
    );
    const [published] = await asActor(
      runtime,
      tenantA,
      (tx) => tx.query('SELECT snapshot FROM workforce_planning_day'),
      'PLANNING_READER',
    );
    assert.deepEqual(published.snapshot, snapshot);
    await assert.rejects(
      asActor(runtime, tenantA, (tx) => tx.query('UPDATE workforce_planning_day SET revision = 2')),
      hasCode('42501'),
    );
    await assert.rejects(
      asActor(runtime, tenantA, (tx) => tx.query('DELETE FROM workforce_planning_day')),
      hasCode('42501'),
    );
  });

  await t.test('ledger permits one original row per DONE item and protects history', async () => {
    const record = (eventId) =>
      asActor(
        runtime,
        tenantA,
        (tx) =>
          tx.query(
            `INSERT INTO commission_record (
        tenant_id, appointment_item_id, staff_id, branch_id, base_amount, applied_rate, rate_source,
        amount, pay_period, actor_id, event_id
      ) VALUES ($1, $2, $3, $4, 500000, 0.1, 'STAFF', 50000, '2026-12', $5, $6)`,
            [tenantA, event.aggregateId, staffA, branchB, userA, eventId],
          ),
        'EVENT_WORKER',
      );
    await record(event.eventId);
    await assert.rejects(record(event.requestId), hasCode('23505'));
    const own = await asActor(
      runtime,
      tenantA,
      (tx) => tx.query('SELECT amount FROM commission_record'),
      'STAFF',
    );
    assert.deepEqual(own, [{ amount: '50000.00' }]);
    const other = await asActor(
      runtime,
      tenantA,
      (tx) => tx.query('SELECT amount FROM commission_record'),
      'STAFF',
      userB,
    );
    assert.deepEqual(other, []);
    await assert.rejects(
      asActor(runtime, tenantA, (tx) => tx.query('DELETE FROM commission_record')),
      hasCode('42501'),
    );
    await admin.undoLastMigration();
    await admin.undoLastMigration();
    await assert.rejects(admin.undoLastMigration(), /đã có dữ liệu/);
    assert.equal((await runtime.query('SELECT * FROM typeorm_migrations')).length, 1);
    await admin.query(
      "INSERT INTO inbox_event (tenant_id, event_id, consumer) VALUES ($1, $2, 'workforce')",
      [tenantA, event.requestId],
    );
    const applied = await admin.runMigrations();
    assert.deepEqual(
      applied.map((migration) => migration.name),
      ['WorkforceIdempotencyExpiry1795236294859', 'WorkforceCompletionInbox1795237295486'],
    );
    const [legacy] = await admin.query(
      'SELECT appointment_item_id, staff_id FROM inbox_event WHERE event_id = $1',
      [event.requestId],
    );
    assert.deepEqual(legacy, { appointment_item_id: null, staff_id: null });
    const [original] = await asActor(
      runtime,
      tenantA,
      (tx) => tx.query('SELECT amount FROM commission_record'),
      'STAFF',
    );
    assert.equal(original.amount, '50000.00');
  });
});
