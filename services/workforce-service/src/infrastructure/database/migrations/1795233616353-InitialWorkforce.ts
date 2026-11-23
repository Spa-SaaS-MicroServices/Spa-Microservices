import type { MigrationInterface, QueryRunner } from 'typeorm';

const tables = [
  'commission_record',
  'workforce_planning_day',
  'work_shift',
  'staff_profile',
  'inbox_event',
  'dead_letter',
  'idempotency_record',
  'audit_log',
];

const timeouts = `
  SET LOCAL lock_timeout = '5s';
  SET LOCAL statement_timeout = '60s';
`;

const schema = `
  CREATE TABLE staff_profile (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    user_id uuid NOT NULL CHECK (user_id <> id),
    branch_id uuid NOT NULL,
    full_name varchar(120) NOT NULL CHECK (char_length(btrim(full_name)) > 0),
    phone varchar(11) NOT NULL CHECK (phone ~ '^0[0-9]{9,10}$'),
    service_ids uuid[] NOT NULL DEFAULT '{}',
    commission_rate numeric(5,4) CHECK (commission_rate BETWEEN 0 AND 1),
    is_active boolean NOT NULL DEFAULT true,
    UNIQUE (tenant_id, id),
    UNIQUE (tenant_id, user_id)
  );
  CREATE INDEX staff_profile_branch ON staff_profile (tenant_id, branch_id, id);

  -- btree_gist comes from the DB bootstrap. The range is half-open so adjacent shifts can touch.
  CREATE TABLE work_shift (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    staff_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    local_date date NOT NULL CHECK (isfinite(local_date)),
    start_at timestamptz NOT NULL,
    end_at timestamptz NOT NULL,
    created_by uuid NOT NULL,
    FOREIGN KEY (tenant_id, staff_id) REFERENCES staff_profile (tenant_id, id),
    CONSTRAINT work_shift_local_day CHECK (
      start_at < end_at
      AND (start_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = local_date
      AND (end_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = local_date
    ),
    CONSTRAINT work_shift_no_overlap EXCLUDE USING gist (
      tenant_id WITH =, staff_id WITH =, tstzrange(start_at, end_at, '[)') WITH &&
    )
  );
  CREATE INDEX work_shift_branch_day ON work_shift (tenant_id, branch_id, local_date, start_at, id);
  CREATE INDEX work_shift_staff_day ON work_shift (tenant_id, staff_id, local_date, start_at, id);

  CREATE TABLE workforce_planning_day (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    branch_id uuid NOT NULL,
    local_date date NOT NULL CHECK (isfinite(local_date)),
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    snapshot jsonb NOT NULL,
    published_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, branch_id, local_date),
    CONSTRAINT workforce_planning_snapshot_key CHECK ((
      jsonb_typeof(snapshot) = 'object'
      AND snapshot->'tenantId' = to_jsonb(tenant_id)
      AND snapshot->'branchId' = to_jsonb(branch_id)
      AND snapshot->'date' = to_jsonb(local_date)
      AND snapshot->'revision' = to_jsonb(revision)
      AND jsonb_typeof(snapshot->'staff') = 'array'
    ) IS TRUE)
  );

  CREATE TABLE commission_record (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    appointment_item_id uuid NOT NULL,
    staff_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    base_amount numeric(12,2) NOT NULL CHECK (
      base_amount BETWEEN 0 AND 999999999 AND base_amount = trunc(base_amount)
    ),
    applied_rate numeric(5,4) NOT NULL CHECK (applied_rate > 0 AND applied_rate <= 1),
    rate_source varchar(8) NOT NULL CHECK (rate_source IN ('STAFF', 'SERVICE')),
    amount numeric(12,2) NOT NULL CHECK (amount = trunc(amount)),
    pay_period char(7) NOT NULL CHECK (pay_period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    original_id uuid CHECK (original_id <> id),
    reverses_record_id uuid CHECK (reverses_record_id <> id AND reverses_record_id <> original_id),
    note text,
    actor_id uuid NOT NULL,
    event_id uuid,
    FOREIGN KEY (tenant_id, staff_id) REFERENCES staff_profile (tenant_id, id),
    UNIQUE (tenant_id, id),
    FOREIGN KEY (tenant_id, original_id) REFERENCES commission_record (tenant_id, id),
    FOREIGN KEY (tenant_id, reverses_record_id) REFERENCES commission_record (tenant_id, id),
    CONSTRAINT commission_record_kind CHECK (
      (original_id IS NULL AND reverses_record_id IS NULL AND event_id IS NOT NULL
        AND amount = round(base_amount * applied_rate))
      OR (original_id IS NOT NULL AND event_id IS NULL
        AND note IS NOT NULL AND char_length(btrim(note)) BETWEEN 1 AND 500
        AND ((reverses_record_id IS NULL AND amount < 0)
          OR (reverses_record_id IS NOT NULL AND amount > 0)))
    )
  );
  CREATE UNIQUE INDEX commission_original_item ON commission_record (tenant_id, appointment_item_id)
    WHERE original_id IS NULL AND reverses_record_id IS NULL;
  CREATE UNIQUE INDEX commission_single_reversal ON commission_record (reverses_record_id)
    WHERE reverses_record_id IS NOT NULL;
  CREATE INDEX commission_branch_period ON commission_record (tenant_id, branch_id, pay_period, id);
  CREATE INDEX commission_staff_period ON commission_record (tenant_id, staff_id, pay_period, id);
  CREATE INDEX commission_adjustments ON commission_record (tenant_id, original_id)
    WHERE original_id IS NOT NULL;

  CREATE TABLE inbox_event (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamptz NOT NULL DEFAULT now(),
    tenant_id uuid NOT NULL,
    event_id uuid NOT NULL,
    consumer varchar(80) NOT NULL,
    handled_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (consumer, event_id)
  );

  CREATE TABLE dead_letter (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamptz NOT NULL DEFAULT now(),
    tenant_id uuid,
    event_id uuid NOT NULL,
    consumer varchar(80) NOT NULL,
    type varchar(100) NOT NULL,
    payload jsonb NOT NULL,
    error_code varchar(80) NOT NULL,
    failed_at timestamptz NOT NULL DEFAULT now(),
    attempts integer NOT NULL CHECK (attempts > 0),
    UNIQUE (consumer, event_id)
  );

  CREATE TABLE audit_log (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamptz NOT NULL DEFAULT now(),
    tenant_id uuid,
    actor_id uuid NOT NULL,
    action varchar(80) NOT NULL,
    entity_type varchar(80) NOT NULL,
    entity_id uuid NOT NULL,
    before_data jsonb,
    after_data jsonb,
    reason text,
    request_id uuid NOT NULL
  );
  CREATE INDEX audit_entity ON audit_log (tenant_id, entity_id, created_at);

  CREATE TABLE idempotency_record (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamptz NOT NULL DEFAULT now(),
    actor_id uuid NOT NULL,
    operation varchar(160) NOT NULL,
    key varchar(128) NOT NULL CHECK (char_length(key) >= 8),
    request_hash char(64) NOT NULL,
    state varchar(16) NOT NULL CHECK (state IN ('PENDING', 'DONE')),
    response_status smallint,
    response_body jsonb,
    expires_at timestamptz NOT NULL,
    UNIQUE (actor_id, operation, key)
  );
  CREATE INDEX idempotency_expiry ON idempotency_record (expires_at);
`;

