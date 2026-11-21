import { Queue, type JobsOptions } from 'bullmq';
import type { outboxEnvelope } from '../../application/events';
import type { OutboxDestination } from '../../application/ports';
import type { EventPublisher } from './dispatcher';

export const EVENT_JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 1000, jitter: 0.5 },
  removeOnComplete: { age: 7 * 24 * 60 * 60 },
  removeOnFail: false,
};

interface EventQueue {
  add(name: string, data: unknown, options: JobsOptions): Promise<unknown>;
  close(): Promise<void>;
}

export class BullmqEventPublisher implements EventPublisher {
  private readonly queues: Partial<Record<OutboxDestination, EventQueue>> = {};

  constructor(
    connection: { host: string; port: number },
    private readonly createQueue: (name: string) => EventQueue = (name) => {
      const queue = new Queue(name, {
        connection: {
          ...connection,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
          connectTimeout: 3000,
          commandTimeout: 3000,
          // Outbox retries create a fresh producer connection. A queue waiting indefinitely
          // for its first Redis connection would prevent the lease from being released.
          retryStrategy: () => null,
        },
      });
      queue.on('error', () => {
        console.error('booking-service: queue sự kiện mất kết nối Redis, outbox giữ lại');
      });
      return queue;
    },
  ) {
    if (
      !connection.host.trim() ||
      !Number.isInteger(connection.port) ||
      connection.port < 1 ||
      connection.port > 65535
    )
      throw new Error('Cấu hình Redis không hợp lệ');
  }

  async publish(
    destination: OutboxDestination,
    envelope: ReturnType<typeof outboxEnvelope>,
  ): Promise<void> {
    const queue = (this.queues[destination] ??= this.createQueue(`spa.${destination}.events.v1`));
    try {
      await queue.add(envelope.type, envelope, {
        ...EVENT_JOB_OPTIONS,
        jobId: `${destination}-${envelope.eventId}`,
      });
    } catch (error) {
      if (this.queues[destination] === queue) delete this.queues[destination];
      await queue.close().catch(() => {});
      throw error;
    }
  }

  async close(): Promise<void> {
    await Promise.all(Object.values(this.queues).map((queue) => queue.close()));
  }
}
