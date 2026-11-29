import { fail, managers, notFound, type Role } from '../domain/scheduling';
import type {
  Actor,
  CallContext,
  Mutation,
  MutationTransaction,
  ScopedStore,
} from './scheduling-ports';

export interface WriteRequest {
  key: string;
  requestId: string;
}

export function scope(actor: Actor, allowed: readonly Role[]) {
  if (!allowed.includes(actor.role) || !actor.tenantId) {
    fail(403, 'FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này');
  }
  return { role: actor.role, tenantId: actor.tenantId, userId: actor.id };
}

export function homeBranch(actor: Actor) {
  if (actor.role === 'TENANT_OWNER') return null;
  return actor.branchId ?? notFound();
}

export function requireBranchScope(actor: Actor, branchId: string) {
  const home = homeBranch(actor);
  if (home && home !== branchId) notFound();
}

export async function scopedMutation<T, Tx extends MutationTransaction>(
  store: ScopedStore<Tx>,
  actor: Actor,
  operation: string,
  status: Mutation['status'],
  input: unknown,
  meta: WriteRequest,
  prepare: (tenantId: string, context: CallContext) => Promise<(tx: Tx) => Promise<T>>,
): Promise<T> {
  const context = scope(actor, managers);
  if (!actor.tenantStatus || !['ACTIVE', 'TRIAL', 'PAST_DUE'].includes(actor.tenantStatus)) {
    fail(403, 'TENANT_SUSPENDED', 'Spa đang tạm ngừng hoạt động');
  }
  const request: Mutation = {
    actorId: actor.id,
    operation,
    status,
    key: meta.key,
    input: { tenantId: context.tenantId, branchId: actor.branchId, input },
  };
  const previous = await store.transaction(context, (tx) => tx.replay<T>(request));
  if (previous) return previous.body;
  // Resolve remote context before taking local locks; the transaction checks replay again.
  const action = await prepare(context.tenantId, { requestId: meta.requestId, token: actor.token });
  return store.transaction(context, (tx) => tx.once(request, () => action(tx)));
}