const role = "current_setting('app.role', true)";
const tenant = "nullif(current_setting('app.tenant_id', true), '')::uuid";
const actor = "nullif(current_setting('app.user_id', true), '')::uuid";
const sameTenant = `tenant_id = ${tenant}`;
const sameActor = `actor_id = ${actor}`;
const managers = `${role} IN ('TENANT_OWNER', 'BRANCH_MANAGER')`;
const worker = `${role} = 'EVENT_WORKER'`;

// Tenant RLS is a second layer. Workforce use cases must enforce branch and ownership scope.
const policies = `
  ${tables
    .map(
      (table) => `
    ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
    ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
  `,
    )
    .join('')}
  CREATE POLICY staff_profile_read ON staff_profile FOR SELECT USING (
    ${sameTenant} AND (${managers} OR ${role} = 'RECEPTIONIST'
      OR (${role} = 'STAFF' AND user_id = ${actor}))
  );
  CREATE POLICY staff_profile_manage ON staff_profile USING (${sameTenant} AND ${managers});
  CREATE POLICY work_shift_read ON work_shift FOR SELECT USING (
    ${sameTenant} AND (${managers} OR (${role} = 'STAFF' AND EXISTS (
      SELECT 1 FROM staff_profile p WHERE p.tenant_id = work_shift.tenant_id AND p.id = work_shift.staff_id
        AND p.user_id = ${actor}
    )))
  );
  CREATE POLICY work_shift_manage ON work_shift USING (${sameTenant} AND ${managers});
  CREATE POLICY workforce_planning_read ON workforce_planning_day FOR SELECT USING (
    ${sameTenant} AND (${managers} OR ${role} = 'PLANNING_READER')
  );
  CREATE POLICY workforce_planning_insert ON workforce_planning_day FOR INSERT WITH CHECK (
    ${sameTenant} AND ${managers}
  );
  CREATE POLICY commission_read ON commission_record FOR SELECT USING (
    ${sameTenant} AND (${managers} OR ${worker} OR (${role} = 'STAFF' AND EXISTS (
      SELECT 1 FROM staff_profile p WHERE p.tenant_id = commission_record.tenant_id
        AND p.id = commission_record.staff_id AND p.user_id = ${actor}
    )))
  );
  CREATE POLICY commission_insert ON commission_record FOR INSERT WITH CHECK (
    ${sameTenant} AND ((${worker} AND original_id IS NULL)
      OR (${managers} AND original_id IS NOT NULL AND ${sameActor}))
  );
  CREATE POLICY inbox_worker ON inbox_event USING (${sameTenant} AND ${worker});
  CREATE POLICY dead_letter_worker ON dead_letter USING (${worker} AND tenant_id IS NOT DISTINCT FROM ${tenant});
  CREATE POLICY audit_read ON audit_log FOR SELECT USING (${sameTenant} AND ${managers});
  CREATE POLICY audit_insert ON audit_log FOR INSERT WITH CHECK (
    ${sameTenant} AND (${managers} OR ${worker}) AND ${sameActor}
  );
  CREATE POLICY idempotency_actor ON idempotency_record USING (${managers} AND ${sameActor});

  REVOKE ALL ON ${tables.join(', ')}, typeorm_migrations FROM PUBLIC, workforce_app;
  GRANT SELECT, INSERT ON ${tables.join(', ')} TO workforce_app;
  GRANT UPDATE (full_name, phone, service_ids, commission_rate, is_active, updated_at, version)
    ON staff_profile TO workforce_app;
  GRANT UPDATE (staff_id, branch_id, local_date, start_at, end_at, updated_at, version)
    ON work_shift TO workforce_app;
  GRANT UPDATE (state, response_status, response_body) ON idempotency_record TO workforce_app;
  GRANT SELECT ON typeorm_migrations TO workforce_app;
`;

export const initialWorkforceSql = [timeouts, schema, policies];

// DB2, initial schema. The runtime role cannot rewrite planning or ledger history.
export class InitialWorkforce1795233616353 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    for (const sql of initialWorkforceSql) await queryRunner.query(sql);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(timeouts);
    await queryRunner.query('SET LOCAL row_security = off');
    await queryRunner.query(`LOCK TABLE ${tables.join(', ')} IN ACCESS EXCLUSIVE MODE`);
    for (const table of tables) {
      const [row] = await queryRunner.query(`SELECT EXISTS (SELECT 1 FROM ${table}) AS populated`);
      if (row.populated) {
        throw new Error('Workforce đã có dữ liệu; dùng forward-fix hoặc restore đã review');
      }
    }
    await queryRunner.query(`DROP TABLE ${tables.join(', ')}`);
  }
}
