import { UnrecoverableError, Worker, type Job } from 'bullmq';
import type { InvoiceConsumer } from '../application/invoice-consumer';
import type { ConsumerOutcome } from '../application/ports';

/** events.md §2: one queue per consumer; producer sets attempts=5 + exponential backoff. */
export const PAYMENT_EVENTS_QUEUE = 'spa.payment.events.v1';
const WORKER_CONCURRENCY = 4;

export async function processEventJob(
  consumer: InvoiceConsumer,
  job: Pick<Job, 'data' | 'attemptsMade' | 'opts'>,
): Promise<ConsumerOutcome> {
  const attempt = job.attemptsMade + 1;
  let outcome: ConsumerOutcome;
  try {
    outcome = await consumer.handle(job.data, attempt);
  } catch (error) {
    // Last attempt: record the dead letter, then let BullMQ keep the failed job.
    if (attempt >= (job.opts.attempts ?? 1)) {
      await consumer.giveUp(job.data, attempt, 'PROCESSING_FAILED');
    }
    throw error;
  }
  if (outcome === 'UNIDENTIFIABLE') {
    throw new UnrecoverableError('Sự kiện không có eventId hợp lệ; giữ job failed để kiểm tra');
  }
  return outcome;
}

export function startInvoiceWorker(
  consumer: InvoiceConsumer,
  connection: { host: string; port: number },
): Worker {
  const worker = new Worker(PAYMENT_EVENTS_QUEUE, (job) => processEventJob(consumer, job), {
    connection: { ...connection, maxRetriesPerRequest: null },
    concurrency: WORKER_CONCURRENCY,
  });
  worker.on('error', () => {
    console.error('payment-service: worker sự kiện mất kết nối Redis, đang thử lại');
  });
  return worker;
}
