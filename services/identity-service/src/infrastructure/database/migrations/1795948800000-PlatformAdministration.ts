import type { MigrationInterface, QueryRunner } from 'typeorm';
/** DB2, additive CR-001. No historical subscription/price backfill. */
export class PlatformAdministration1795948800000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`SET LOCAL lock_timeout='5s'`);
    await q.query(`SET LOCAL statement_timeout='60s'`);
    await q.query(
      `ALTER TABLE tenant ADD COLUMN suspension_reason varchar(10) CHECK(suspension_reason IN ('ADMIN','EXPIRED'))`,
    );
    await q.query(`CREATE TABLE platform_plan (
   id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
   name varchar(120) NOT NULL CHECK(length(btrim(name))>0), description text NOT NULL,
   price numeric(12,0) NOT NULL CHECK(price BETWEEN 0 AND 999999999), period_days integer NOT NULL CHECK(period_days BETWEEN 1 AND 366),
   max_branches integer NOT NULL CHECK(max_branches BETWEEN 1 AND 10000), max_staff integer NOT NULL CHECK(max_staff BETWEEN 1 AND 100000), is_active boolean NOT NULL DEFAULT true
  ); CREATE UNIQUE INDEX platform_plan_name ON platform_plan(lower(name));
  CREATE TABLE tenant_legal_profile (
   tenant_id uuid PRIMARY KEY REFERENCES tenant(id), legal_name varchar(200) NOT NULL, tax_code varchar(13) NOT NULL UNIQUE CHECK(tax_code ~ '^([0-9]{10}|[0-9]{13})$'),
   address varchar(500) NOT NULL, representative_name varchar(120) NOT NULL, representative_title varchar(120) NOT NULL, representative_phone varchar(11) NOT NULL CHECK(representative_phone ~ '^0[0-9]{9,10}$'),
   requested_plan_id uuid NOT NULL REFERENCES platform_plan(id), document_key varchar(80) NOT NULL, document_type varchar(30) NOT NULL CHECK(document_type IN ('image/jpeg','image/png','application/pdf')),
   document_size integer NOT NULL CHECK(document_size BETWEEN 1 AND 10485760), document_sha256 char(64) NOT NULL,
   verified_at timestamptz, verified_by uuid REFERENCES users(id), review_pending boolean NOT NULL DEFAULT true,
   updated_at timestamptz NOT NULL DEFAULT now(), CHECK((verified_at IS NULL)=(verified_by IS NULL))
  );
  CREATE TABLE tenant_subscription (
   id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenant(id), plan_id uuid NOT NULL REFERENCES platform_plan(id),
   plan_name varchar(120) NOT NULL, price numeric(12,0) NOT NULL CHECK(price BETWEEN 0 AND 999999999), period_days integer NOT NULL CHECK(period_days BETWEEN 1 AND 366),
   max_branches integer NOT NULL CHECK(max_branches>0), max_staff integer NOT NULL CHECK(max_staff>0),
   start_at timestamptz NOT NULL, end_at timestamptz NOT NULL CHECK(end_at>start_at), activated_at timestamptz NOT NULL DEFAULT now(), activated_by uuid NOT NULL REFERENCES users(id)
  ); CREATE INDEX tenant_subscription_latest ON tenant_subscription(tenant_id,end_at DESC);
  CREATE TABLE identity_outbox (
   id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenant(id), kind varchar(40) NOT NULL,
   recipient varchar(254) NOT NULL, subject varchar(200) NOT NULL, message text NOT NULL,
   created_at timestamptz NOT NULL DEFAULT now(), delivered_at timestamptz, attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0), next_attempt_at timestamptz NOT NULL DEFAULT now()
  );`);
    for (const table of ['tenant_legal_profile', 'tenant_subscription', 'identity_outbox']) {
      await q.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY; ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
   CREATE POLICY scoped ON ${table} USING (current_setting('app.role',true)='SUPER_ADMIN' OR tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(current_setting('app.role',true)='SUPER_ADMIN' OR tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
   REVOKE ALL ON ${table} FROM PUBLIC,identity_app; GRANT SELECT,INSERT ON ${table} TO identity_app;`);
    }
    await q.query(`GRANT UPDATE ON tenant_legal_profile TO identity_app; GRANT UPDATE(delivered_at,attempts,next_attempt_at) ON identity_outbox TO identity_app;
  REVOKE ALL ON platform_plan FROM PUBLIC,identity_app; GRANT SELECT,INSERT,UPDATE ON platform_plan TO identity_app;
  REVOKE DELETE ON platform_plan,tenant_legal_profile,tenant_subscription,identity_outbox FROM identity_app;`);
  }
  async down(q: QueryRunner) {
    for (const table of [
      'platform_plan',
      'tenant_legal_profile',
      'tenant_subscription',
      'identity_outbox',
    ]) {
      const [r] = await q.query(`SELECT EXISTS(SELECT 1 FROM ${table}) AS populated`);
      if (r.populated)
        throw new Error(
          'Không thể down khi đã có dữ liệu quản trị; dùng forward-fix hoặc restore đã review',
        );
    }
    await q.query(
      `DROP TABLE identity_outbox,tenant_subscription,tenant_legal_profile,platform_plan; ALTER TABLE tenant DROP COLUMN suspension_reason`,
    );
  }
}
