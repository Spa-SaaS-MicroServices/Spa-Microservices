import { Worker, UnrecoverableError } from 'bullmq';
import { randomUUID } from 'node:crypto';
import type { DataSource, EntityManager } from 'typeorm';
import type { AccessPort, Actor, MailSender } from '../application/ports';
import { parsePlatformNotice } from '../application/platform-notice';
import { fail } from '../domain/errors';
import { platformLoginUrl, renderPlatformEmail } from '../domain/platform-email';
type Row = {
  id: string;
  tenant_id: string;
  kind: string;
  recipient: string;
  subject: string;
  message: string;
  created_at: Date;
  status: string;
  attempts: number;
  last_error: string | null;
  claim_id: string;
};
export class PlatformNotices {
  private readonly loginUrl: string;
  private worker?: Worker;
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<unknown>;
  constructor(
    private readonly source: DataSource,
    private readonly mail: MailSender,
    private readonly access: AccessPort,
    adminPortalUrl = process.env.ADMIN_PORTAL_URL ?? 'http://localhost:5173',
  ) {
    this.loginUrl = platformLoginUrl(adminPortalUrl);
  }
  private tx<T>(work: (db: EntityManager) => Promise<T>) {
    return this.source.transaction(async (db) => {
      await db.query("SELECT set_config('app.role','PLATFORM_EMAIL_WORKER',true)");
      return work(db);
    });
  }
  async consume(value: unknown) {
    let v;
    try {
      v = parsePlatformNotice(value);
    } catch {
      throw new UnrecoverableError('INVALID_PLATFORM_NOTICE');
    }
    await this.tx(async (db) => {
      await db.query(
        'INSERT INTO platform_email(id,tenant_id,kind,recipient,subject,message) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING',
        [
          v.eventId,
          v.tenantId,
          v.payload.kind,
          v.payload.recipient,
          v.payload.subject,
          v.payload.message,
        ],
      );
    });
  }
  start(worker = true, dispatcher = true) {
    if (worker) {
      this.worker = new Worker('spa.notification.platform.v1', (j) => this.consume(j.data), {
        connection: {
          host: process.env.REDIS_HOST ?? 'localhost',
          port: Number(process.env.REDIS_PORT ?? 6379),
          maxRetriesPerRequest: null,
        },
        concurrency: 4,
      });
      this.worker.on('error', () =>
        console.error('notification-service: thông báo nền tảng đang chờ Redis'),
      );
    }
    if (dispatcher) {
      this.timer = setInterval(() => {
        if (!this.running)
          this.running = this.tick()
            .catch(() => console.error('notification-service: chưa gửi được thông báo nền tảng'))
            .finally(() => {
              this.running = undefined;
            });
      }, 3000);
      this.timer.unref();
    }
  }
  async tick() {
    const rows: Row[] = await this.tx(async (db) => {
      // An expired SMTP lease is ambiguous: never automatically resend it.
      await db.query(
        "UPDATE platform_email SET status='FAILED',last_error='UNKNOWN_EXPIRED_LEASE',lease_until=NULL WHERE status='SENDING' AND lease_until<=clock_timestamp()",
      );
      const due: Row[] = await db.query(
        "SELECT * FROM platform_email WHERE status='QUEUED' AND next_attempt_at<=clock_timestamp() ORDER BY created_at,id LIMIT 10 FOR UPDATE SKIP LOCKED",
      );
      for (const r of due) {
        r.claim_id = randomUUID();
        r.attempts++;
        await db.query(
          "UPDATE platform_email SET status='SENDING',attempts=$2,claim_id=$3,lease_until=clock_timestamp()+interval '5 minutes' WHERE id=$1",
          [r.id, r.attempts, r.claim_id],
        );
      }
      return due;
    });
    for (const r of rows) {
      const content = renderPlatformEmail(r, this.loginUrl);
      let result;
      try {
        result = await this.mail.send({
          messageId: `<platform-${r.id}@${process.env.MAIL_MESSAGE_ID_DOMAIN || 'spa-saas.local'}>`,
          to: r.recipient,
          ...content,
        });
      } catch {
        result = { kind: 'UNKNOWN' as const, errorCode: 'UNKNOWN_SENDER_ERROR' };
      }
      await this.tx(async (db) => {
        const state =
          result.kind === 'ACCEPTED'
            ? 'SENT'
            : result.kind === 'REJECTED' && r.attempts < 5
              ? 'QUEUED'
              : 'FAILED';
        const note = result.kind === 'ACCEPTED' ? (result.note ?? null) : result.errorCode;
        await db.query(
          "UPDATE platform_email SET status=$3::varchar,last_error=$4,lease_until=NULL,next_attempt_at=clock_timestamp()+($5*interval '1 second'),delivered_at=CASE WHEN $3::varchar='SENT' THEN clock_timestamp() ELSE delivered_at END WHERE id=$1 AND claim_id=$2 AND status='SENDING'",
          [r.id, r.claim_id, state, note, Math.min(3600, 30 * 2 ** r.attempts)],
        );
      });
    }
  }
  authenticate(auth: string | undefined, rid: string) {
    return this.access.authenticate(auth, rid);
  }
  async logs(a: Actor, page: number, pageSize: number) {
    if (a.role !== 'SUPER_ADMIN' && (a.role !== 'TENANT_OWNER' || !a.tenantId))
      fail(403, 'FORBIDDEN', 'Chỉ quản trị và chủ spa được xem thông báo nền tảng');
    return this.source.transaction(async (db) => {
      await db.query("SELECT set_config('app.role',$1,true),set_config('app.tenant_id',$2,true)", [
        a.role,
        a.tenantId ?? '',
      ]);
      const p = [a.role === 'SUPER_ADMIN' ? null : a.tenantId];
      const rows: Row[] = await db.query(
        'SELECT id,tenant_id,kind,recipient,subject,status,attempts,last_error,created_at FROM platform_email WHERE ($1::uuid IS NULL OR tenant_id=$1) ORDER BY created_at DESC,id DESC LIMIT $2 OFFSET $3',
        [...p, pageSize, (page - 1) * pageSize],
      );
      const [n] = await db.query(
        'SELECT count(*)::int n FROM platform_email WHERE ($1::uuid IS NULL OR tenant_id=$1)',
        p,
      );
      return {
        items: rows.map((r) => ({
          id: r.id,
          tenantId: r.tenant_id,
          kind: r.kind,
          recipient: r.recipient,
          subject: r.subject,
          status: r.status,
          attempts: r.attempts,
          lastError: r.last_error,
          createdAt: new Date(r.created_at).toISOString(),
        })),
        total: n.n,
        page,
        pageSize,
      };
    });
  }
  async stop() {
    if (this.timer) clearInterval(this.timer);
    await this.running;
    if (this.worker) await this.worker.close();
  }
}
