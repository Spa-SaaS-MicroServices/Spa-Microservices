import type { MigrationInterface, QueryRunner } from 'typeorm';

const BUSINESS_TABLES = [
  'payment_transaction',
  'invoice_item',
  'invoice',
  'inbox_event',
  'dead_letter',
  'idempotency_record',
  'audit_log',
] as const;

/**
 * DB2: first payment schema (BR16/BR17, F22, ADR05). No API/event change.
 * Money invariants live in CHECK/UNIQUE so a buggy caller cannot create a second
 * settlement or an amount the server did not compute. Review SQL before applying.
 *
 * Session context (SET LOCAL by the transaction owner, never on the pool):
 *   app.role        BRANCH_MANAGER | RECEPTIONIST | CUSTOMER | EVENT_WORKER
 *   app.tenant_id   tenant of the actor or of the verified event envelope
 *   app.branch_id   branch scope for BRANCH_MANAGER/RECEPTIONIST (from JWT/live context)
 *   app.customer_id customer scope for CUSTOMER
 *   app.user_id     actor id for audit/settlement
 * EVENT_WORKER is the internal context of the completed-event consumer only.
 */
export class InitialPayment1794896533968 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`SET LOCAL statement_timeout = '60s'`);
    await queryRunner.query(`
      CREATE FUNCTION app_ctx_role() RETURNS text LANGUAGE sql STABLE
        AS $$ SELECT nullif(current_setting('app.role', true), '') $$;
      CREATE FUNCTION app_ctx_uuid(setting_name text) RETURNS uuid LANGUAGE sql STABLE
        AS $$ SELECT nullif(current_setting(setting_name, true), '')::uuid $$;

      CREATE TABLE invoice (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1 CHECK(version > 0),
        tenant_id uuid NOT NULL, appointment_id uuid NOT NULL, branch_id uuid NOT NULL, customer_id uuid NOT NULL,
        status varchar(8) NOT NULL CHECK(status IN ('UNPAID','PAID')),
        subtotal numeric(12,2) NOT NULL CHECK(subtotal >= 0 AND subtotal = trunc(subtotal)),
        tax_rate numeric(5,4) NOT NULL CHECK(tax_rate BETWEEN 0 AND 1),
        tax_amount numeric(12,2) NOT NULL CHECK(tax_amount = round(subtotal * tax_rate)),
        total numeric(12,2) NOT NULL CHECK(total = subtotal + tax_amount AND total <= 999999999),
        deposit_applied numeric(12,2) NOT NULL DEFAULT 0 CHECK(deposit_applied = 0),
        amount_due numeric(12,2) NOT NULL CHECK(amount_due = total - deposit_applied),
        paid_at timestamptz, source_event_id uuid NOT NULL,
        CHECK((status = 'PAID') = (paid_at IS NOT NULL)),
        UNIQUE(tenant_id,id), UNIQUE(tenant_id,appointment_id),
        -- Target of the settlement FK: a transaction must match branch, customer and amount due.
        UNIQUE(tenant_id,id,branch_id,customer_id,amount_due)
      );
      CREATE INDEX invoice_branch_list ON invoice(tenant_id,branch_id,created_at,id);
      CREATE INDEX invoice_customer_list ON invoice(customer_id,created_at,id);

      CREATE TABLE invoice_item (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        tenant_id uuid NOT NULL, invoice_id uuid NOT NULL, appointment_item_id uuid NOT NULL,
        service_name varchar(120) NOT NULL CHECK(length(trim(service_name)) > 0),
        quantity integer NOT NULL DEFAULT 1 CHECK(quantity = 1),
        unit_price numeric(12,2) NOT NULL
          CHECK(unit_price BETWEEN 0 AND 999999999 AND unit_price = trunc(unit_price)),
        line_total numeric(12,2) NOT NULL CHECK(line_total = unit_price * quantity),
        FOREIGN KEY(tenant_id,invoice_id) REFERENCES invoice(tenant_id,id),
        UNIQUE(invoice_id,appointment_item_id)
      );

      CREATE TABLE payment_transaction (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        tenant_id uuid NOT NULL, invoice_id uuid NOT NULL, branch_id uuid NOT NULL, customer_id uuid NOT NULL,
        purpose varchar(24) NOT NULL DEFAULT 'INVOICE_SETTLEMENT' CHECK(purpose = 'INVOICE_SETTLEMENT'),
        method varchar(8) NOT NULL CHECK(method IN ('CASH','CARD')),
        amount numeric(12,2) NOT NULL CHECK(amount > 0 AND amount = trunc(amount)),
        status varchar(8) NOT NULL DEFAULT 'SUCCESS' CHECK(status = 'SUCCESS'),
        actor_id uuid NOT NULL, request_id uuid NOT NULL,
        FOREIGN KEY(tenant_id,invoice_id,branch_id,customer_id,amount)
          REFERENCES invoice(tenant_id,id,branch_id,customer_id,amount_due),
        UNIQUE(tenant_id,invoice_id,purpose)
      );
      CREATE INDEX payment_transaction_branch_list ON payment_transaction(tenant_id,branch_id,created_at,id);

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

      -- BR17: an invoice with money due becomes PAID only together with its settlement row.
      CREATE FUNCTION invoice_paid_requires_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.status = 'PAID' AND OLD.status = 'UNPAID' AND NEW.total > 0 AND NOT EXISTS (
          SELECT 1 FROM payment_transaction t
          WHERE t.tenant_id = NEW.tenant_id AND t.invoice_id = NEW.id AND t.purpose = 'INVOICE_SETTLEMENT'
        ) THEN
          RAISE EXCEPTION 'Hóa đơn chưa có giao dịch thu tiền' USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER invoice_paid_requires_settlement BEFORE UPDATE OF status ON invoice
        FOR EACH ROW EXECUTE FUNCTION invoice_paid_requires_settlement();
    `);
    await queryRunner.query(`
      ALTER TABLE invoice ENABLE ROW LEVEL SECURITY;
      ALTER TABLE invoice FORCE ROW LEVEL SECURITY;
      CREATE POLICY invoice_read ON invoice FOR SELECT USING (
        (app_ctx_role() = 'EVENT_WORKER' AND tenant_id = app_ctx_uuid('app.tenant_id'))
        OR (app_ctx_role() IN ('BRANCH_MANAGER','RECEPTIONIST') AND tenant_id = app_ctx_uuid('app.tenant_id')
          AND branch_id = app_ctx_uuid('app.branch_id'))
        OR (app_ctx_role() = 'CUSTOMER' AND customer_id = app_ctx_uuid('app.customer_id'))
      );
      CREATE POLICY invoice_create ON invoice FOR INSERT WITH CHECK (
        app_ctx_role() = 'EVENT_WORKER' AND tenant_id = app_ctx_uuid('app.tenant_id')
        AND (status = 'UNPAID' OR total = 0)
      );
      CREATE POLICY invoice_settle ON invoice FOR UPDATE
        USING (app_ctx_role() IN ('BRANCH_MANAGER','RECEPTIONIST') AND tenant_id = app_ctx_uuid('app.tenant_id')
          AND branch_id = app_ctx_uuid('app.branch_id') AND status = 'UNPAID')
        WITH CHECK (app_ctx_role() IN ('BRANCH_MANAGER','RECEPTIONIST') AND tenant_id = app_ctx_uuid('app.tenant_id')
          AND branch_id = app_ctx_uuid('app.branch_id') AND status = 'PAID');

      ALTER TABLE invoice_item ENABLE ROW LEVEL SECURITY;
      ALTER TABLE invoice_item FORCE ROW LEVEL SECURITY;
      -- Visibility follows the parent invoice policy (worker tenant, BM/RC branch, customer own).
      CREATE POLICY invoice_item_read ON invoice_item FOR SELECT USING (
        (app_ctx_role() = 'EVENT_WORKER' AND tenant_id = app_ctx_uuid('app.tenant_id'))
        OR EXISTS (SELECT 1 FROM invoice i WHERE i.tenant_id = invoice_item.tenant_id AND i.id = invoice_item.invoice_id)
      );
      CREATE POLICY invoice_item_create ON invoice_item FOR INSERT WITH CHECK (
        app_ctx_role() = 'EVENT_WORKER' AND tenant_id = app_ctx_uuid('app.tenant_id')
      );

      ALTER TABLE payment_transaction ENABLE ROW LEVEL SECURITY;
      ALTER TABLE payment_transaction FORCE ROW LEVEL SECURITY;
      CREATE POLICY payment_transaction_read ON payment_transaction FOR SELECT USING (
        app_ctx_role() IN ('BRANCH_MANAGER','RECEPTIONIST') AND tenant_id = app_ctx_uuid('app.tenant_id')
        AND branch_id = app_ctx_uuid('app.branch_id')
      );
      CREATE POLICY payment_transaction_create ON payment_transaction FOR INSERT WITH CHECK (
        app_ctx_role() IN ('BRANCH_MANAGER','RECEPTIONIST') AND tenant_id = app_ctx_uuid('app.tenant_id')
        AND branch_id = app_ctx_uuid('app.branch_id') AND actor_id = app_ctx_uuid('app.user_id')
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

      ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
      ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
      CREATE POLICY audit_scope ON audit_log USING (
        tenant_id IS NOT NULL AND tenant_id = app_ctx_uuid('app.tenant_id')
      ) WITH CHECK (
        actor_id = app_ctx_uuid('app.user_id') AND tenant_id = app_ctx_uuid('app.tenant_id')
      );
    `);
    await queryRunner.query(`
      REVOKE ALL ON invoice,invoice_item,payment_transaction,inbox_event,dead_letter,idempotency_record,audit_log
        FROM PUBLIC, payment_app;
      GRANT SELECT,INSERT ON invoice TO payment_app;
      GRANT UPDATE(status,paid_at,updated_at,version) ON invoice TO payment_app;
      GRANT SELECT,INSERT ON invoice_item,payment_transaction,inbox_event,dead_letter,audit_log TO payment_app;
      GRANT SELECT,INSERT,UPDATE ON idempotency_record TO payment_app;
      REVOKE ALL ON FUNCTION app_ctx_role(), app_ctx_uuid(text), invoice_paid_requires_settlement() FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION app_ctx_role(), app_ctx_uuid(text) TO payment_app;
      REVOKE ALL ON typeorm_migrations FROM payment_app;
      GRANT SELECT ON typeorm_migrations TO payment_app;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Only safe before any business writes; schema rollback cannot restore money/history.
    // row_security=off makes the emptiness check fail closed for a non-BYPASSRLS migration role
    // instead of silently seeing 0 rows through FORCE RLS.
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
      'DROP FUNCTION app_ctx_role(), app_ctx_uuid(text), invoice_paid_requires_settlement()',
    );
  }
}
