import type { MigrationInterface, QueryRunner } from 'typeorm';
/** DB2 additive; event inbox and delivery log share one immutable message identity. */
export class PlatformNotices1795948800001 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE platform_email (
 id uuid PRIMARY KEY,tenant_id uuid NOT NULL,kind varchar(40) NOT NULL,recipient varchar(254) NOT NULL,subject varchar(200) NOT NULL,message text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),status varchar(10) NOT NULL DEFAULT 'QUEUED' CHECK(status IN ('QUEUED','SENDING','SENT','FAILED')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),last_error varchar(80),next_attempt_at timestamptz NOT NULL DEFAULT now(),lease_until timestamptz,claim_id uuid,
 delivered_at timestamptz);
 CREATE INDEX platform_email_due ON platform_email(next_attempt_at) WHERE status IN ('QUEUED','SENDING');
 ALTER TABLE platform_email ENABLE ROW LEVEL SECURITY; ALTER TABLE platform_email FORCE ROW LEVEL SECURITY;
 CREATE POLICY platform_scope ON platform_email USING(current_setting('app.role',true) IN ('SUPER_ADMIN','PLATFORM_EMAIL_WORKER') OR tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(current_setting('app.role',true)='PLATFORM_EMAIL_WORKER');
 REVOKE ALL ON platform_email FROM PUBLIC,notification_app; GRANT SELECT,INSERT ON platform_email TO notification_app;
 GRANT UPDATE(status,attempts,last_error,next_attempt_at,lease_until,claim_id,delivered_at) ON platform_email TO notification_app;`);
  }
  async down(q: QueryRunner) {
    const [r] = await q.query('SELECT EXISTS(SELECT 1 FROM platform_email) AS populated');
    if (r.populated) throw new Error('Không thể down khi đã có nhật ký email nền tảng');
    await q.query('DROP TABLE platform_email');
  }
}
