import { createHash } from 'node:crypto';
import { fail } from '../domain/errors';
import type {
  AccessPort,
  Actor,
  InvoiceView,
  Page,
  PageRequest,
  PaymentStore,
  SessionContext,
  TransactionView,
} from './ports';

const COUNTER_ROLES: readonly string[] = ['BRANCH_MANAGER', 'RECEPTIONIST'];
const VN_OFFSET_MS = 7 * 3_600_000; // Asia/Ho_Chi_Minh has no DST.
const DAY_MS = 86_400_000;
const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SETTLE_OPERATION = 'settleInvoice';
const CREATED = 201;

/** BM/RC act only on their own branch (RBAC table: invoice/thu tiền = chi nhánh mình). */
function counterContext(actor: Actor, branchId: string): SessionContext {
  if (!COUNTER_ROLES.includes(actor.role) || !actor.tenantId || actor.branchId !== branchId)
    fail(403, 'FORBIDDEN', 'Bạn không có quyền với chi nhánh này');
  return {
    role: actor.role,
    tenantId: actor.tenantId,
    branchId,
    customerId: null,
    userId: actor.id,
  };
}

/** Start of a VN calendar day as a UTC instant; rejects impossible dates. */
function vnDayStart(value: string | undefined): number {
  const match = LOCAL_DATE.exec(value ?? '');
  if (!match) fail(400, 'VALIDATION_ERROR', 'Ngày phải có dạng YYYY-MM-DD');
  const [year, month, day] = match.slice(1).map(Number);
  const utc = Date.UTC(year, month - 1, day);
  const check = new Date(utc);
  // Date.UTC maps years 0..99 to 1900..1999, so the year must round-trip too.
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  )
    fail(400, 'VALIDATION_ERROR', 'Ngày không tồn tại');
  return utc - VN_OFFSET_MS;
}

export class PaymentService {
  constructor(
    private readonly store: PaymentStore,
    private readonly access: AccessPort,
  ) {}

  authenticate(authorization: string | undefined, requestId: string): Promise<Actor> {
    return this.access.authenticate(authorization, requestId);
  }

  async branchInvoices(
    actor: Actor,
    branchId: string,
    appointmentId: string | undefined,
    page: PageRequest,
  ): Promise<Page<InvoiceView>> {
    const context = counterContext(actor, branchId);
    const filter = appointmentId ? { branchId, appointmentId } : { branchId };
    return this.store.transaction(context, (tx) => tx.invoices(filter, page));
  }

  async invoiceDetail(actor: Actor, branchId: string, invoiceId: string): Promise<InvoiceView> {
    const context = counterContext(actor, branchId);
    const invoice = await this.store.transaction(context, (tx) => tx.invoice(branchId, invoiceId));
    return invoice ?? fail(404, 'NOT_FOUND', 'Không tìm thấy hóa đơn');
  }

  /** BR17: full one-shot CASH/CARD settlement; the amount always comes from the invoice. */
  async settle(
    actor: Actor,
    branchId: string,
    invoiceId: string,
    method: 'CASH' | 'CARD',
    key: string,
    requestId: string,
  ): Promise<TransactionView> {
    const context = counterContext(actor, branchId);
    if (actor.tenantStatus === 'SUSPENDED')
      fail(403, 'TENANT_SUSPENDED', 'Spa đang bị đình chỉ hoạt động');
    const hash = createHash('sha256')
      .update(JSON.stringify({ branchId, invoiceId, method }))
      .digest('hex');
    const request = { actorId: actor.id, operation: SETTLE_OPERATION, key, hash, status: CREATED };
    return this.store.transaction(context, (tx) =>
      tx.idempotent(request, async () => {
        const invoice = await tx.lockInvoice(branchId, invoiceId);
        if (!invoice) return fail(404, 'NOT_FOUND', 'Không tìm thấy hóa đơn');
        if (invoice.status === 'PAID')
          fail(409, 'INVOICE_ALREADY_PAID', 'Hóa đơn đã được thanh toán');
        const transaction = await tx.settle(invoice, method, actor.id, requestId);
        await tx.audit({
          actorId: actor.id,
          action: 'invoice.settled',
          entityId: invoice.id,
          before: { status: 'UNPAID' },
          after: {
            status: 'PAID',
            method,
            amount: transaction.amount,
            transactionId: transaction.id,
          },
          requestId,
        });
        return transaction;
      }),
    );
  }

  async myInvoices(actor: Actor, page: PageRequest): Promise<Page<InvoiceView>> {
    if (actor.role !== 'CUSTOMER' || !actor.customerId)
      fail(403, 'FORBIDDEN', 'Chỉ khách hàng xem được hóa đơn của mình');
    const customerId = actor.customerId;
    const context: SessionContext = {
      role: 'CUSTOMER',
      tenantId: null,
      branchId: null,
      customerId,
      userId: actor.id,
    };
    return this.store.transaction(context, (tx) => tx.invoices({ customerId }, page));
  }

  async transactions(
    actor: Actor,
    branchId: string,
    from: string | undefined,
    to: string | undefined,
    page: PageRequest,
  ): Promise<Page<TransactionView>> {
    const context = counterContext(actor, branchId);
    const start = vnDayStart(from);
    const lastDay = vnDayStart(to);
    if (start > lastDay) fail(400, 'VALIDATION_ERROR', 'Ngày bắt đầu phải trước ngày kết thúc');
    const range = { from: new Date(start), to: new Date(lastDay + DAY_MS) };
    return this.store.transaction(context, (tx) => tx.transactions(branchId, range, page));
  }
}
