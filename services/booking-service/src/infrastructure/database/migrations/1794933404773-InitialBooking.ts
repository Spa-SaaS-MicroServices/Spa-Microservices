import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Bảng có tenant_id: ENABLE + FORCE RLS. */
const rlsTables = [
  'planning_snapshot',
  'slot_hold',
  'appointment',
  'appointment_item',
  'appointment_item_resource',
  'occupancy',
  'appointment_status_history',
  'audit_log',
  'outbox_event',
] as const;
/** Thứ tự tạo (FK trỏ về bảng trước); down xóa ngược lại. */
const allTables = [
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
] as const;
const functions = [
  'app_current_tenant()',
  'app_current_customer()',
  'app_current_role()',
  'appointment_status_guard()',
  'appointment_item_guard()',
] as const;

const appointmentStatuses = `'CONFIRMED','IN_PROGRESS','COMPLETED','CANCELLED','NO_SHOW'`;
const eventTypes = `'appointment.created.v1','appointment.rescheduled.v1','appointment.cancelled.v1',
  'appointment.item-completed.v1','appointment.completed.v1'`;
/** Ngày VN (UTC+07:00 cố định) của một timestamptz, không phụ thuộc TimeZone của session. */
const vnLocal = (column: string) => `((${column} AT TIME ZONE 'UTC') + interval '7 hours')`;

/**
 * DB2 — schema khởi tạo booking (T-M4-D1, issue #22). Không đổi API/event; bundle 1.0.1.
 * occupancy là authority duy nhất cho hold + appointment item: mỗi dòng đúng một chủ, EXCLUDE
 * gist chống chồng KTV/tài nguyên toàn tenant cho dòng chưa nhả. Hold hết hạn được nhả trong
 * khóa tenant-ngày trước khi lập lịch (predicate EXCLUDE không được dùng now()).
 * Review SQL bằng `db:sql` trước khi apply; recovery: xem down().
 */
