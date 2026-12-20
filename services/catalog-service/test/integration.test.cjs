// Run through `pnpm --filter @spa/catalog-service test:integration` (disposable PostgreSQL only).
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const { Client } = require('pg');
const { DataSource } = require('typeorm');
const { databaseOptions } = require('../dist/infrastructure/database/config');
const { seedCatalog, id } = require('../dist/infrastructure/database/seed');
const { buildSnapshotFromDatabase } = require('../dist/infrastructure/database/planning-source');

if (!/^catalog_[a-z0-9_]+_test$/.test(process.env.DB_NAME ?? ''))
  throw new Error('Integration test chỉ chạy trên catalog_*_test');

const A = id('10', 1);
const B = id('10', 2);
const OWNER_A = id('90', 2);
const now = new Date();
const tables = [
  'branch',
  'service_category',
  'service',
  'service_price',
  'resource_type',
  'resource',
  'service_resource_requirement',
  'catalog_planning_day',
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
async function adminSource() {
  const source = new DataSource(databaseOptions('migration'));
  await source.initialize();
  return source;
}
/** Superuser connection for cross-tenant assertions only (bypasses RLS). */
async function inspector() {
  const source = new DataSource({
    ...databaseOptions('migration'),
    username: process.env.DB_INSPECT_USER,
    password: process.env.DB_INSPECT_PASSWORD,
  });
  await source.initialize();
  return source;
}
async function runtime() {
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
/** Runs `fn` as catalog_app inside one transaction with SET LOCAL tenant/user context. */
async function asTenant(client, tenantId, fn, userId = OWNER_A) {
  await client.query('BEGIN');
  try {
    if (tenantId) await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [userId]);
    return await fn();
  } finally {
    await client.query('ROLLBACK');
  }
}
async function sqlState(promise) {
  try {
    await promise;
  } catch (error) {
    return error.code;
  }
  return null;
}

test('fresh schema: migrate, lossless down while empty, migrate again', () => {
  for (const step of ['migration:run', 'migration:revert', 'migration:run']) {
    const result = cli(step);
    assert.equal(result.status, 0, `${step}: ${result.stderr}${result.stdout}`);
  }
  // revert chỉ lùi migration mới nhất (bỏ unique index, lossless); lùi tiếp về DB rỗng rồi chạy lại.
  for (const step of ['migration:revert', 'migration:revert', 'migration:run']) {
    const result = cli(step);
    assert.equal(result.status, 0, `${step}: ${result.stderr}${result.stdout}`);
  }
  const show = cli('migration:show');
  assert.match(show.stdout, /\[X\].*InitialCatalog1794873600000/);
  assert.match(show.stdout, /\[X\].*UniqueCatalogNames1797760327266/);
  assert.doesNotMatch(show.stdout, /\[ \]/);
});

test('seed is idempotent and publishes D, D+1 for every fixture branch', async () => {
  const source = await adminSource();
  const inspect = await inspector();
  try {
    const [{ rolsuper, rolbypassrls }] = await source.query(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
    );
    assert.deepEqual([rolsuper, rolbypassrls], [false, false], 'migrator must be least-privilege');
    const fixture = await seedCatalog(source, now);
    const count = async () =>
      Object.fromEntries(
        await Promise.all(
          tables.map(async (table) => [
            table,
            Number((await inspect.query(`SELECT count(*)::int AS n FROM ${table}`))[0].n),
          ]),
        ),
      );
    const first = await count();
    await seedCatalog(source, now);
    assert.deepEqual(await count(), first);
    assert.deepEqual(first, {
      branch: 3,
      service_category: 3,
      service: 3,
      service_price: 3,
      resource_type: 3,
      resource: 4,
      service_resource_requirement: 4,
      catalog_planning_day: 6,
    });
    const [day] = await inspect.query(
      `SELECT snapshot FROM catalog_planning_day WHERE branch_id = $1 AND local_date = $2`,
      [id('20', 1), fixture.publishDates[0]],
    );
    const s = day.snapshot;
    assert.equal(s.openAt, `${fixture.publishDates[0]}T02:00:00Z`);
    assert.equal(s.closeAt, `${fixture.publishDates[0]}T11:00:00Z`);
    assert.deepEqual(
      s.services.map((x) => [x.id, x.unitPrice, x.durationMinutes, x.requirements.length]),
      [
        [id('40', 1), 500000, 60, 1],
        [id('40', 2), 300000, 45, 2],
      ],
    );
    assert.deepEqual(
      s.resources.map((r) => r.id),
      [id('60', 1), id('60', 2)],
    );
  } finally {
    await source.destroy();
    await inspect.destroy();
  }
});

test('snapshot excludes inactive resource types and categories', async () => {
  const source = await adminSource();
  const runner = source.createQueryRunner();
  await runner.startTransaction();
  try {
    await runner.query(`SELECT set_config('app.tenant_id', $1, true)`, [A]);
    const snapshot = () =>
      buildSnapshotFromDatabase(runner.manager, {
        tenantId: A,
        branchId: id('20', 1),
        date: '2030-01-07',
        revision: 1,
        priceAt: new Date(),
      });
    await runner.query('UPDATE resource_type SET is_active = false WHERE id = $1', [id('61', 2)]);
    let s = await snapshot();
    assert.deepEqual(
      s.services.map((x) => x.id),
      [id('40', 1)],
      'service requiring an inactive type is not sellable',
    );
    assert.deepEqual(
      s.resources.map((r) => r.id),
      [id('60', 1)],
    );
    await runner.query('UPDATE service_category SET is_active = false WHERE id = $1', [
      id('41', 1),
    ]);
    s = await snapshot();
    assert.deepEqual(s.services, []);
  } finally {
    await runner.rollbackTransaction();
    await runner.release();
    await source.destroy();
  }
});

test('runtime role sees nothing without tenant context and only own tenant with it', async () => {
  const client = await runtime();
  try {
    const [{ rolsuper, rolbypassrls }] = (
      await client.query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`)
    ).rows;
    assert.deepEqual([rolsuper, rolbypassrls], [false, false]);
    await asTenant(client, null, async () => {
      for (const table of tables)
        assert.equal(
          (await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n,
          0,
          table,
        );
    });
    await asTenant(client, A, async () => {
      const rows = (await client.query('SELECT tenant_id FROM branch')).rows;
      assert.equal(rows.length, 2);
      assert.ok(rows.every((row) => row.tenant_id === A));
      // Guessing tenant B ids returns nothing (404 at API level).
      assert.equal(
        (await client.query('SELECT 1 FROM service WHERE id = $1', [id('40', 3)])).rowCount,
        0,
      );
    });
    await asTenant(client, B, async () => {
      assert.equal((await client.query('SELECT 1 FROM branch')).rowCount, 1);
    });
  } finally {
    await client.end();
  }
});

test('RLS WITH CHECK and composite FKs block cross-tenant writes', async () => {
  const client = await runtime();
  try {
    await asTenant(client, A, async () => {
      assert.equal(
        await sqlState(
          client.query(`INSERT INTO branch(tenant_id,name,address) VALUES ($1,'X','Y')`, [B]),
        ),
        '42501',
      );
    });
    await asTenant(client, A, async () => {
      // Tenant A resource pointing at tenant B resource type / branch.
      assert.equal(
        await sqlState(
          client.query(
            `INSERT INTO resource(tenant_id,branch_id,type_id,name) VALUES ($1,$2,$3,'X')`,
            [A, id('20', 1), id('61', 3)],
          ),
        ),
        '23503',
      );
    });
    await asTenant(client, A, async () => {
      assert.equal(
        await sqlState(
          client.query(
            `INSERT INTO service_resource_requirement(tenant_id,service_id,resource_type_id,quantity)
             VALUES ($1,$2,$3,1)`,
            [A, id('40', 3), id('61', 1)],
          ),
        ),
        '23503',
      );
    });
    await asTenant(client, A, async () => {
      assert.equal(
        await sqlState(
          client.query(`UPDATE resource SET tenant_id = $1 WHERE id = $2`, [B, id('60', 1)]),
        ),
        '42501',
      );
    });
  } finally {
    await client.end();
  }
});

test('constraints: unique names, price no-overlap/integer, quantity and snapshot identity', async () => {
  const client = await runtime();
  try {
    const cases = [
      [`INSERT INTO service_category(tenant_id,name) VALUES ($1,'MASSAGE')`, [A], '23505'],
      [`INSERT INTO resource_type(tenant_id,name) VALUES ($1,'phòng trị liệu')`, [A], '23505'],
      [
        `INSERT INTO service_price(tenant_id,service_id,amount,effective_from,changed_by)
         VALUES ($1,$2,600000,now(),$3)`,
        [A, id('40', 1), OWNER_A],
        '23P01',
      ],
      [
        `INSERT INTO service_price(tenant_id,service_id,amount,effective_from,effective_to,changed_by)
         VALUES ($1,$2,1000.5,'2025-01-01','2025-02-01',$3)`,
        [A, id('40', 1), OWNER_A],
        '23514',
      ],
      [
        `UPDATE service_resource_requirement SET quantity = 21 WHERE id = $1`,
        [id('62', 1)],
        '23514',
      ],
      [`UPDATE service SET duration_minutes = 601 WHERE id = $1`, [id('40', 1)], '23514'],
      [`UPDATE resource SET status = 'IN_USE' WHERE id = $1`, [id('60', 1)], '23514'],
      [
        `INSERT INTO catalog_planning_day(tenant_id,branch_id,local_date,snapshot)
         VALUES ($1,$2,'2030-01-01',$3)`,
        [A, id('20', 1), { tenantId: B, branchId: id('20', 1), date: '2030-01-01', revision: 1 }],
        '23514',
      ],
    ];
    for (const [sql, params, code] of cases)
      await asTenant(client, A, async () =>
        assert.equal(await sqlState(client.query(sql, params)), code, sql),
      );
    await asTenant(client, A, async () => {
      const [{ date }] = (
        await client.query(
          `SELECT to_char(local_date,'YYYY-MM-DD') AS date FROM catalog_planning_day LIMIT 1`,
        )
      ).rows;
      assert.equal(
        await sqlState(
          client.query(
            `INSERT INTO catalog_planning_day(tenant_id,branch_id,local_date,snapshot)
             VALUES ($1,$2,$3,$4)`,
            [A, id('20', 1), date, { tenantId: A, branchId: id('20', 1), date, revision: 1 }],
          ),
        ),
        '23505',
      );
    });
  } finally {
    await client.end();
  }
});

test('runtime grants keep snapshots, price history and audit append-only', async () => {
  const client = await runtime();
  try {
    const denied = [
      [`UPDATE catalog_planning_day SET revision = 2`, []],
      [`DELETE FROM catalog_planning_day`, []],
      [`UPDATE service_price SET amount = 1`, []],
      [`DELETE FROM service_price`, []],
      [`DELETE FROM branch`, []],
      [`DELETE FROM service`, []],
      [`UPDATE audit_log SET reason = 'x'`, []],
      [`INSERT INTO typeorm_migrations(timestamp,name) VALUES (1,'x')`, []],
      [`CREATE TABLE hack(id int)`, []],
    ];
    for (const [sql] of denied)
      await asTenant(client, A, async () =>
        assert.equal(await sqlState(client.query(sql)), '42501', sql),
      );
    await asTenant(client, A, async () => {
      // Closing the open price period is the only allowed price-history mutation.
      const closed = await client.query(
        `UPDATE service_price SET effective_to = now() + interval '1 day' WHERE service_id = $1`,
        [id('40', 1)],
      );
      assert.equal(closed.rowCount, 1);
      // Requirement replacement (PUT) needs DELETE on that table only.
      assert.equal(
        (
          await client.query('DELETE FROM service_resource_requirement WHERE id = $1', [
            id('62', 1),
          ])
        ).rowCount,
        1,
      );
      await client.query(
        `INSERT INTO audit_log(tenant_id,actor_id,action,entity_type,entity_id,request_id)
         VALUES ($1,$2,'TEST','branch',$3,gen_random_uuid())`,
        [A, OWNER_A, id('20', 1)],
      );
      assert.equal(
        await sqlState(
          client.query(
            `INSERT INTO audit_log(tenant_id,actor_id,action,entity_type,entity_id,request_id)
             VALUES ($1,$2,'TEST','branch',$3,gen_random_uuid())`,
            [A, id('90', 3), id('20', 1)],
          ),
        ),
        '42501',
      );
    });
    await asTenant(client, A, async () => {
      // Tenant context cannot write platform (NULL tenant) audit rows.
      assert.equal(
        await sqlState(
          client.query(
            `INSERT INTO audit_log(tenant_id,actor_id,action,entity_type,entity_id,request_id)
             VALUES (NULL,$1,'TEST','branch',$2,gen_random_uuid())`,
            [OWNER_A, id('20', 1)],
          ),
        ),
        '42501',
      );
    });
    await asTenant(client, null, async () => {
      // Platform audit (tenant_id NULL, docs/02-architecture.md) is writable/readable only
      // without tenant context, and tenant rows stay hidden there.
      await client.query(
        `INSERT INTO audit_log(tenant_id,actor_id,action,entity_type,entity_id,request_id)
         VALUES (NULL,$1,'TEST','branch',$2,gen_random_uuid())`,
        [OWNER_A, id('20', 1)],
      );
      const rows = (await client.query('SELECT tenant_id FROM audit_log')).rows;
      assert.ok(rows.length >= 1 && rows.every((row) => row.tenant_id === null));
      // Expired idempotency keys can be purged by the runtime role.
      await client.query('DELETE FROM idempotency_record WHERE expires_at < now()');
    });
  } finally {
    await client.end();
  }
});

test('down refuses to drop populated catalog tables', () => {
  // Migration unique-name lùi lossless (chỉ bỏ index) kể cả khi có dữ liệu...
  const names = cli('migration:revert');
  assert.equal(names.status, 0, names.stderr + names.stdout);
  // ...còn schema khởi tạo thì từ chối vì đã có dữ liệu.
  const result = cli('migration:revert');
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /Không thể down khi đã có dữ liệu/);
  const rerun = cli('migration:run');
  assert.equal(rerun.status, 0, rerun.stderr + rerun.stdout);
  const show = cli('migration:show').stdout;
  assert.match(show, /\[X\].*InitialCatalog1794873600000/);
  assert.match(show, /\[X\].*UniqueCatalogNames1797760327266/);
});

test('unique-name migration stops on existing duplicates instead of renaming data', async () => {
  const revert = cli('migration:revert');
  assert.equal(revert.status, 0, revert.stderr + revert.stdout);
  const source = await adminSource();
  try {
    // Mô phỏng dữ liệu cũ trước migration: hai tài nguyên trùng tên trong một chi nhánh.
    await source.transaction(async (manager) => {
      await manager.query(`SELECT set_config('app.tenant_id', $1, true)`, [id('10', 1)]);
      await manager.query(
        `INSERT INTO resource (tenant_id, branch_id, type_id, name)
         VALUES ($1, $2, $3, 'Trùng cũ'), ($1, $2, $3, 'trùng cũ')`,
        [id('10', 1), id('20', 1), id('61', 1)],
      );
    });
    const blocked = cli('migration:run');
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stdout + blocked.stderr, /tài nguyên trùng tên trong cùng chi nhánh/);
    assert.match(cli('migration:show').stdout, /\[ \].*UniqueCatalogNames1797760327266/);
    // Owner xử lý dữ liệu rồi chạy lại được. Ở đây xóa hẳn dòng thử để không lọt vào snapshot
    // của các suite sau (cùng database).
    await source.transaction(async (manager) => {
      await manager.query(`SELECT set_config('app.tenant_id', $1, true)`, [id('10', 1)]);
      await manager.query(
        `DELETE FROM resource WHERE tenant_id = $1 AND lower(name) = 'trùng cũ'`,
        [id('10', 1)],
      );
    });
  } finally {
    await source.destroy();
  }
  const fixed = cli('migration:run');
  assert.equal(fixed.status, 0, fixed.stderr + fixed.stdout);
});

test('IT10: catalog runtime role cannot connect to other service databases from postgres-init.sh', async () => {
  for (const database of ['identity_db', 'booking_db', 'payment_db']) {
    const other = new Client({
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT),
      database,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
    });
    await assert.rejects(other.connect(), (error) => error.code === '42501', database);
    await other.end().catch(() => {});
  }
});
