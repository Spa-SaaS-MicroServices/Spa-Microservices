import { UnrecoverableError, Worker, type Job } from 'bullmq';
import {
  InvalidItemCompletedEvent,
  ITEM_COMPLETED,
  ItemCompletedConsumer,
  ItemCompletionScopeError,
  parseItemCompleted,
} from '../application/item-completed';
import type {
  PostgresItemCompletionLedger,
  WorkforceDeadLetter,
} from './database/item-completion-ledger';
import { isUuid, record } from './access';

export const workforceEventsQueue = 'spa.workforce.events.v1';

function deadLetter(raw: unknown, code: string, attempts: number): WorkforceDeadLetter | null {
  const envelope = record(raw);
  if (!envelope || !isUuid(envelope.eventId)) return null;
  try {
    const completion = parseItemCompleted(raw);
    return {
      eventId: completion.eventId,
      type: ITEM_COMPLETED,
      code,
      attempts,
      payload: raw,
      tenantId: code === 'PROCESSING_FAILED' ? completion.tenantId : null,
    };
  } catch (error) {
    if (!(error instanceof InvalidItemCompletedEvent)) throw error;
    const type = envelope.type === ITEM_COMPLETED ? ITEM_COMPLETED : 'unknown';
    // Unsupported payloads can contain arbitrary fields. Keep only safe routing metadata.
    const payload = {
      eventId: envelope.eventId,
      type,
      schemaVersion: Number.isSafeInteger(envelope.schemaVersion) ? envelope.schemaVersion : null,
      aggregateId: isUuid(envelope.aggregateId) ? envelope.aggregateId : null,
      requestId: isUuid(envelope.requestId) ? envelope.requestId : null,
    };
    return { eventId: envelope.eventId, tenantId: null, type, payload, code, attempts };
  }
}

export async function processWorkforceJob(
  consumer: ItemCompletedConsumer,
  ledger: Pick<PostgresItemCompletionLedger, 'quarantine'>,
  job: Pick<Job, 'name' | 'data' | 'attemptsMade' | 'opts'>,
) {
  const attempt = job.attemptsMade + 1;
  try {
    if (job.name !== ITEM_COMPLETED) throw new InvalidItemCompletedEvent();
    return await consumer.handle(job.data);
  } catch (error) {
    const invalid =
      error instanceof InvalidItemCompletedEvent || error instanceof ItemCompletionScopeError;
    const attempts = job.opts.attempts ?? 1;
    if (invalid || attempt >= Math.min(attempts, 5)) {
      const code =
        error instanceof ItemCompletionScopeError
          ? 'STAFF_TENANT_MISMATCH'
          : invalid
            ? 'UNSUPPORTED_SCHEMA'
            : 'PROCESSING_FAILED';
      const letter = deadLetter(job.data, code, attempt);
      if (letter) {
        await ledger.quarantine(letter);
        console.warn(`Workforce không xử lý được event ${letter.eventId}: ${code}`);
      }
      if (invalid || attempt < attempts) throw new UnrecoverableError(code);
    }
    throw error;
  }
}

export function startWorkforceWorker(
  ledger: PostgresItemCompletionLedger,
  connection: { host: string; port: number },
) {
  const consumer = new ItemCompletedConsumer(ledger);
  const worker = new Worker(
    workforceEventsQueue,
    (job) => processWorkforceJob(consumer, ledger, job),
    {
      connection: { ...connection, maxRetriesPerRequest: null },
      concurrency: 4,
    },
  );
  worker.on('error', () =>
    console.error('Worker Workforce mất kết nối hoặc gặp lỗi khi xử lý sự kiện'),
  );
  return worker;
}
