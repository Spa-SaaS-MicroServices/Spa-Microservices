import type { MigrationInterface, QueryRunner } from 'typeorm';

/** DB2: first identity schema; no API/event changes. Review SQL before applying. */
export class InitialIdentity1794787200000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`SET LOCAL statement_timeout = '60s'`);
    await queryRunner.query(`
      CREATE TABLE tenant (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1 CHECK(version > 0),
        name varchar(120) NOT NULL, subdomain varchar(63) NOT NULL UNIQUE,
        status varchar(20) NOT NULL CHECK(status IN ('PENDING','REJECTED','TRIAL','ACTIVE','PAST_DUE','SUSPENDED')),
        tax_rate numeric(5,4) NOT NULL DEFAULT .08 CHECK(tax_rate BETWEEN 0 AND 1),
        cancel_window_hours integer NOT NULL DEFAULT 2 CHECK(cancel_window_hours >= 0)
      );
      CREATE TABLE users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1 CHECK(version > 0),
        email varchar(254) NOT NULL, password_hash text NOT NULL,
        role varchar(24) NOT NULL CHECK(role IN ('SUPER_ADMIN','TENANT_OWNER','BRANCH_MANAGER','RECEPTIONIST','STAFF','CUSTOMER')),
        tenant_id uuid REFERENCES tenant(id), branch_id uuid,
        is_active boolean NOT NULL DEFAULT true, token_version integer NOT NULL DEFAULT 1 CHECK(token_version > 0),
        CHECK ((role IN ('SUPER_ADMIN','CUSTOMER') AND tenant_id IS NULL AND branch_id IS NULL)
          OR (role = 'TENANT_OWNER' AND tenant_id IS NOT NULL AND branch_id IS NULL)
          OR (role IN ('BRANCH_MANAGER','RECEPTIONIST','STAFF') AND tenant_id IS NOT NULL AND branch_id IS NOT NULL))
      );
      CREATE UNIQUE INDEX users_email_unique ON users(lower(email));
      CREATE TABLE customer_profile (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1 CHECK(version > 0),
        user_id uuid UNIQUE REFERENCES users(id), full_name varchar(120) NOT NULL CHECK(length(trim(full_name)) > 0),
        phone varchar(11) NOT NULL CHECK(phone ~ '^0[0-9]{9,10}$'), health_notes text CHECK(length(health_notes) <= 2000)
      );
      CREATE INDEX customer_profile_phone ON customer_profile(phone,created_at,id);
      CREATE TABLE refresh_token (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        user_id uuid NOT NULL REFERENCES users(id), token_hash char(64) NOT NULL UNIQUE,
        family_id uuid NOT NULL, expires_at timestamptz NOT NULL, revoked_at timestamptz
      );
      CREATE INDEX refresh_family ON refresh_token(user_id,family_id);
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
        tenant_id uuid REFERENCES tenant(id), actor_id uuid NOT NULL, action varchar(80) NOT NULL,
        entity_type varchar(80) NOT NULL, entity_id uuid NOT NULL, before_data jsonb, after_data jsonb,
        reason text, request_id uuid NOT NULL
      );
      CREATE INDEX audit_entity ON audit_log(tenant_id,entity_id,created_at);
      ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
      ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
      CREATE POLICY audit_scope ON audit_log USING (
        current_setting('app.role', true) = 'SUPER_ADMIN'
        OR (tenant_id IS NOT NULL AND tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
        OR (tenant_id IS NULL AND actor_id = nullif(current_setting('app.user_id', true), '')::uuid)
      ) WITH CHECK (
        actor_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND tenant_id IS NOT DISTINCT FROM nullif(current_setting('app.tenant_id', true), '')::uuid
      );
      REVOKE ALL ON tenant,users,customer_profile,refresh_token,idempotency_record,audit_log FROM PUBLIC;
      GRANT SELECT,INSERT,UPDATE ON tenant,users,customer_profile,refresh_token,idempotency_record TO identity_app;
      REVOKE DELETE ON tenant,users,customer_profile,refresh_token,idempotency_record FROM identity_app;
      REVOKE ALL ON audit_log FROM identity_app;
      GRANT SELECT,INSERT ON audit_log TO identity_app;
      REVOKE ALL ON typeorm_migrations FROM identity_app;
      GRANT SELECT ON typeorm_migrations TO identity_app;
    `);
  }
  async down(queryRunner: QueryRunner): Promise<void> {
    // Only safe before any business writes; schema rollback cannot restore history.
    for (const table of [
      'tenant',
      'users',
      'customer_profile',
      'refresh_token',
      'idempotency_record',
      'audit_log',
    ]) {
      const [row] = await queryRunner.query(`SELECT EXISTS(SELECT 1 FROM ${table}) AS populated`);
      if (row.populated)
        throw new Error(
          'Không thể down khi đã có dữ liệu; dùng forward-fix hoặc restore đã review',
        );
    }
    await queryRunner.query(
      'DROP TABLE audit_log,idempotency_record,refresh_token,customer_profile,users,tenant',
    );
  }
}