export class InitialBooking1794933404773 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`SET LOCAL statement_timeout = '60s'`);
    const [gist] = await queryRunner.query(
      `SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname = 'btree_gist') AS installed`,
    );
    if (!gist?.installed)
      throw new Error('Thiếu extension btree_gist: chạy init DB (docker/postgres-init.sh) trước');
    await queryRunner.query(`
      CREATE FUNCTION app_current_tenant() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;
      CREATE FUNCTION app_current_customer() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('app.customer_id', true), '')::uuid $$;
      CREATE FUNCTION app_current_role() RETURNS text LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('app.role', true), '') $$;

      -- Snapshot catalog/workforce đã publish được dùng để giữ chỗ/đặt lịch (bất biến, ADR04).
      CREATE TABLE planning_snapshot (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        tenant_id uuid NOT NULL, branch_id uuid NOT NULL, local_date date NOT NULL,
        catalog_revision integer NOT NULL CHECK(catalog_revision > 0),
        workforce_revision integer NOT NULL CHECK(workforce_revision > 0),
        catalog_data jsonb NOT NULL CHECK(
          jsonb_typeof(catalog_data) = 'object'
          AND catalog_data->>'tenantId' = tenant_id::text
          AND catalog_data->>'branchId' = branch_id::text
          AND catalog_data->>'date' = to_char(local_date, 'YYYY-MM-DD')
          AND catalog_data->'revision' = to_jsonb(catalog_revision)
        ),
        workforce_data jsonb NOT NULL CHECK(
          jsonb_typeof(workforce_data) = 'object'
          AND workforce_data->>'tenantId' = tenant_id::text
          AND workforce_data->>'branchId' = branch_id::text
          AND workforce_data->>'date' = to_char(local_date, 'YYYY-MM-DD')
          AND workforce_data->'revision' = to_jsonb(workforce_revision)
        ),
        UNIQUE(tenant_id, branch_id, local_date),
        UNIQUE(tenant_id, branch_id, local_date, catalog_revision, workforce_revision)
      );

      CREATE TABLE slot_hold (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1 CHECK(version > 0),
        tenant_id uuid NOT NULL, customer_id uuid NOT NULL, branch_id uuid NOT NULL, local_date date NOT NULL,
        start_at timestamptz NOT NULL, end_at timestamptz NOT NULL,
        expires_at timestamptz NOT NULL, consumed_at timestamptz,
        planned_items jsonb NOT NULL CHECK(
          jsonb_typeof(planned_items) = 'array' AND jsonb_array_length(planned_items) BETWEEN 1 AND 5
        ),
        catalog_revision integer NOT NULL CHECK(catalog_revision > 0),
        workforce_revision integer NOT NULL CHECK(workforce_revision > 0),
        tax_rate numeric(5,4) NOT NULL CHECK(tax_rate BETWEEN 0 AND 1),
        CHECK(start_at < end_at),
        CHECK(${vnLocal('start_at')}::date = local_date AND ${vnLocal('end_at')} <= (local_date + 1)::timestamp),
        -- BR09: TTL tối đa 10 phút tính từ lúc tạo; consume phải trước khi hết hạn.
        CHECK(expires_at > created_at AND expires_at <= created_at + interval '10 minutes'),
        CHECK(consumed_at IS NULL OR (consumed_at >= created_at AND consumed_at < expires_at)),
        UNIQUE(tenant_id, id),
        FOREIGN KEY(tenant_id, branch_id, local_date, catalog_revision, workforce_revision)
          REFERENCES planning_snapshot(tenant_id, branch_id, local_date, catalog_revision, workforce_revision)
      );
      CREATE INDEX slot_hold_expiry ON slot_hold(expires_at);
      CREATE INDEX slot_hold_customer ON slot_hold(customer_id, created_at);

      CREATE TABLE appointment (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1 CHECK(version > 0),
        tenant_id uuid NOT NULL, branch_id uuid NOT NULL, customer_id uuid NOT NULL,
        customer_name varchar(120) NOT NULL CHECK(length(btrim(customer_name)) > 0),
        customer_phone varchar(11) NOT NULL CHECK(customer_phone ~ '^0[0-9]{9,10}$'),
        customer_email varchar(254),
        code varchar(40) NOT NULL CHECK(code ~ '^APT-[0-9]{8}-[0-9]{4,}$'),
        start_at timestamptz NOT NULL, end_at timestamptz NOT NULL,
        status varchar(20) NOT NULL DEFAULT 'CONFIRMED' CHECK(status IN (${appointmentStatuses})),
        booked_by uuid,
        note text CHECK(note IS NULL OR length(note) <= 1000),
        tax_rate numeric(5,4) NOT NULL CHECK(tax_rate BETWEEN 0 AND 1),
        deposit_mode varchar(8) NOT NULL DEFAULT 'NONE' CHECK(deposit_mode = 'NONE'),
        deposit_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK(deposit_amount = 0),
        cancellation_cause varchar(8) CHECK(cancellation_cause IN ('CUSTOMER','BRANCH')),
        cancel_reason text CHECK(cancel_reason IS NULL OR length(btrim(cancel_reason)) BETWEEN 1 AND 500),
        cancelled_by uuid,
        CHECK(start_at < end_at),
        CHECK(status NOT IN ('CANCELLED','NO_SHOW')
          OR (cancellation_cause IS NOT NULL AND cancel_reason IS NOT NULL AND cancelled_by IS NOT NULL)),
        CHECK(status IN ('CANCELLED','NO_SHOW')
          OR (cancellation_cause IS NULL AND cancel_reason IS NULL AND cancelled_by IS NULL)),
        UNIQUE(tenant_id, id),
        UNIQUE(tenant_id, code)
      );
      CREATE INDEX appointment_branch_start ON appointment(tenant_id, branch_id, start_at);
      CREATE INDEX appointment_customer_start ON appointment(customer_id, start_at);

      CREATE TABLE appointment_item (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1 CHECK(version > 0),
        tenant_id uuid NOT NULL, appointment_id uuid NOT NULL,
        service_id uuid NOT NULL, service_name varchar(120) NOT NULL CHECK(length(btrim(service_name)) > 0),
        staff_id uuid NOT NULL, staff_name varchar(120) NOT NULL CHECK(length(btrim(staff_name)) > 0),
        unit_price numeric(12,2) NOT NULL CHECK(unit_price BETWEEN 0 AND 999999999 AND unit_price = trunc(unit_price)),
        service_commission_rate numeric(5,4) CHECK(service_commission_rate BETWEEN 0 AND 1),
        staff_commission_rate numeric(5,4) CHECK(staff_commission_rate BETWEEN 0 AND 1),
        start_at timestamptz NOT NULL, end_at timestamptz NOT NULL,
        status varchar(16) NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','IN_PROGRESS','DONE','CANCELLED')),
        CHECK(start_at < end_at),
        UNIQUE(tenant_id, id),
        -- BR08: 1..5 dịch vụ KHÁC NHAU trong một lượt hẹn.
        UNIQUE(tenant_id, appointment_id, service_id),
        FOREIGN KEY(tenant_id, appointment_id) REFERENCES appointment(tenant_id, id)
      );
      CREATE INDEX appointment_item_staff ON appointment_item(tenant_id, staff_id, start_at);

      CREATE TABLE appointment_item_resource (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        tenant_id uuid NOT NULL, appointment_item_id uuid NOT NULL, resource_id uuid NOT NULL,
        UNIQUE(tenant_id, appointment_item_id, resource_id),
        FOREIGN KEY(tenant_id, appointment_item_id) REFERENCES appointment_item(tenant_id, id)
      );

      CREATE TABLE occupancy (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1 CHECK(version > 0),
        tenant_id uuid NOT NULL,
        kind varchar(8) NOT NULL CHECK(kind IN ('STAFF','RESOURCE')),
        subject_id uuid NOT NULL, branch_id uuid NOT NULL,
        start_at timestamptz NOT NULL, end_at timestamptz NOT NULL,
        hold_id uuid, item_id uuid, expires_at timestamptz, released_at timestamptz,
        CHECK(start_at < end_at),
        CHECK((hold_id IS NULL) <> (item_id IS NULL)),
        CHECK((hold_id IS NULL) = (expires_at IS NULL)),
        CHECK(released_at IS NULL OR released_at >= created_at),
        FOREIGN KEY(tenant_id, hold_id) REFERENCES slot_hold(tenant_id, id),
        FOREIGN KEY(tenant_id, item_id) REFERENCES appointment_item(tenant_id, id),
        CONSTRAINT occupancy_no_overlap EXCLUDE USING gist (
          tenant_id WITH =, kind WITH =, subject_id WITH =, tstzrange(start_at, end_at, '[)') WITH &&
        ) WHERE (released_at IS NULL)
      );
      CREATE INDEX occupancy_hold ON occupancy(tenant_id, hold_id) WHERE hold_id IS NOT NULL;
      CREATE INDEX occupancy_item ON occupancy(tenant_id, item_id) WHERE item_id IS NOT NULL;
      CREATE INDEX occupancy_expiring ON occupancy(tenant_id, expires_at)
        WHERE released_at IS NULL AND expires_at IS NOT NULL;

      CREATE TABLE appointment_status_history (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        tenant_id uuid NOT NULL, appointment_id uuid NOT NULL,
        from_status varchar(20) CHECK(from_status IN (${appointmentStatuses})),
        to_status varchar(20) NOT NULL CHECK(to_status IN (${appointmentStatuses})),
        change_kind varchar(24) NOT NULL,
        actor_id uuid NOT NULL,
        reason text CHECK(reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500),
        -- Chỉ các cạnh của state machine baseline mục 5; lý do bắt buộc khi đổi lịch/hủy/no-show.
        CHECK(
          (change_kind = 'CREATED' AND from_status IS NULL AND to_status = 'CONFIRMED')
          OR (change_kind = 'CHECKED_IN' AND from_status = 'CONFIRMED' AND to_status = 'IN_PROGRESS')
          OR (change_kind = 'COMPLETED' AND from_status = 'IN_PROGRESS' AND to_status = 'COMPLETED')
          OR (reason IS NOT NULL AND from_status = 'CONFIRMED' AND (
            (change_kind = 'RESCHEDULED' AND to_status = 'CONFIRMED')
            OR (change_kind = 'CANCELLED' AND to_status = 'CANCELLED')
            OR (change_kind = 'NO_SHOW' AND to_status = 'NO_SHOW')))
        ),
        FOREIGN KEY(tenant_id, appointment_id) REFERENCES appointment(tenant_id, id)
      );
      CREATE INDEX appointment_history_list
        ON appointment_status_history(tenant_id, appointment_id, created_at, id);

      CREATE TABLE idempotency_record (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        actor_id uuid NOT NULL, operation varchar(160) NOT NULL, key varchar(128) NOT NULL CHECK(length(key) >= 8),
        request_hash char(64) NOT NULL, state varchar(16) NOT NULL CHECK(state IN ('PENDING','DONE')),
        response_status smallint, response_body jsonb, expires_at timestamptz NOT NULL,
        UNIQUE(actor_id, operation, key)
      );
      CREATE INDEX idempotency_expiry ON idempotency_record(expires_at);

      CREATE TABLE audit_log (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        tenant_id uuid, actor_id uuid NOT NULL, action varchar(80) NOT NULL,
        entity_type varchar(80) NOT NULL, entity_id uuid NOT NULL, before_data jsonb, after_data jsonb,
        reason text, request_id uuid NOT NULL
      );
      CREATE INDEX audit_entity ON audit_log(tenant_id, entity_id, created_at);

      CREATE TABLE outbox_event (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
        tenant_id uuid NOT NULL, event_id uuid NOT NULL UNIQUE,
        event_type varchar(100) NOT NULL CHECK(event_type IN (${eventTypes})),
        aggregate_id uuid NOT NULL, aggregate_version integer NOT NULL CHECK(aggregate_version >= 1),
        occurred_at timestamptz NOT NULL, request_id uuid NOT NULL,
        payload jsonb NOT NULL CHECK(jsonb_typeof(payload) = 'object'),
        -- Đích là consumer (jobId <consumer>-<eventId>, queue spa.<consumer>.events.v1).
        destinations jsonb NOT NULL CHECK(
          jsonb_typeof(destinations) = 'array' AND jsonb_array_length(destinations) >= 1
          AND destinations <@ '["notification","workforce","payment"]'::jsonb
        ),
        delivered_destinations jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(
          jsonb_typeof(delivered_destinations) = 'array' AND delivered_destinations <@ destinations
        ),
        next_attempt_at timestamptz NOT NULL DEFAULT now(),
        attempts integer NOT NULL DEFAULT 0 CHECK(attempts >= 0),
        UNIQUE(tenant_id, aggregate_id, aggregate_version, event_type)
      );
      CREATE INDEX outbox_pending ON outbox_event(next_attempt_at)
        WHERE jsonb_array_length(delivered_destinations) < jsonb_array_length(destinations);

      -- Lớp chặn cuối cho state machine: terminal không mở lại; đổi giờ chỉ khi CONFIRMED.
      CREATE FUNCTION appointment_status_guard() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
          (OLD.status = 'CONFIRMED' AND NEW.status IN ('IN_PROGRESS','CANCELLED','NO_SHOW'))
          OR (OLD.status = 'IN_PROGRESS' AND NEW.status = 'COMPLETED')
        ) THEN
          RAISE EXCEPTION 'appointment % không thể chuyển % -> %', OLD.id, OLD.status, NEW.status
            USING ERRCODE = 'check_violation';
        END IF;
        IF (NEW.start_at, NEW.end_at) IS DISTINCT FROM (OLD.start_at, OLD.end_at)
          AND (OLD.status <> 'CONFIRMED' OR NEW.status <> 'CONFIRMED') THEN
          RAISE EXCEPTION 'appointment % chỉ được đổi giờ khi CONFIRMED', OLD.id
            USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER appointment_status_guard BEFORE UPDATE ON appointment
        FOR EACH ROW EXECUTE FUNCTION appointment_status_guard();

      CREATE FUNCTION appointment_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
          (OLD.status = 'PENDING' AND NEW.status IN ('IN_PROGRESS','CANCELLED'))
          OR (OLD.status = 'IN_PROGRESS' AND NEW.status IN ('DONE','CANCELLED'))
        ) THEN
          RAISE EXCEPTION 'appointment_item % không thể chuyển % -> %', OLD.id, OLD.status, NEW.status
            USING ERRCODE = 'check_violation';
        END IF;
        IF (NEW.staff_id, NEW.staff_name, NEW.staff_commission_rate, NEW.start_at, NEW.end_at)
            IS DISTINCT FROM (OLD.staff_id, OLD.staff_name, OLD.staff_commission_rate, OLD.start_at, OLD.end_at)
          AND (OLD.status <> 'PENDING' OR NEW.status <> 'PENDING') THEN
          RAISE EXCEPTION 'appointment_item % chỉ được đổi KTV/giờ khi PENDING', OLD.id
            USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER appointment_item_guard BEFORE UPDATE ON appointment_item
        FOR EACH ROW EXECUTE FUNCTION appointment_item_guard();
    `);

    for (const table of rlsTables)
      await queryRunner.query(`
        ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
        ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
      `);
    await queryRunner.query(`
      -- Nhân sự: theo tenant (branch/staff lọc thêm ở repository). Khách: chỉ dòng của chính mình
      -- (app.customer_id), kể cả lịch ở nhiều spa; mọi ghi vẫn phải trong đúng tenant context.
      CREATE POLICY tenant_isolation ON planning_snapshot
        USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
      CREATE POLICY tenant_isolation ON occupancy
        USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
      CREATE POLICY tenant_isolation ON appointment_status_history
        USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
      CREATE POLICY tenant_or_owner ON slot_hold
        USING (tenant_id = app_current_tenant() OR customer_id = app_current_customer())
        WITH CHECK (tenant_id = app_current_tenant());
      CREATE POLICY tenant_or_owner ON appointment
        USING (tenant_id = app_current_tenant() OR customer_id = app_current_customer())
        WITH CHECK (tenant_id = app_current_tenant());
      CREATE POLICY tenant_or_owner ON appointment_item
        USING (tenant_id = app_current_tenant() OR EXISTS (
          SELECT 1 FROM appointment a
          WHERE a.tenant_id = appointment_item.tenant_id AND a.id = appointment_item.appointment_id
            AND a.customer_id = app_current_customer()))
        WITH CHECK (tenant_id = app_current_tenant());
      CREATE POLICY tenant_or_owner ON appointment_item_resource
        USING (tenant_id = app_current_tenant() OR EXISTS (
          SELECT 1 FROM appointment_item i JOIN appointment a ON a.tenant_id = i.tenant_id AND a.id = i.appointment_id
          WHERE i.tenant_id = appointment_item_resource.tenant_id
            AND i.id = appointment_item_resource.appointment_item_id
            AND a.customer_id = app_current_customer()))
        WITH CHECK (tenant_id = app_current_tenant());
      -- tenant_id NULL = audit nền tảng: chỉ thấy/ghi khi không đặt tenant context.
      CREATE POLICY audit_scope ON audit_log
        USING (tenant_id IS NOT DISTINCT FROM app_current_tenant()) WITH CHECK (
          tenant_id IS NOT DISTINCT FROM app_current_tenant()
          AND actor_id = nullif(current_setting('app.user_id', true), '')::uuid
        );
      -- Outbox ghi cùng giao dịch nghiệp vụ của tenant; dispatcher nội bộ (app.role
      -- OUTBOX_DISPATCHER, không phải role JWT) đọc mọi tenant và chỉ cập nhật cột giao nhận.
      CREATE POLICY outbox_write ON outbox_event FOR INSERT
        WITH CHECK (tenant_id = app_current_tenant());
      CREATE POLICY outbox_read ON outbox_event FOR SELECT
        USING (tenant_id = app_current_tenant() OR app_current_role() = 'OUTBOX_DISPATCHER');
      CREATE POLICY outbox_dispatch ON outbox_event FOR UPDATE
        USING (app_current_role() = 'OUTBOX_DISPATCHER')
        WITH CHECK (app_current_role() = 'OUTBOX_DISPATCHER');

      REVOKE ALL ON ${allTables.join(', ')} FROM PUBLIC, booking_app;
      -- Append-only / bất biến: snapshot planning, lịch sử trạng thái, audit.
      GRANT SELECT, INSERT ON planning_snapshot, appointment_status_history, audit_log TO booking_app;
      -- Giá/rate dịch vụ, khách, mã, thuế, cọc không được sửa sau khi ghi (chỉ cột trạng thái/giờ).
      GRANT SELECT, INSERT, UPDATE(status, start_at, end_at, cancellation_cause, cancel_reason,
        cancelled_by, updated_at, version) ON appointment TO booking_app;
      GRANT SELECT, INSERT, UPDATE(status, staff_id, staff_name, staff_commission_rate, start_at, end_at,
        updated_at, version) ON appointment_item TO booking_app;
      GRANT SELECT, INSERT, DELETE ON appointment_item_resource TO booking_app;
      GRANT SELECT, INSERT, UPDATE(consumed_at, updated_at, version) ON slot_hold TO booking_app;
      GRANT SELECT, INSERT, UPDATE(released_at, updated_at, version) ON occupancy TO booking_app;
      GRANT SELECT, INSERT, UPDATE, DELETE ON idempotency_record TO booking_app;
      GRANT SELECT, INSERT, UPDATE(delivered_destinations, next_attempt_at, attempts)
        ON outbox_event TO booking_app;
      REVOKE ALL ON FUNCTION ${functions.join(', ')} FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION app_current_tenant(), app_current_customer(), app_current_role()
        TO booking_app;
      REVOKE ALL ON typeorm_migrations FROM PUBLIC, booking_app;
      GRANT SELECT ON typeorm_migrations TO booking_app;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`SET LOCAL statement_timeout = '60s'`);
    // Lossy schema rollback: chỉ cho phép khi MỌI bảng còn rỗng (trước khi có dữ liệu thật).
    // FORCE RLS khiến owner không có tenant context thấy 0 dòng; trong transaction migration
    // owner bỏ FORCE (được rollback nếu throw) và row_security=off để policy còn lại báo lỗi
    // thay vì âm thầm lọc dòng.
    for (const table of rlsTables)
      await queryRunner.query(`ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY`);
    await queryRunner.query('SET LOCAL row_security = off');
    for (const table of allTables) {
      const [row] = await queryRunner.query(`SELECT EXISTS(SELECT 1 FROM ${table}) AS populated`);
      if (row.populated)
        throw new Error(
          'Không thể down khi đã có dữ liệu booking; dùng forward-fix hoặc restore đã review',
        );
    }
    await queryRunner.query(`DROP TABLE ${[...allTables].reverse().join(', ')}`);
    await queryRunner.query(`DROP FUNCTION ${functions.join(', ')}`);
  }
}
