import { QueryFailedError, type DataSource, type EntityManager } from 'typeorm';
import { fail } from '../../domain/errors';
import {
  PAYMENT_CONSUMER,
  type ApplyCompletedResult,
  type AppointmentCompletedEvent,
  type DeadLetterEntry,
  type InvoiceDraft,
  type InvoiceLedger,
  type InvoiceView,
  type LockedInvoice,
  type Page,
  type PageRequest,
  type PaymentStore,
  type PaymentTransaction,
  type SessionContext,
  type TransactionView,
} from '../../application/ports';

/*
 * Every query runs inside a transaction whose RLS context is set with SET LOCAL
 * (set_config(..., true)); values are always bind parameters. Parameterized SQL is used
 * instead of TypeORM entities because all statements are RLS-scoped money/lock operations.
 */
type Row = Record<string, unknown>;
const UNIQUE_VIOLATION = '23505';
const IDEMPOTENCY_TTL_MS = 86_400_000;
const TYPE_MAX_LENGTH = 100;
const INVOICE_COLUMNS =
  'id, tenant_id, branch_id, appointment_id, customer_id, status, subtotal, tax_rate, ' +
  'tax_amount, total, amount_due, paid_at';
const TRANSACTION_COLUMNS =
  'id, invoice_id, tenant_id, branch_id, purpose, method, amount, status, created_at';

const text = (value: unknown): string => String(value);
const money = (value: unknown): number => Number(value);
const iso = (value: unknown): string => new Date(value as string | Date).toISOString();

async function setContext(manager: EntityManager, context: SessionContext): Promise<void> {
  await manager.query(
    `SELECT set_config('app.role', $1, true), set_config('app.tenant_id', $2, true),
            set_config('app.branch_id', $3, true), set_config('app.customer_id', $4, true),
            set_config('app.user_id', $5, true)`,
    [
      context.role,
      context.tenantId ?? '',
      context.branchId ?? '',
      context.customerId ?? '',
      context.userId ?? '',
    ],
  );
}

const workerContext = (tenantId: string | null): SessionContext => ({
  role: 'EVENT_WORKER',
  tenantId,
  branchId: null,
  customerId: null,
  userId: null,
});

function toTransaction(row: Row): TransactionView {
  return {
    id: text(row.id),
    invoiceId: text(row.invoice_id),
    tenantId: text(row.tenant_id),
    branchId: text(row.branch_id),
    purpose: 'INVOICE_SETTLEMENT',
    method: row.method === 'CARD' ? 'CARD' : 'CASH',
    amount: money(row.amount),
    status: 'SUCCESS',
    createdAt: iso(row.created_at),
  };
}

async function loadInvoices(manager: EntityManager, rows: Row[]): Promise<InvoiceView[]> {
  if (rows.length === 0) return [];
  const items: Row[] = await manager.query(
    `SELECT invoice_id, appointment_item_id, service_name, unit_price, line_total
       FROM invoice_item WHERE invoice_id = ANY($1::uuid[]) ORDER BY appointment_item_id`,
    [rows.map((row) => text(row.id))],
  );
  return rows.map((row) => ({
    id: text(row.id),
    tenantId: text(row.tenant_id),
    branchId: text(row.branch_id),
    appointmentId: text(row.appointment_id),
    customerId: text(row.customer_id),
    status: row.status === 'PAID' ? 'PAID' : 'UNPAID',
    items: items
      .filter((item) => item.invoice_id === row.id)
      .map((item) => ({
        appointmentItemId: text(item.appointment_item_id),
        serviceName: text(item.service_name),
        quantity: 1 as const,
        unitPrice: money(item.unit_price),
        lineTotal: money(item.line_total),
      })),
    subtotal: money(row.subtotal),
    taxRate: money(row.tax_rate),
    taxAmount: money(row.tax_amount),
    total: money(row.total),
    depositApplied: 0,
    amountDue: money(row.amount_due),
    paidAt: row.paid_at ? iso(row.paid_at) : null,
  }));
}

