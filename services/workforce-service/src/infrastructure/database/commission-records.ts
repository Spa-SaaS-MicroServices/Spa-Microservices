import type { EntityManager } from 'typeorm';
import type { CommissionPage, LedgerRecords } from '../../application/commission-service';
import type { Scope } from '../../application/scheduling-ports';
import type { Commission } from '../../domain/commission';
import { fail } from '../../domain/scheduling';
import { queryPage } from './transaction';

type Row = Omit<Commission, 'amount' | 'baseAmount' | 'appliedRate'> & {
  amount: string | number;
  baseAmount: string | number;
  appliedRate: string | number;
};

const columns = `
  c.id, c.appointment_item_id AS "appointmentItemId", c.staff_id AS "staffId", c.branch_id AS "branchId",
  c.base_amount AS "baseAmount", c.applied_rate AS "appliedRate", c.rate_source AS "rateSource",
  c.amount, c.pay_period AS "payPeriod", c.original_id IS NOT NULL AS "isAdjustment",
  c.original_id AS "originalId", c.reverses_record_id AS "reversesRecordId", c.note`;

function commissionDto(row: Row): Commission {
  const {
    id,
    appointmentItemId,
    staffId,
    branchId,
    rateSource,
    payPeriod,
    isAdjustment,
    originalId,
    reversesRecordId,
    note,
  } = row;
  return {
    id,
    appointmentItemId,
    staffId,
    branchId,
    baseAmount: Number(row.baseAmount),
    appliedRate: Number(row.appliedRate),
    amount: Number(row.amount),
    rateSource,
    payPeriod,
    isAdjustment,
    originalId,
    reversesRecordId,
    note,
  };
}

export class PostgresCommissionRecords implements LedgerRecords {
  constructor(
    private readonly db: EntityManager,
    private readonly scope: Scope,
  ) {}

  list(query: CommissionPage, filter: { branchId: string } | { userId: string }) {
    const common = `SELECT ${columns}, c.created_at FROM commission_record c`;
    const withinPeriod = 'WHERE c.tenant_id = $1 AND c.pay_period = $2';
    // STAFF may be dispatched. Account ownership follows the profile, not the branch on the JWT.
    return 'branchId' in filter
      ? queryPage(
          this.db,
          `${common} ${withinPeriod} AND c.branch_id = $3`,
          [this.scope.tenantId, query.payPeriod, filter.branchId],
          query,
          commissionDto,
        )
      : queryPage(
          this.db,
          `${common}
          JOIN staff_profile p ON (p.tenant_id, p.id) = (c.tenant_id, c.staff_id)
          ${withinPeriod} AND p.user_id = $3`,
          [this.scope.tenantId, query.payPeriod, filter.userId],
          query,
          commissionDto,
        );
  }

  async find(branchId: string, recordId: string) {
    const [row]: Row[] = await this.db.query(
      `SELECT ${columns} FROM commission_record c WHERE c.tenant_id = $1 AND c.branch_id = $2 AND c.id = $3`,
      [this.scope.tenantId, branchId, recordId],
    );
    return row ? commissionDto(row) : null;
  }

  async lockOriginal(id: string) {
    // The runtime role has no UPDATE on the ledger. Both correction paths lock the same original ID.
    await this.db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `workforce:commission:${this.scope.tenantId}:${id}`,
    ]);
  }

  async balance(branchId: string, originalId: string) {
    const [row]: { balance: string }[] = await this.db.query(
      `SELECT sum(amount) AS balance FROM commission_record
       WHERE tenant_id = $1 AND branch_id = $2 AND (id = $3 OR original_id = $3)`,
      [this.scope.tenantId, branchId, originalId],
    );
    return Number(row.balance);
  }

  async appendCorrection(
    target: Commission,
    amount: number,
    reason: string,
    reversesRecordId: string | null,
  ) {
    const [row]: Row[] = await this.db.query(
      `INSERT INTO commission_record AS c (tenant_id, appointment_item_id, staff_id, branch_id, base_amount,
        applied_rate, rate_source, amount, pay_period, original_id, reverses_record_id, note, actor_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (reverses_record_id) WHERE reverses_record_id IS NOT NULL DO NOTHING RETURNING ${columns}`,
      [
        this.scope.tenantId,
        target.appointmentItemId,
        target.staffId,
        target.branchId,
        target.baseAmount,
        target.appliedRate,
        target.rateSource,
        amount,
        target.payPeriod,
        target.originalId ?? target.id,
        reversesRecordId,
        reason,
        this.scope.userId,
      ],
    );
    if (!row) fail(409, 'COMMISSION_ADJUSTMENT_ALREADY_REVERSED', 'Khoản điều chỉnh đã được hoàn');
    return commissionDto(row);
  }
}
