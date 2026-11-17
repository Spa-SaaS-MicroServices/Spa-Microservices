import { ApiError } from '../../lib/session';

export const POLL_INTERVAL_MS = 2000;
/** 0s, 2s … 30s: the invoice is created asynchronously from appointment.completed.v1. */
export const POLL_ATTEMPTS = 16;

export type PollResult<T> =
  | { kind: 'FOUND'; invoice: T }
  | { kind: 'TIMEOUT' }
  | { kind: 'ERROR'; error: Error }
  | { kind: 'CANCELLED' };

interface PollOptions<T> {
  load: () => Promise<{ items: T[] }>;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const TRANSIENT_CLIENT_STATUS = new Set([408, 429]);

/** Client errors (403/404/400) will not heal by waiting; outages, 408 and 429 might. */
function isPermanent(error: unknown): error is Error {
  return (
    error instanceof ApiError && error.status < 500 && !TRANSIENT_CLIENT_STATUS.has(error.status)
  );
}

export async function pollInvoice<T>({
  load,
  sleep = wait,
  signal,
}: PollOptions<T>): Promise<PollResult<T>> {
  for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
    if (signal?.aborted) return { kind: 'CANCELLED' };
    if (attempt > 0) {
      await sleep(POLL_INTERVAL_MS);
      if (signal?.aborted) return { kind: 'CANCELLED' };
    }
    try {
      const page = await load();
      if (signal?.aborted) return { kind: 'CANCELLED' };
      if (page.items.length > 0) return { kind: 'FOUND', invoice: page.items[0] };
    } catch (error) {
      if (signal?.aborted) return { kind: 'CANCELLED' };
      if (isPermanent(error)) return { kind: 'ERROR', error };
    }
  }
  return { kind: 'TIMEOUT' };
}
