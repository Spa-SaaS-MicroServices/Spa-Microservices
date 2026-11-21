import type { DataSource, EntityManager } from 'typeorm';
import type { OutboxDestination, OutboxEvent } from '../../application/ports';
import type { OutboxDeliveryStore, OutboxLease } from './dispatcher';

interface RawEvent {
  id: string;
  event_id: string;
  event_type: OutboxEvent['type'];
  aggregate_id: string;
  aggregate_version: number;
  occurred_at: Date;
  tenant_id: string;
  request_id: string;
  payload: Record<string, unknown>;
  destinations: OutboxDestination[];
  delivered_destinations: OutboxDestination[];
  attempts: number;
}

/** Reuses the initial schema's next_attempt_at lease, attempts fence and dispatcher RLS policy. */
export class PostgresOutboxStore implements OutboxDeliveryStore {
  constructor(private readonly source: DataSource) {}

  private transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.source.transaction(async (manager) => {
      // Internal capability set locally by infrastructure, never accepted from a JWT/header.
      await manager.query(`SELECT set_config('app.role', 'OUTBOX_DISPATCHER', true)`);
      return work(manager);
    });
  }

  claim(limit: number): Promise<readonly OutboxLease[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new Error('Số sự kiện mỗi lượt phải từ 1 đến 100');
    return this.transaction(async (manager) => {
      const [rows]: [RawEvent[], number] = await manager.query(
        `WITH due AS (
           SELECT id FROM outbox_event
           WHERE next_attempt_at <= now()
             AND jsonb_array_length(delivered_destinations) < jsonb_array_length(destinations)
           ORDER BY next_attempt_at, created_at, id
           LIMIT $1 FOR UPDATE SKIP LOCKED
         )
         UPDATE outbox_event e SET next_attempt_at = now() + interval '30 seconds',
           attempts = attempts + 1
         FROM due WHERE e.id = due.id RETURNING e.*`,
        [limit],
      );
      return rows.map((row) => ({
        id: row.id,
        attempt: row.attempts,
        delivered: row.delivered_destinations,
        event: {
          eventId: row.event_id,
          type: row.event_type,
          aggregateId: row.aggregate_id,
          aggregateVersion: row.aggregate_version,
          occurredAt: new Date(row.occurred_at),
          tenantId: row.tenant_id,
          requestId: row.request_id,
          payload: row.payload,
          destinations: row.destinations,
        },
      }));
    });
  }

  acknowledge(lease: OutboxLease, destination: OutboxDestination): Promise<boolean> {
    return this.transaction(async (manager) => {
      const rows = await manager.query(
        `UPDATE outbox_event
         SET delivered_destinations = CASE WHEN delivered_destinations ? $3 THEN delivered_destinations
           ELSE delivered_destinations || jsonb_build_array($3::text) END
         WHERE id = $1 AND attempts = $2 AND tenant_id = $4 AND destinations ? $3
         RETURNING id`,
        [lease.id, lease.attempt, destination, lease.event.tenantId],
      );
      // TypeORM's raw UPDATE result is [rows, affectedCount].
      return rows[1] === 1;
    });
  }

  retry(lease: OutboxLease, delayMs: number): Promise<void> {
    if (!Number.isInteger(delayMs) || delayMs < 1 || delayMs > 30_000)
      throw new Error('Thời gian thử lại phải từ 1 đến 30000 mili giây');
    return this.transaction(async (manager) => {
      await manager.query(
        `UPDATE outbox_event SET next_attempt_at = now() + ($3 * interval '1 millisecond')
         WHERE id = $1 AND attempts = $2 AND tenant_id = $4
           AND jsonb_array_length(delivered_destinations) < jsonb_array_length(destinations)`,
        [lease.id, lease.attempt, delayMs, lease.event.tenantId],
      );
    });
  }
}
