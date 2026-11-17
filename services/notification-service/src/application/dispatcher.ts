import { renderEmail } from '../domain/templates';
import type { Clock, MailSendResult, MailSender, NotificationStore } from './ports';

export interface DispatcherOptions {
  readonly batchSize: number;
  readonly leaseMs: number;
  readonly messageIdDomain: string;
}

/**
 * DB-driven sender (architecture §3: the DB, not Redis, is the source of due emails).
 * Each tick discovers due rows across tenants, claims each one in its own tenant
 * transaction (stale reminders are skipped at claim time), sends, then records the result.
 * A crash after sending but before `complete` leaves a SENDING lease that later resolves
 * to UNKNOWN — never an automatic resend.
 */
export class EmailDispatcher {
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<unknown> | null = null;

  constructor(
    private readonly store: NotificationStore,
    private readonly mail: MailSender,
    private readonly clock: Clock,
    private readonly options: DispatcherOptions,
  ) {}

  /** Returns how many rows were sent or resolved; per-row failures do not stop the batch. */
  async runOnce(): Promise<{ processed: number; failures: number }> {
    const due = await this.store.dueRequests(this.clock.now(), this.options.batchSize);
    let processed = 0;
    let failures = 0;
    for (const row of due) {
      try {
        const claimed = await this.store.claim(
          row.tenantId,
          row.id,
          this.clock.now(),
          this.options.leaseMs,
        );
        if (!claimed) continue;
        const content = renderEmail(claimed.template, claimed.data);
        let result: MailSendResult;
        try {
          result = await this.mail.send({
            messageId: `<${claimed.id}@${this.options.messageIdDomain}>`,
            to: claimed.recipient,
            ...content,
          });
        } catch {
          result = { kind: 'UNKNOWN', errorCode: 'SEND_EXCEPTION' };
        }
        // A DB blip right after sending must not turn a delivered email into LEASE_EXPIRED.
        await this.store
          .complete(claimed, result, this.clock.now())
          .catch(() => this.store.complete(claimed, result, this.clock.now()));
        processed += 1;
      } catch {
        failures += 1;
      }
    }
    return { processed, failures };
  }

  start(intervalMs: number): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.inFlight) return;
      this.inFlight = this.runOnce()
        .then(({ failures }) => {
          if (failures > 0)
            console.error(`notification-service: ${failures} email lỗi xử lý, sẽ thử lại`);
        })
        .catch(() =>
          console.error('notification-service: không quét được email tới hạn, sẽ thử lại'),
        )
        .finally(() => {
          this.inFlight = null;
        });
    }, intervalMs);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.inFlight;
  }
}
