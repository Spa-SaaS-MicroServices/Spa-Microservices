import type { Commission } from '../domain/commission';
import { fail, managers, notFound } from '../domain/scheduling';
import { requireBranchScope, scope, scopedMutation, type WriteRequest } from './scoped-mutations';
import type {
  Actor,
  CatalogPort,
  MutationTransaction,
  Page,
  PageInput,
  ScopedStore,
} from './scheduling-ports';

export interface CommissionPage extends PageInput {
  payPeriod: string;
}

export interface LedgerRecords {
  list(
    query: CommissionPage,
    filter: { branchId: string } | { userId: string },
  ): Promise<Page<Commission>>;
  find(branchId: string, recordId: string): Promise<Commission | null>;
  lockOriginal(originalId: string): Promise<void>;
  balance(branchId: string, originalId: string): Promise<number>;
  appendCorrection(
    target: Commission,
    amount: number,
    reason: string,
    reversesRecordId: string | null,
  ): Promise<Commission>;
}

interface CommissionTransaction extends MutationTransaction {
  commissions: LedgerRecords;
}

export type CommissionStore = ScopedStore<CommissionTransaction>;

export class CommissionService {
  constructor(
    private readonly store: CommissionStore,
    private readonly catalog: CatalogPort,
  ) {}

  async listBranch(actor: Actor, branchId: string, query: CommissionPage, requestId: string) {
    const context = scope(actor, managers);
    requireBranchScope(actor, branchId);
    await this.catalog.branch(context.tenantId, branchId, { requestId, token: actor.token });
    return this.store.transaction(context, (tx) => tx.commissions.list(query, { branchId }));
  }

  listMine(actor: Actor, query: CommissionPage) {
    const context = scope(actor, ['STAFF']);
    return this.store.transaction(context, (tx) =>
      tx.commissions.list(query, { userId: actor.id }),
    );
  }

  adjust(
    actor: Actor,
    branchId: string,
    recordId: string,
    input: { reduceBy: number; reason: string },
    meta: WriteRequest,
  ) {
    return scopedMutation(
      this.store,
      actor,
      'adjustCommission',
      201,
      { branchId, recordId, ...input },
      meta,
      async (tenantId, context) => {
        requireBranchScope(actor, branchId);
        await this.catalog.branch(tenantId, branchId, context);
        return async (tx) => {
          const original = await tx.commissions.find(branchId, recordId);
          if (!original || original.isAdjustment) return notFound();
          await tx.commissions.lockOriginal(original.id);
          const available = await tx.commissions.balance(branchId, original.id);
          if (input.reduceBy > available) {
            fail(409, 'COMMISSION_ADJUSTMENT_EXCEEDS', 'Khoản điều chỉnh vượt hoa hồng còn lại');
          }
          const entry = await tx.commissions.appendCorrection(
            original,
            -input.reduceBy,
            input.reason,
            null,
          );
          await tx.audit({
            action: 'commission.adjusted',
            entity: 'commission_record',
            entityId: entry.id,
            requestId: meta.requestId,
            reason: input.reason,
            before: { balance: available },
            after: {
              originalId: original.id,
              amount: entry.amount,
              balance: available + entry.amount,
            },
          });
          return entry;
        };
      },
    );
  }

  reverse(actor: Actor, branchId: string, recordId: string, reason: string, meta: WriteRequest) {
    return scopedMutation(
      this.store,
      actor,
      'reverseAdjustment',
      201,
      { branchId, recordId, reason },
      meta,
      async (tenantId, context) => {
        requireBranchScope(actor, branchId);
        await this.catalog.branch(tenantId, branchId, context);
        return async (tx) => {
          const deduction = await tx.commissions.find(branchId, recordId);
          if (!deduction?.originalId || deduction.reversesRecordId || deduction.amount >= 0)
            return notFound();
          await tx.commissions.lockOriginal(deduction.originalId);
          const entry = await tx.commissions.appendCorrection(
            deduction,
            -deduction.amount,
            reason,
            deduction.id,
          );
          await tx.audit({
            action: 'commission.reversed',
            entity: 'commission_record',
            entityId: entry.id,
            requestId: meta.requestId,
            reason,
            before: null,
            after: {
              originalId: entry.originalId,
              reversesRecordId: deduction.id,
              amount: entry.amount,
            },
          });
          return entry;
        };
      },
    );
  }
}
