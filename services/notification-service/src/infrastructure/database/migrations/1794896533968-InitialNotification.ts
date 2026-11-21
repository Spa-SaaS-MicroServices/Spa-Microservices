import type { MigrationInterface, QueryRunner } from 'typeorm';

const BUSINESS_TABLES = [
  'notification_log',
  'email_request',
  'appointment_projection',
  'inbox_event',
  'dead_letter',
] as const;

/**
 * DB2: first notification schema (BR18, FR-NOTI-01/05, events.md §2). No API/event change.
 * No HTTP write endpoint exists in P0, so no idempotency_record/audit_log here.
 *
 * Session context (SET LOCAL per transaction, never on the pool):
 *   app.role      SUPER_ADMIN | TENANT_OWNER | BRANCH_MANAGER | EVENT_WORKER | EMAIL_DISPATCHER
 *   app.tenant_id tenant of the actor or of the verified event envelope / claimed row
 *   app.branch_id branch scope for BRANCH_MANAGER
 * EMAIL_DISPATCHER may only discover QUEUED/SENDING rows across tenants (due scan, lease
 * recovery); it then claims and sends each row in its own EVENT_WORKER transaction.
 * appointment_projection.schedule_version stores the highest applied aggregateVersion;
 * email_request.schedule_version is the aggregateVersion the request was planned for.
 */
