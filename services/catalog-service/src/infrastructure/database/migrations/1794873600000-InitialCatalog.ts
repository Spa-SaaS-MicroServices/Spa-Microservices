import type { MigrationInterface, QueryRunner } from 'typeorm';

const tenantTables = [
  'branch',
  'service_category',
  'service',
  'service_price',
  'resource_type',
  'resource',
  'service_resource_requirement',
  'catalog_planning_day',
] as const;
const allTables = [...tenantTables, 'idempotency_record', 'audit_log'] as const;

/**
 * DB2: first catalog schema (T-M2-D1). No API/event change; contract bundle stays 1.0.1.
 * Tenant tables: FORCE RLS + composite (tenant_id,id) FKs. Planning snapshot/audit/price
 * history are append-only for the runtime role. Review SQL with `db:sql` before applying.
 */
export class InitialCatalog1794873600000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`SET LOCAL statement_timeout = '60s'`);
    await queryRunner.query(`
      CREATE FUNCTION app_current_tenant() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

      CREATE TABLE branch (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1 CHECK(version > 0),
        tenant_id uuid NOT NULL,
        name varchar(120) NOT NULL CHECK(length(btrim(name)) > 0),
        address varchar(255) NOT NULL CHECK(length(btrim(address)) > 0),
        lat numeric CHECK(lat BETWEEN -90 AND 90), lng numeric CHECK(lng BETWEEN -180 AND 180),
        opening_hours jsonb NOT NULL DEFAULT '[]'
          CHECK(jsonb_typeof(opening_hours) = 'array' AND jsonb_array_length(opening_hours) <= 7),
        holidays jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(holidays) = 'array'),
        is_active boolean NOT NULL DEFAULT true,
        UNIQUE(tenant_id,id)
      );
      CREATE INDEX branch_list ON branch(tenant_id,created_at,id);

      CREATE TABLE service_category (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1 CHECK(version > 0),
        tenant_id uuid NOT NULL,
        name varchar(120) NOT NULL CHECK(length(btrim(name)) > 0),
        is_active boolean NOT NULL DEFAULT true,
        UNIQUE(tenant_id,id)
      );
      CREATE UNIQUE INDEX service_category_name ON service_category(tenant_id,lower(name));
      CREATE INDEX service_category_list ON service_category(tenant_id,created_at,id);

      CREATE TABLE service (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1 CHECK(version > 0),
        tenant_id uuid NOT NULL, category_id uuid,
        name varchar(120) NOT NULL CHECK(length(btrim(name)) > 0),
        description varchar(2000), image_url varchar(255),
        duration_minutes integer NOT NULL CHECK(duration_minutes BETWEEN 1 AND 600),
        commission_rate numeric(5,4) CHECK(commission_rate BETWEEN 0 AND 1),
        is_active boolean NOT NULL DEFAULT true,
        UNIQUE(tenant_id,id),
        FOREIGN KEY(tenant_id,category_id) REFERENCES service_category(tenant_id,id)
      );
      CREATE INDEX service_list ON service(tenant_id,created_at,id);
      CREATE INDEX service_category_ref ON service(tenant_id,category_id);

      CREATE TABLE service_price (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        tenant_id uuid NOT NULL, service_id uuid NOT NULL,
        amount numeric(12,2) NOT NULL CHECK(amount BETWEEN 0 AND 999999999 AND amount = trunc(amount)),
        effective_from timestamptz NOT NULL, effective_to timestamptz, changed_by uuid NOT NULL,
        CHECK(effective_to IS NULL OR effective_to > effective_from),
        FOREIGN KEY(tenant_id,service_id) REFERENCES service(tenant_id,id),
        CONSTRAINT service_price_no_overlap EXCLUDE USING gist (
          tenant_id WITH =, service_id WITH =, tstzrange(effective_from,effective_to,'[)') WITH &&
        )
      );

      CREATE TABLE resource_type (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1 CHECK(version > 0),
        tenant_id uuid NOT NULL,
        name varchar(120) NOT NULL CHECK(length(btrim(name)) > 0),
        is_active boolean NOT NULL DEFAULT true,
        UNIQUE(tenant_id,id)
      );
      CREATE UNIQUE INDEX resource_type_name ON resource_type(tenant_id,lower(name));
      CREATE INDEX resource_type_list ON resource_type(tenant_id,created_at,id);

      CREATE TABLE resource (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1 CHECK(version > 0),
        tenant_id uuid NOT NULL, branch_id uuid NOT NULL, type_id uuid NOT NULL,
        name varchar(120) NOT NULL CHECK(length(btrim(name)) > 0),
        status varchar(16) NOT NULL DEFAULT 'AVAILABLE' CHECK(status IN ('AVAILABLE','MAINTENANCE')),
        is_active boolean NOT NULL DEFAULT true,
        UNIQUE(tenant_id,id),
        FOREIGN KEY(tenant_id,branch_id) REFERENCES branch(tenant_id,id),
        FOREIGN KEY(tenant_id,type_id) REFERENCES resource_type(tenant_id,id)
      );
      CREATE INDEX resource_list ON resource(tenant_id,branch_id,created_at,id);
      CREATE INDEX resource_type_ref ON resource(tenant_id,type_id);

      CREATE TABLE service_resource_requirement (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1 CHECK(version > 0),
        tenant_id uuid NOT NULL, service_id uuid NOT NULL, resource_type_id uuid NOT NULL,
        quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 20),
        UNIQUE(tenant_id,service_id,resource_type_id),
        FOREIGN KEY(tenant_id,service_id) REFERENCES service(tenant_id,id),
        FOREIGN KEY(tenant_id,resource_type_id) REFERENCES resource_type(tenant_id,id)
      );
      CREATE INDEX requirement_type_ref ON service_resource_requirement(tenant_id,resource_type_id);

      CREATE TABLE catalog_planning_day (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        tenant_id uuid NOT NULL, branch_id uuid NOT NULL, local_date date NOT NULL,
        revision integer NOT NULL DEFAULT 1 CHECK(revision > 0),
        snapshot jsonb NOT NULL CHECK(
          jsonb_typeof(snapshot) = 'object'
          AND snapshot->>'tenantId' = tenant_id::text
          AND snapshot->>'branchId' = branch_id::text
          AND snapshot->>'date' = to_char(local_date,'YYYY-MM-DD')
          AND snapshot->'revision' = to_jsonb(revision)
        ),
        published_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(tenant_id,branch_id,local_date),
        FOREIGN KEY(tenant_id,branch_id) REFERENCES branch(tenant_id,id)
      );

      CREATE TABLE idempotency_record (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        actor_id uuid NOT NULL, operation varchar(160) NOT NULL, key varchar(128) NOT NULL CHECK(length(key) >= 8),
        request_hash char(64) NOT NULL, state varchar(16) NOT NULL CHECK(state IN ('PENDING','DONE')),
        response_status smallint, response_body jsonb, expires_at timestamptz NOT NULL,
        UNIQUE(actor_id,operation,key)
      );
      CREATE INDEX idempotency_expiry ON idempotency_record(expires_at);

      CREATE TABLE audit_log (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        tenant_id uuid, actor_id uuid NOT NULL, action varchar(80) NOT NULL,
        entity_type varchar(80) NOT NULL, entity_id uuid NOT NULL, before_data jsonb, after_data jsonb,
        reason text, request_id uuid NOT NULL
      );
      CREATE INDEX audit_entity ON audit_log(tenant_id,entity_id,created_at);
    `);
    for (const table of tenantTables) {
      await queryRunner.query(`
        ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
        ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
        CREATE POLICY tenant_isolation ON ${table}
          USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
      `);
    }
    await queryRunner.query(`
      ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
      ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
      -- tenant_id NULL = platform audit (docs/02-architecture.md): only visible/insertable
      -- when no tenant context is set; tenant rows stay isolated per tenant.
      CREATE POLICY audit_scope ON audit_log
        USING (tenant_id IS NOT DISTINCT FROM app_current_tenant()) WITH CHECK (
        tenant_id IS NOT DISTINCT FROM app_current_tenant()
        AND actor_id = nullif(current_setting('app.user_id', true), '')::uuid
      );
      REVOKE ALL ON ${allTables.join(',')} FROM PUBLIC, catalog_app;
      GRANT SELECT,INSERT,UPDATE ON branch,service_category,service,resource_type,resource TO catalog_app;
      -- DELETE: purge expired keys / release stuck PENDING rows (actor-scoped, no tenant data).
      GRANT SELECT,INSERT,UPDATE,DELETE ON idempotency_record TO catalog_app;
      GRANT SELECT,INSERT,UPDATE,DELETE ON service_resource_requirement TO catalog_app;
      GRANT SELECT,INSERT ON service_price,catalog_planning_day,audit_log TO catalog_app;
      GRANT UPDATE(effective_to) ON service_price TO catalog_app;
      REVOKE ALL ON FUNCTION app_current_tenant() FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION app_current_tenant() TO catalog_app;
      REVOKE ALL ON typeorm_migrations FROM PUBLIC, catalog_app;
      GRANT SELECT ON typeorm_migrations TO catalog_app;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Lossy schema rollback: only allowed while every catalog table is still empty.
    // FORCE RLS would hide every row from a non-superuser owner without tenant context, making
    // the emptiness check pass on populated tables. Inside this migration transaction the owner
    // drops FORCE (rolled back if we throw) so it sees all rows; row_security=off makes any
    // remaining policy raise an error instead of silently filtering (fail closed).
    for (const table of [...tenantTables, 'audit_log'])
      await queryRunner.query(`ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY`);
    await queryRunner.query('SET LOCAL row_security = off');
    for (const table of allTables) {
      const [row] = await queryRunner.query(`SELECT EXISTS(SELECT 1 FROM ${table}) AS populated`);
      if (row.populated)
        throw new Error(
          'Không thể down khi đã có dữ liệu; dùng forward-fix hoặc restore đã review',
        );
    }
    await queryRunner.query(`DROP TABLE ${[...allTables].reverse().join(',')}`);
    await queryRunner.query('DROP FUNCTION app_current_tenant()');
  }
}