function sameSnapshot(existing: InvoiceView, draft: InvoiceDraft): boolean {
  const lines = (
    list: readonly { appointmentItemId: string; serviceName: string; unitPrice: number }[],
  ) =>
    JSON.stringify(
      [...list]
        .map((l) => [l.appointmentItemId, l.serviceName, l.unitPrice])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
  const a = draft.amounts;
  return (
    existing.branchId === draft.branchId &&
    existing.customerId === draft.customerId &&
    existing.subtotal === a.subtotal &&
    existing.taxRate === a.taxRate &&
    existing.taxAmount === a.taxAmount &&
    existing.total === a.total &&
    existing.amountDue === a.amountDue &&
    lines(existing.items) === lines(a.lines)
  );
}

/** jsonb cannot store U+0000; keep the evidence readable instead of losing the dead letter. */
const storableJson = (value: unknown): string =>
  JSON.stringify(value ?? null).replace(/\\u0000/g, '\\ufffd');

async function insertDeadLetter(manager: EntityManager, entry: DeadLetterEntry): Promise<void> {
  await manager.query(
    `INSERT INTO dead_letter (tenant_id, consumer, event_id, type, payload, error_code, attempts)
     VALUES ($1, $2, $3, left($4, ${TYPE_MAX_LENGTH}), $5::jsonb, $6, $7)
     ON CONFLICT (consumer, event_id) DO NOTHING`,
    [
      entry.tenantId,
      entry.consumer,
      entry.eventId,
      entry.type.replace(/\u0000/g, '�'),
      storableJson(entry.payload),
      entry.errorCode,
      entry.attempts,
    ],
  );
}

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof QueryFailedError &&
  (error as QueryFailedError & { code?: string }).code === UNIQUE_VIOLATION;

class PgTransaction implements PaymentTransaction {
  constructor(
    private readonly manager: EntityManager,
    private readonly context: SessionContext,
  ) {}

  async invoices(
    filter: { branchId?: string; customerId?: string; appointmentId?: string },
    page: PageRequest,
  ): Promise<Page<InvoiceView>> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    const columns = {
      branchId: 'branch_id',
      customerId: 'customer_id',
      appointmentId: 'appointment_id',
    } as const;
    for (const key of Object.keys(columns) as (keyof typeof columns)[]) {
      const value = filter[key];
      if (value === undefined) continue;
      params.push(value);
      conditions.push(`${columns[key]} = $${params.length}`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const [{ count }] = await this.manager.query(
      `SELECT count(*)::int AS count FROM invoice ${where}`,
      params,
    );
    const rows: Row[] = await this.manager.query(
      `SELECT ${INVOICE_COLUMNS} FROM invoice ${where} ORDER BY created_at, id
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, page.pageSize, (page.page - 1) * page.pageSize],
    );
    const items = await loadInvoices(this.manager, rows);
    return { items, page: page.page, pageSize: page.pageSize, total: count };
  }

  async invoice(branchId: string, invoiceId: string): Promise<InvoiceView | null> {
    const rows: Row[] = await this.manager.query(
      `SELECT ${INVOICE_COLUMNS} FROM invoice WHERE id = $1 AND branch_id = $2`,
      [invoiceId, branchId],
    );
    const [invoice] = await loadInvoices(this.manager, rows);
    return invoice ?? null;
  }

  async lockInvoice(branchId: string, invoiceId: string): Promise<LockedInvoice | null> {
    const select = `SELECT id, status, amount_due::text AS amount_due, customer_id
                      FROM invoice WHERE id = $1 AND branch_id = $2`;
    // FOR UPDATE only sees rows that pass the UPDATE policy (status = 'UNPAID').
    const [locked]: Row[] = await this.manager.query(`${select} FOR UPDATE`, [invoiceId, branchId]);
    const [row]: Row[] = locked
      ? [locked]
      : await this.manager.query(select, [invoiceId, branchId]);
    if (!row) return null;
    return {
      id: text(row.id),
      status: row.status === 'PAID' ? 'PAID' : 'UNPAID',
      amountDue: text(row.amount_due),
      customerId: text(row.customer_id),
    };
  }

  async settle(
    invoice: LockedInvoice,
    method: 'CASH' | 'CARD',
    actorId: string,
    requestId: string,
  ): Promise<TransactionView> {
    const [row]: Row[] = await this.manager.query(
      `INSERT INTO payment_transaction
         (tenant_id, invoice_id, branch_id, customer_id, method, amount, actor_id, request_id)
       VALUES ($1, $2, $3, $4, $5, $6::numeric, $7, $8) RETURNING ${TRANSACTION_COLUMNS}`,
      [
        this.context.tenantId,
        invoice.id,
        this.context.branchId,
        invoice.customerId,
        method,
        invoice.amountDue,
        actorId,
        requestId,
      ],
    );
    const result: unknown[] = await this.manager.query(
      `UPDATE invoice SET status = 'PAID', paid_at = now(), updated_at = now(),
              version = version + 1 WHERE id = $1 RETURNING id`,
      [invoice.id],
    );
    // TypeORM returns [rows, rowCount] for UPDATE; anything but one row aborts the settlement.
    const updated = Array.isArray(result[0]) ? (result[0] as unknown[]) : result;
    if (updated.length !== 1) throw new Error('Không cập nhật được trạng thái hóa đơn');
    return toTransaction(row);
  }

  async transactions(
    branchId: string,
    range: { from: Date; to: Date },
    page: PageRequest,
  ): Promise<Page<TransactionView>> {
    const params = [branchId, range.from, range.to];
    const where = 'WHERE branch_id = $1 AND created_at >= $2 AND created_at < $3';
    const [{ count }] = await this.manager.query(
      `SELECT count(*)::int AS count FROM payment_transaction ${where}`,
      params,
    );
    const rows: Row[] = await this.manager.query(
      `SELECT ${TRANSACTION_COLUMNS} FROM payment_transaction ${where}
        ORDER BY created_at, id LIMIT $4 OFFSET $5`,
      [...params, page.pageSize, (page.page - 1) * page.pageSize],
    );
    return {
      items: rows.map(toTransaction),
      page: page.page,
      pageSize: page.pageSize,
      total: count,
    };
  }

  async audit(entry: {
    actorId: string;
    action: string;
    entityId: string;
    before: unknown;
    after: unknown;
    requestId: string;
  }): Promise<void> {
    await this.manager.query(
      `INSERT INTO audit_log
         (tenant_id, actor_id, action, entity_type, entity_id, before_data, after_data, request_id)
       VALUES ($1, $2, $3, 'invoice', $4, $5::jsonb, $6::jsonb, $7)`,
      [
        this.context.tenantId,
        entry.actorId,
        entry.action,
        entry.entityId,
        JSON.stringify(entry.before),
        JSON.stringify(entry.after),
        entry.requestId,
      ],
    );
  }

  async idempotent<T>(
    request: { actorId: string; operation: string; key: string; hash: string; status: number },
    work: () => Promise<T>,
  ): Promise<T> {
    const identity = [request.actorId, request.operation, request.key];
    // Nonblocking advisory lock covers concurrent first use before a record is visible.
    const [lock] = await this.manager.query(
      'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired',
      [JSON.stringify(identity)],
    );
    if (!lock.acquired) fail(409, 'REQUEST_IN_PROGRESS', 'Yêu cầu đang được xử lý');
    const [record]: Row[] = await this.manager.query(
      `SELECT id, request_hash, state, response_body, expires_at FROM idempotency_record
        WHERE actor_id = $1 AND operation = $2 AND key = $3`,
      identity,
    );
    if (record && new Date(record.expires_at as string).getTime() > Date.now()) {
      if (record.request_hash !== request.hash)
        fail(409, 'IDEMPOTENCY_CONFLICT', 'Mã yêu cầu đã dùng cho nội dung khác');
      if (record.state !== 'DONE') fail(409, 'REQUEST_IN_PROGRESS', 'Yêu cầu đang được xử lý');
      return record.response_body as T;
    }
    const expiresAt = new Date(Date.now() + IDEMPOTENCY_TTL_MS);
    if (record) {
      await this.manager.query(
        `UPDATE idempotency_record SET request_hash = $2, state = 'PENDING', response_status = NULL,
                response_body = NULL, expires_at = $3 WHERE id = $1`,
        [record.id, request.hash, expiresAt],
      );
    } else {
      await this.manager.query(
        `INSERT INTO idempotency_record (actor_id, operation, key, request_hash, state, expires_at)
         VALUES ($1, $2, $3, $4, 'PENDING', $5)`,
        [...identity, request.hash, expiresAt],
      );
    }
    const result = await work();
    await this.manager.query(
      `UPDATE idempotency_record SET state = 'DONE', response_status = $4, response_body = $5::jsonb
        WHERE actor_id = $1 AND operation = $2 AND key = $3`,
      [...identity, request.status, JSON.stringify(result)],
    );
    return result;
  }
}

export class PgPaymentStore implements PaymentStore, InvoiceLedger {
  constructor(private readonly source: DataSource) {}

  transaction<T>(
    context: SessionContext,
    work: (tx: PaymentTransaction) => Promise<T>,
  ): Promise<T> {
    return this.source.transaction(async (manager) => {
      await setContext(manager, context);
      return work(new PgTransaction(manager, context));
    });
  }

  async applyCompletedEvent(
    event: AppointmentCompletedEvent,
    draft: InvoiceDraft,
    attempts: number,
  ): Promise<ApplyCompletedResult> {
    try {
      return await this.applyOnce(event, draft, attempts);
    } catch (error) {
      // Another event for the same appointment won the unique race: re-evaluate once.
      if (!isUniqueViolation(error)) throw error;
      return this.applyOnce(event, draft, attempts);
    }
  }

  async quarantine(entry: DeadLetterEntry): Promise<void> {
    await this.source.transaction(async (manager) => {
      await setContext(manager, workerContext(entry.tenantId));
      await insertDeadLetter(manager, entry);
    });
  }

  private applyOnce(
    event: AppointmentCompletedEvent,
    draft: InvoiceDraft,
    attempts: number,
  ): Promise<ApplyCompletedResult> {
    return this.source.transaction(async (manager) => {
      await setContext(manager, workerContext(draft.tenantId));
      const inbox: Row[] = await manager.query(
        `INSERT INTO inbox_event (tenant_id, event_id, consumer) VALUES ($1, $2, $3)
         ON CONFLICT (consumer, event_id) DO NOTHING RETURNING id`,
        [draft.tenantId, event.eventId, PAYMENT_CONSUMER],
      );
      if (inbox.length === 0) return 'DUPLICATE_EVENT';
      const existingRows: Row[] = await manager.query(
        `SELECT ${INVOICE_COLUMNS} FROM invoice WHERE tenant_id = $1 AND appointment_id = $2`,
        [draft.tenantId, draft.appointmentId],
      );
      const [existing] = await loadInvoices(manager, existingRows);
      if (existing && sameSnapshot(existing, draft)) return 'SAME_INVOICE';
      if (existing) {
        await insertDeadLetter(manager, {
          consumer: PAYMENT_CONSUMER,
          eventId: event.eventId,
          tenantId: draft.tenantId,
          type: event.type,
          payload: event,
          errorCode: 'INVOICE_CONFLICT',
          attempts,
        });
        return 'CONFLICT';
      }
      await this.insertInvoice(manager, draft);
      return 'APPLIED';
    });
  }

  private async insertInvoice(manager: EntityManager, draft: InvoiceDraft): Promise<void> {
    const a = draft.amounts;
    const [invoice]: Row[] = await manager.query(
      `INSERT INTO invoice (tenant_id, appointment_id, branch_id, customer_id, status, subtotal,
                            tax_rate, tax_amount, total, amount_due, paid_at, source_event_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, CASE WHEN $11::boolean THEN now() END, $12)
       RETURNING id`,
      [
        draft.tenantId,
        draft.appointmentId,
        draft.branchId,
        draft.customerId,
        a.settledOnCreate ? 'PAID' : 'UNPAID',
        a.subtotal,
        a.taxRate,
        a.taxAmount,
        a.total,
        a.amountDue,
        a.settledOnCreate,
        draft.sourceEventId,
      ],
    );
    for (const line of a.lines) {
      await manager.query(
        `INSERT INTO invoice_item (tenant_id, invoice_id, appointment_item_id, service_name,
                                   quantity, unit_price, line_total)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          draft.tenantId,
          invoice.id,
          line.appointmentItemId,
          line.serviceName,
          line.quantity,
          line.unitPrice,
          line.lineTotal,
        ],
      );
    }
  }
}