export class InitialNotification1794896533968 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`SET LOCAL statement_timeout = '60s'`);
    await queryRunner.query(`
      CREATE FUNCTION app_ctx_role() RETURNS text LANGUAGE sql STABLE
        AS $$ SELECT nullif(current_setting('app.role', true), '') $$;
      CREATE FUNCTION app_ctx_uuid(setting_name text) RETURNS uuid LANGUAGE sql STABLE
        AS $$ SELECT nullif(current_setting(setting_name, true), '')::uuid $$;

      CREATE TABLE appointment_projection (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1 CHECK(version > 0),
        tenant_id uuid NOT NULL, appointment_id uuid NOT NULL, branch_id uuid NOT NULL, customer_id uuid NOT NULL,
        schedule_version integer NOT NULL CHECK(schedule_version > 0),
        status varchar(20) NOT NULL
          CHECK(status IN ('CONFIRMED','IN_PROGRESS','COMPLETED','CANCELLED','NO_SHOW')),
        start_at timestamptz NOT NULL, recipient varchar(254),
        customer_name varchar(120) NOT NULL, code varchar(40) NOT NULL,
        UNIQUE(tenant_id,appointment_id)
      );

      CREATE TABLE email_request (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1 CHECK(version > 0),
        tenant_id uuid NOT NULL, appointment_id uuid NOT NULL, branch_id uuid NOT NULL,
        schedule_version integer NOT NULL CHECK(schedule_version > 0),
        recipient varchar(254),
        template varchar(48) NOT NULL CHECK(template IN ('appointment-confirmation','appointment-cancelled',
          'appointment-reminder-24h','appointment-reminder-1h')),
        due_at timestamptz NOT NULL,
        state varchar(16) NOT NULL CHECK(state IN ('QUEUED','SENDING','SENT','FAILED','SKIPPED')),
        attempts integer NOT NULL DEFAULT 0 CHECK(attempts >= 0),
        last_error text, lease_until timestamptz,
        CHECK(recipient IS NOT NULL OR state = 'SKIPPED'),
        CHECK(state <> 'SENDING' OR lease_until IS NOT NULL),
        UNIQUE(tenant_id,id), UNIQUE(tenant_id,appointment_id,schedule_version,template)
      );
      CREATE INDEX email_request_due ON email_request(state,due_at);
      CREATE INDEX email_request_scope ON email_request(tenant_id,branch_id,created_at,id);

      CREATE TABLE notification_log (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        tenant_id uuid NOT NULL, email_request_id uuid NOT NULL, branch_id uuid NOT NULL,
        status varchar(16) NOT NULL CHECK(status IN ('SENT','FAILED','SKIPPED','UNKNOWN')),
        attempt_no integer NOT NULL CHECK(attempt_no >= 0), error_code varchar(80), sent_at timestamptz,
        CHECK(status <> 'SENT' OR sent_at IS NOT NULL),
        FOREIGN KEY(tenant_id,email_request_id) REFERENCES email_request(tenant_id,id),
        UNIQUE(tenant_id,email_request_id,attempt_no)
      );
      CREATE INDEX notification_log_scope ON notification_log(tenant_id,branch_id,created_at);

      -- SENT and SKIPPED are terminal: a stale worker or replay must never re-queue a delivered email.
      CREATE FUNCTION email_request_terminal_state() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.state IN ('SENT','SKIPPED') AND NEW.state IS DISTINCT FROM OLD.state THEN
          RAISE EXCEPTION 'Email đã ở trạng thái cuối %', OLD.state USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER email_request_terminal_state BEFORE UPDATE OF state ON email_request
        FOR EACH ROW EXECUTE FUNCTION email_request_terminal_state();

      CREATE TABLE inbox_event (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        tenant_id uuid NOT NULL, event_id uuid NOT NULL, consumer varchar(80) NOT NULL,
        handled_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(consumer,event_id)
      );

      CREATE TABLE dead_letter (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        tenant_id uuid, consumer varchar(80) NOT NULL, event_id uuid NOT NULL, type varchar(100) NOT NULL,
        payload jsonb NOT NULL, error_code varchar(80) NOT NULL,
        failed_at timestamptz NOT NULL DEFAULT now(), attempts integer NOT NULL CHECK(attempts >= 1),
        UNIQUE(consumer,event_id)
      );
    `);
    await queryRunner.query(`
      ALTER TABLE appointment_projection ENABLE ROW LEVEL SECURITY;
      ALTER TABLE appointment_projection FORCE ROW LEVEL SECURITY;
      CREATE POLICY appointment_projection_worker ON appointment_projection
        USING (app_ctx_role() = 'EVENT_WORKER' AND tenant_id = app_ctx_uuid('app.tenant_id'))
        WITH CHECK (app_ctx_role() = 'EVENT_WORKER' AND tenant_id = app_ctx_uuid('app.tenant_id'));

      ALTER TABLE email_request ENABLE ROW LEVEL SECURITY;
      ALTER TABLE email_request FORCE ROW LEVEL SECURITY;
      CREATE POLICY email_request_read ON email_request FOR SELECT USING (
        app_ctx_role() = 'SUPER_ADMIN'
        OR (app_ctx_role() IN ('TENANT_OWNER','EVENT_WORKER') AND tenant_id = app_ctx_uuid('app.tenant_id'))
        OR (app_ctx_role() = 'BRANCH_MANAGER' AND tenant_id = app_ctx_uuid('app.tenant_id')
          AND branch_id = app_ctx_uuid('app.branch_id'))
      );
      CREATE POLICY email_request_dispatch ON email_request FOR SELECT USING (
        app_ctx_role() = 'EMAIL_DISPATCHER' AND state IN ('QUEUED','SENDING')
      );
      CREATE POLICY email_request_create ON email_request FOR INSERT WITH CHECK (
        app_ctx_role() = 'EVENT_WORKER' AND tenant_id = app_ctx_uuid('app.tenant_id')
      );
      CREATE POLICY email_request_progress ON email_request FOR UPDATE
        USING (app_ctx_role() = 'EVENT_WORKER' AND tenant_id = app_ctx_uuid('app.tenant_id'))
        WITH CHECK (app_ctx_role() = 'EVENT_WORKER' AND tenant_id = app_ctx_uuid('app.tenant_id'));

      ALTER TABLE notification_log ENABLE ROW LEVEL SECURITY;
      ALTER TABLE notification_log FORCE ROW LEVEL SECURITY;
      CREATE POLICY notification_log_read ON notification_log FOR SELECT USING (
        app_ctx_role() = 'SUPER_ADMIN'
        OR (app_ctx_role() IN ('TENANT_OWNER','EVENT_WORKER') AND tenant_id = app_ctx_uuid('app.tenant_id'))
        OR (app_ctx_role() = 'BRANCH_MANAGER' AND tenant_id = app_ctx_uuid('app.tenant_id')
          AND branch_id = app_ctx_uuid('app.branch_id'))
      );
      CREATE POLICY notification_log_create ON notification_log FOR INSERT WITH CHECK (
        app_ctx_role() = 'EVENT_WORKER' AND tenant_id = app_ctx_uuid('app.tenant_id')
      );

      ALTER TABLE inbox_event ENABLE ROW LEVEL SECURITY;
      ALTER TABLE inbox_event FORCE ROW LEVEL SECURITY;
      CREATE POLICY inbox_event_worker ON inbox_event
        USING (app_ctx_role() = 'EVENT_WORKER' AND tenant_id = app_ctx_uuid('app.tenant_id'))
        WITH CHECK (app_ctx_role() = 'EVENT_WORKER' AND tenant_id = app_ctx_uuid('app.tenant_id'));

      ALTER TABLE dead_letter ENABLE ROW LEVEL SECURITY;
      ALTER TABLE dead_letter FORCE ROW LEVEL SECURITY;
      CREATE POLICY dead_letter_worker ON dead_letter
        USING (app_ctx_role() = 'EVENT_WORKER' AND tenant_id IS NOT DISTINCT FROM app_ctx_uuid('app.tenant_id'))
        WITH CHECK (app_ctx_role() = 'EVENT_WORKER' AND tenant_id IS NOT DISTINCT FROM app_ctx_uuid('app.tenant_id'));
    `);
    await queryRunner.query(`
      REVOKE ALL ON appointment_projection,email_request,notification_log,inbox_event,dead_letter
        FROM PUBLIC, notification_app;
      GRANT SELECT,INSERT,UPDATE ON appointment_projection TO notification_app;
      GRANT SELECT,INSERT ON email_request TO notification_app;
      GRANT UPDATE(state,attempts,last_error,lease_until,updated_at,version) ON email_request TO notification_app;
      GRANT SELECT,INSERT ON notification_log,inbox_event,dead_letter TO notification_app;
      REVOKE ALL ON FUNCTION app_ctx_role(), app_ctx_uuid(text), email_request_terminal_state() FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION app_ctx_role(), app_ctx_uuid(text) TO notification_app;
      REVOKE ALL ON typeorm_migrations FROM notification_app;
      GRANT SELECT ON typeorm_migrations TO notification_app;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Only safe before any business writes; schema rollback cannot restore send history.
    // row_security=off makes the emptiness check fail closed for a non-BYPASSRLS migration role.
    await queryRunner.query('SET LOCAL row_security = off');
    for (const table of BUSINESS_TABLES) {
      const [row] = await queryRunner.query(`SELECT EXISTS(SELECT 1 FROM ${table}) AS populated`);
      if (row.populated)
        throw new Error(
          'Không thể down khi đã có dữ liệu; dùng forward-fix hoặc restore đã review',
        );
    }
    await queryRunner.query(`DROP TABLE ${BUSINESS_TABLES.join(',')}`);
    await queryRunner.query(
      'DROP FUNCTION app_ctx_role(), app_ctx_uuid(text), email_request_terminal_state()',
    );
  }
}
