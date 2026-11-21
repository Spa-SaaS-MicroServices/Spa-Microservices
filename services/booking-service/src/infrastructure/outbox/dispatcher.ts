import { outboxEnvelope } from '../../application/events';
import type { OutboxDestination, OutboxEvent } from '../../application/ports';

/** attempts is a fencing token: a worker whose lease expired cannot ACK a newer lease. */
export interface OutboxLease {
  readonly id: string;
  readonly attempt: number;
  readonly event: OutboxEvent;
  readonly delivered: readonly OutboxDestination[];
}

export interface OutboxDeliveryStore {
  claim(limit: number): Promise<readonly OutboxLease[]>;
  acknowledge(lease: OutboxLease, destination: OutboxDestination): Promise<boolean>;
  retry(lease: OutboxLease, delayMs: number): Promise<void>;
}

export interface EventPublisher {
  publish(
    destination: OutboxDestination,
    envelope: ReturnType<typeof outboxEnvelope>,
  ): Promise<void>;
  close(): Promise<void>;
}

/** Queue retries are bounded to five attempts; outbox retries remain durable during outages. */
export class OutboxDispatcher {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private active: Promise<void> | undefined;
  private stopped = true;
  private closing = false;

  constructor(
    private readonly store: OutboxDeliveryStore,
    private readonly publisher: EventPublisher,
    private readonly reportError: () => void = () => {
      console.error('booking-service: outbox chưa giao được sự kiện, sẽ thử lại');
    },
    private readonly random: () => number = Math.random,
  ) {}

  /** One poll, exposed so tests can inject fake queue/storage without opening Redis. */
  async dispatch(): Promise<void> {
    // One row at a time keeps the 30-second lease fresh even when Redis is unavailable.
    for (let count = 0; count < 20; count++) {
      if (this.closing) return;
      const [lease] = await this.store.claim(1);
      if (!lease) return;
      let failed = false;
      let stale = false;
      const envelope = outboxEnvelope(lease.event);
      for (const destination of lease.event.destinations) {
        if (lease.delivered.includes(destination)) continue;
        try {
          // No database row lock is held while awaiting the queue ACK.
          await this.publisher.publish(destination, envelope);
          if (!(await this.store.acknowledge(lease, destination))) {
            stale = true;
            break;
          }
        } catch {
          failed = true;
          this.reportError();
        }
      }
      if (failed && !stale) {
        const ceiling = Math.min(30_000, 1000 * 2 ** Math.min(lease.attempt - 1, 5));
        await this.store.retry(lease, Math.ceil(ceiling * (0.5 + this.random() * 0.5)));
      }
    }
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.closing = false;
    this.schedule(0);
  }

  private schedule(delay: number): void {
    this.timer = setTimeout(() => {
      this.active = this.dispatch()
        .catch(() => this.reportError())
        .finally(() => {
          this.active = undefined;
          if (!this.stopped) this.schedule(1000);
        });
    }, delay);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.closing = true;
    if (this.timer) clearTimeout(this.timer);
    await this.active;
    await this.publisher.close();
  }
}
