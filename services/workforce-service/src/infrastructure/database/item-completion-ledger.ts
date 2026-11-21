import type { DataSource, EntityManager } from 'typeorm';
import {
  ItemCompletionScopeError,
  type ItemCompletion,
  type ItemCompletionLedger,
} from '../../application/item-completed';
import { insertAudit, scopedTransaction } from './transaction';

export const workforceConsumer = 'workforce';

export interface WorkforceDeadLetter {
  eventId: string;
  tenantId: string | null;
  type: string;
  payload: unknown;
  code: string;
  attempts: number;
}

interface ReplayAudit {
  actorId: string;
  requestId: string;
  reason: string;
}

export class PostgresItemCompletionLedger implements ItemCompletionLedger {
  constructor(private readonly source: DataSource) {}

  async recordCompletion(
    completion: ItemCompletion,
    replay?: ReplayAudit,
  ): Promise<'APPLIED' | 'DUPLICATE'> {
    const scope = {
      tenantId: completion.tenantId,
      role: 'EVENT_WORKER',
      userId: completion.actorId,
    };
    try {
      return await scopedTransaction(this.source, scope, async (db) => {
        const result = await applyCompletion(db, completion);
        if (replay) {
          await db.query("SELECT set_config('app.user_id', $1, true)", [replay.actorId]);
          await insertAudit(
            db,
            { ...scope, userId: replay.actorId },
            {
              action: 'commission.event_replayed',
              entity: 'inbox_event',
              entityId: completion.eventId,
              requestId: replay.requestId,
              reason: replay.reason,
              before: null,
              after: { appointmentItemId: completion.appointmentItemId, outcome: result },
            },
          );
        }
        return result;
      });
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'constraint' in error &&
        error.constraint === 'workforce_inbox_staff_fk'
      ) {
        throw new ItemCompletionScopeError();
      }
      throw error;
    }
  }

  async quarantine(letter: WorkforceDeadLetter): Promise<void> {
    await scopedTransaction(
      this.source,
      { tenantId: letter.tenantId, role: 'EVENT_WORKER' },
      async (db) => {
        await db.query(
          `INSERT INTO dead_letter (tenant_id, event_id, consumer, type, payload, error_code, attempts)
          VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (consumer, event_id) DO NOTHING`,
          [
            letter.tenantId,
            letter.eventId,
            workforceConsumer,
            letter.type,
            JSON.stringify(letter.payload),
            letter.code,
            letter.attempts,
          ],
        );
      },
    );
  }
}

async function applyCompletion(
  db: EntityManager,
  item: ItemCompletion,
): Promise<'APPLIED' | 'DUPLICATE'> {
  const [inbox]: { id: string }[] = await db.query(
    `INSERT INTO inbox_event (tenant_id, event_id, consumer, appointment_item_id, staff_id)
      VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING id`,
    [item.tenantId, item.eventId, workforceConsumer, item.appointmentItemId, item.staffId],
  );
  if (!inbox) return 'DUPLICATE';
  if (!item.commission) return 'APPLIED';

  const { baseAmount, appliedRate, rateSource, amount, payPeriod } = item.commission;
  const [record]: { id: string }[] = await db.query(
    `INSERT INTO commission_record (tenant_id, appointment_item_id, staff_id, branch_id, base_amount,
        applied_rate, rate_source, amount, pay_period, actor_id, event_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      ON CONFLICT (tenant_id, appointment_item_id)
        WHERE original_id IS NULL AND reverses_record_id IS NULL
        DO NOTHING RETURNING id`,
    [
      item.tenantId,
      item.appointmentItemId,
      item.staffId,
      item.branchId,
      baseAmount,
      appliedRate,
      rateSource,
      amount,
      payPeriod,
      item.actorId,
      item.eventId,
    ],
  );
  if (!record) return 'DUPLICATE';

  await insertAudit(
    db,
    { tenantId: item.tenantId, role: 'EVENT_WORKER', userId: item.actorId },
    {
      action: 'commission.created',
      entity: 'commission_record',
      entityId: record.id,
      requestId: item.requestId,
      before: null,
      after: {
        appointmentItemId: item.appointmentItemId,
        branchId: item.branchId,
        staffId: item.staffId,
        amount,
        appliedRate,
        rateSource,
        payPeriod,
        eventId: item.eventId,
      },
    },
  );
  return 'APPLIED';
}
