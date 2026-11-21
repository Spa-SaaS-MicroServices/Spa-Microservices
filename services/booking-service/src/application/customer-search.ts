import { createHash } from 'node:crypto';
import { assertFullName, assertPhone, parseCustomerQuery } from '../domain/customer';
import { fail, invalid } from '../domain/errors';
import type { BookingDependencies, MutationMeta } from './booking-service';
import {
  OPERATIONAL_TENANT_STATUSES,
  type Actor,
  type CustomerSnapshot,
  type DbContext,
  type IdempotencyRequest,
  type Outcome,
  type Page,
} from './ports';

/** ADR14: quyền tra cứu chỉ trong branch của BM/RC; không cấp quyền đọc giao dịch ngoài scope. */
function counterContext(actor: Actor, branchId: string): DbContext {
  if (
    !['BRANCH_MANAGER', 'RECEPTIONIST'].includes(actor.role) ||
    !actor.tenantId ||
    actor.branchId !== branchId
  )
    fail(403, 'FORBIDDEN', 'Bạn không có quyền tra cứu khách tại chi nhánh này');
  if (!actor.tenant || actor.tenant.id !== actor.tenantId)
    fail(503, 'DEPENDENCY_UNAVAILABLE', 'Ngữ cảnh spa không hợp lệ');
  if (actor.tenant.status === 'SUSPENDED')
    fail(403, 'TENANT_SUSPENDED', 'Spa đang tạm ngừng hoạt động');
  if (!OPERATIONAL_TENANT_STATUSES.includes(actor.tenant.status))
    fail(403, 'FORBIDDEN', 'Spa chưa được phép hoạt động');
  return { tenantId: actor.tenantId, userId: actor.id, role: actor.role, customerId: null };
}

/** Whitelist ở application để fake/adapter mới cũng không vô tình lộ email hoặc healthNotes. */
function minimal(customer: CustomerSnapshot): CustomerSnapshot {
  return {
    id: customer.id,
    fullName: customer.fullName,
    phone: customer.phone,
    email: null,
  };
}

function pagination(page: number, pageSize: number): void {
  if (!Number.isSafeInteger(page) || page < 1) invalid('page', 'Trang phải là số nguyên từ 1');
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100)
    invalid('pageSize', 'Số khách mỗi trang phải từ 1 đến 100');
}

export class CustomerSearchService {
  constructor(private readonly deps: Pick<BookingDependencies, 'store' | 'identity'>) {}

  /** Tên chỉ local. Exact phone chỉ fallback identity khi TOÀN BỘ local result rỗng. */
  async search(
    actor: Actor,
    branchId: string,
    input: { readonly q: string; readonly page: number; readonly pageSize: number },
    requestId: string,
  ): Promise<Page<CustomerSnapshot>> {
    const context = counterContext(actor, branchId);
    pagination(input.page, input.pageSize);
    if (typeof input.q !== 'string' || input.q.trim().length < 2)
      invalid('q', 'Nhập ít nhất 2 ký tự để tìm khách');
    const query = parseCustomerQuery(input.q);
    const local = await this.deps.store.searchBranchCustomers(context, {
      branchId,
      query,
      page: input.page,
      pageSize: input.pageSize,
    });
    const result =
      query.kind === 'PHONE' && local.total === 0
        ? await this.deps.identity.searchCustomers(
            {
              tenantId: context.tenantId,
              branchId,
              phone: query.phone,
              page: input.page,
              pageSize: input.pageSize,
            },
            { requestId, bearerToken: actor.bearerToken },
          )
        : local;
    return { ...result, items: result.items.map(minimal) };
  }

  /**
   * Walk-in luôn tạo profile mới, không tìm/reuse bằng phone. Remote identity idempotent trước
   * local TX; nếu process dừng giữa hai bước, cùng key remote trả lại đúng profile đã tạo.
   */
  async createWalkIn<R>(
    actor: Actor,
    branchId: string,
    input: { readonly fullName: string; readonly phone: string },
    meta: MutationMeta,
    present: (customer: CustomerSnapshot) => R,
  ): Promise<Outcome<R>> {
    const context = counterContext(actor, branchId);
    const fullName = assertFullName(input.fullName);
    const phone = assertPhone(input.phone);
    const operation = 'walkInCustomer';
    const request: IdempotencyRequest = {
      actorId: actor.id,
      operation,
      key: meta.key,
      hash: createHash('sha256')
        .update(JSON.stringify({ operation, branchId, fullName, phone }))
        .digest('hex'),
    };
    const stored = await this.deps.store.storedOutcome(request);
    if (stored) return stored as Outcome<R>;
    // Scope key by operation/branch/actor, never body: changed body must conflict at identity
    // too when a crash prevented the local idempotency record from being committed.
    const remoteKey = createHash('sha256')
      .update(JSON.stringify({ actorId: actor.id, operation, branchId, key: meta.key }))
      .digest('hex');
    const customer = minimal(
      await this.deps.identity.createWalkIn({ fullName, phone }, remoteKey, {
        requestId: meta.requestId,
        bearerToken: actor.bearerToken,
      }),
    );
    return this.deps.store.transaction(context, (tx) =>
      tx.idempotent(request, async () => ({ status: 201, body: present(customer) })),
    );
  }
}
