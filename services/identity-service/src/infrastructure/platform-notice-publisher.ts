import { Queue } from 'bullmq';
import type { DataSource } from 'typeorm';
/** Transactional outbox. Stable event/job IDs make publish-after-crash safe. */
export class PlatformNoticePublisher {
  private readonly queue: Queue;
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<unknown>;
  constructor(private readonly source: DataSource) {
    this.queue = new Queue('spa.notification.platform.v1', {
      connection: {
        host: process.env.REDIS_HOST ?? 'localhost',
        port: Number(process.env.REDIS_PORT ?? 6379),
        maxRetriesPerRequest: 1,
        connectTimeout: 3000,
        commandTimeout: 5000,
      },
    });
    this.queue.on('error', () => {});
  }
  start() {
    this.timer = setInterval(() => {
      if (!this.running)
        this.running = this.tick()
          .catch(() => console.error('identity-service: thông báo đang chờ gửi lại'))
          .finally(() => {
            this.running = undefined;
          });
    }, 3000);
    this.timer.unref();
  }
  async tick() {
    await this.source.transaction(async (db) => {
      await db.query("SELECT set_config('app.role','SUPER_ADMIN',true)");
      const rows = await db.query(
        'SELECT * FROM identity_outbox WHERE delivered_at IS NULL AND next_attempt_at<=clock_timestamp() ORDER BY created_at,id LIMIT 20 FOR UPDATE SKIP LOCKED',
      );
      for (const r of rows) {
        await this.queue.add(
          'platform.notice-requested.v1',
          {
            eventId: r.id,
            type: 'platform.notice-requested.v1',
            schemaVersion: 1,
            producer: 'identity-service',
            tenantId: r.tenant_id,
            aggregateId: r.tenant_id,
            occurredAt: new Date(r.created_at).toISOString(),
            payload: {
              recipient: r.recipient,
              subject: r.subject,
              message: r.message,
              kind: r.kind,
            },
          },
          {
            jobId: r.id,
            attempts: 5,
            backoff: { type: 'exponential', delay: 1000 },
            removeOnComplete: false,
            removeOnFail: false,
          },
        );
        await db.query(
          'UPDATE identity_outbox SET delivered_at=clock_timestamp(),attempts=attempts+1 WHERE id=$1',
          [r.id],
        );
      }
    });
  }
  async stop() {
    if (this.timer) clearInterval(this.timer);
    await this.running;
    await this.queue.close();
  }
}
