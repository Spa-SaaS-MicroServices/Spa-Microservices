import type { DataSource, EntityManager } from 'typeorm';
import { REMINDER_TEMPLATES, type PlannedEmail } from '../../domain/email-plan';
import {
  NOTIFICATION_CONSUMER,
  type AppointmentEvent,
  type ClaimedEmail,
  type DeadLetterEntry,
  type EmailTemplate,
  type LogScope,
  type MailSendResult,
  type NotificationStore,
  type NotificationView,
  type Page,
} from '../../application/ports';

/*
 * Parameterized SQL inside transactions whose RLS context is set with SET LOCAL
 * (set_config(..., true)). attempt_no in notification_log is the per-request sequence of
 * log entries: sends use the claimed attempt, skips use attempts + 1.
 */
type Row = Record<string, unknown>;
type Context = { role: string; tenantId: string | null; branchId: string | null };
const TYPE_MAX_LENGTH = 100;
const ERROR_CODE_MAX = 80;
const MAX_SEND_ATTEMPTS = 5;
const RETRY_BASE_MS = 60_000;

const text = (value: unknown): string => String(value);
const time = (value: unknown): Date => new Date(value as string | Date);
const code = (value: string): string => value.slice(0, ERROR_CODE_MAX);
/** TypeORM returns rows for INSERT/SELECT but [rows, rowCount] for UPDATE/DELETE. */
const rowsOf = (result: unknown): Row[] =>
  Array.isArray(result) && Array.isArray(result[0]) ? (result[0] as Row[]) : (result as Row[]);
/** jsonb cannot store U+0000; keep the evidence readable instead of losing the dead letter. */
const storableJson = (value: unknown): string =>
  JSON.stringify(value ?? null).replace(/\\u0000/g, '\\ufffd');
const worker = (tenantId: string | null): Context => ({
  role: 'EVENT_WORKER',
  tenantId,
  branchId: null,
});

async function setContext(manager: EntityManager, context: Context): Promise<void> {
  await manager.query(
    `SELECT set_config('app.role', $1, true), set_config('app.tenant_id', $2, true),
            set_config('app.branch_id', $3, true)`,
    [context.role, context.tenantId ?? '', context.branchId ?? ''],
  );
}

async function insertLog(
  manager: EntityManager,
  entry: {
    tenantId: string;
    requestId: string;
    branchId: string;
    status: 'SENT' | 'FAILED' | 'SKIPPED' | 'UNKNOWN';
    attemptNo: number;
    errorCode: string | null;
    sent: boolean;
  },
): Promise<void> {
  await manager.query(
    `INSERT INTO notification_log
       (tenant_id, email_request_id, branch_id, status, attempt_no, error_code, sent_at)
     VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $7::boolean THEN now() END)
     ON CONFLICT (tenant_id, email_request_id, attempt_no) DO NOTHING`,
    [
      entry.tenantId,
      entry.requestId,
      entry.branchId,
      entry.status,
      entry.attemptNo,
      entry.errorCode ? code(entry.errorCode) : null,
      entry.sent,
    ],
  );
}

function toView(row: Row): NotificationView {
  const state = text(row.state);
  return {
    id: text(row.id),
    tenantId: text(row.tenant_id),
    appointmentId: row.appointment_id ? text(row.appointment_id) : null,
    recipient: row.recipient ? text(row.recipient) : null,
    template: text(row.template) as EmailTemplate,
    // SENDING is an internal lease state; the contract shows it as QUEUED.
    status: (state === 'SENDING' ? 'QUEUED' : state) as NotificationView['status'],
    attempts: Number(row.attempts),
    lastError: row.last_error ? text(row.last_error) : null,
    createdAt: time(row.created_at).toISOString(),
  };
}

export class PgNotificationStore implements NotificationStore {
  constructor(private readonly source: DataSource) {}

  applyAppointmentEvent(
    event: AppointmentEvent,
    plan: readonly PlannedEmail[],
  ): Promise<'APPLIED' | 'DUPLICATE' | 'STALE'> {
    const a = event.payload.appointment;
    return this.source.transaction(async (manager) => {
      await setContext(manager, worker(event.tenantId));
      const inbox: Row[] = await manager.query(
        `INSERT INTO inbox_event (tenant_id, event_id, consumer) VALUES ($1, $2, $3)
         ON CONFLICT (consumer, event_id) DO NOTHING RETURNING id`,
        [event.tenantId, event.eventId, NOTIFICATION_CONSUMER],
      );
      if (inbox.length === 0) return 'DUPLICATE';
      // Latest aggregateVersion wins; the row lock also serializes concurrent events.
      const projected: Row[] = await manager.query(
        `INSERT INTO appointment_projection (tenant_id, appointment_id, branch_id, customer_id,
           schedule_version, status, start_at, recipient, customer_name, code)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (tenant_id, appointment_id) DO UPDATE SET
           branch_id = EXCLUDED.branch_id, customer_id = EXCLUDED.customer_id,
           schedule_version = EXCLUDED.schedule_version, status = EXCLUDED.status,
           start_at = EXCLUDED.start_at, recipient = EXCLUDED.recipient,
           customer_name = EXCLUDED.customer_name, code = EXCLUDED.code,
           updated_at = now(), version = appointment_projection.version + 1
         WHERE appointment_projection.schedule_version < EXCLUDED.schedule_version
         RETURNING id`,
        [
          event.tenantId,
          a.id,
          a.branchId,
          a.customerId,
          a.version,
          a.status,
          a.startAt,
          a.customerEmail,
          a.customerName,
          a.code,
        ],
      );
      if (projected.length === 0) return 'STALE';
      await this.supersedeReminders(manager, event.tenantId, a.id, a.version);
      for (const mail of plan) await this.insertPlanned(manager, event, mail);
      return 'APPLIED';
    });
  }

  async quarantine(entry: DeadLetterEntry): Promise<void> {
    await this.source.transaction(async (manager) => {
      await setContext(manager, worker(entry.tenantId));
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
          code(entry.errorCode),
          entry.attempts,
        ],
      );
    });
  }

  dueRequests(now: Date, limit: number): Promise<{ id: string; tenantId: string }[]> {
    return this.source.transaction(async (manager) => {
      await setContext(manager, { role: 'EMAIL_DISPATCHER', tenantId: null, branchId: null });
      const rows: Row[] = await manager.query(
        `SELECT id, tenant_id FROM email_request
          WHERE (state = 'QUEUED' AND due_at <= $1 AND (lease_until IS NULL OR lease_until <= $1))
             OR (state = 'SENDING' AND lease_until <= $1)
          ORDER BY due_at LIMIT $2`,
        [now, limit],
      );
      return rows.map((row) => ({ id: text(row.id), tenantId: text(row.tenant_id) }));
    });
  }

  claim(tenantId: string, id: string, now: Date, leaseMs: number): Promise<ClaimedEmail | null> {
    return this.source.transaction(async (manager) => {
      await setContext(manager, worker(tenantId));
      const [row]: Row[] = await manager.query(
        `SELECT id, branch_id, appointment_id, schedule_version, recipient, template, due_at,
                state, attempts, lease_until
           FROM email_request WHERE id = $1 FOR UPDATE SKIP LOCKED`,
        [id],
      );
      if (!row) return null;
      const attempts = Number(row.attempts);
      const leaseActive = row.lease_until !== null && time(row.lease_until) > now;
      if (row.state === 'SENDING') {
        if (!leaseActive) await this.expireLease(manager, tenantId, row, attempts);
        return null;
      }
      if (row.state !== 'QUEUED' || time(row.due_at) > now || leaseActive) return null;
      const [projection]: Row[] = await manager.query(
        `SELECT schedule_version, status, customer_name, code, start_at FROM appointment_projection
          WHERE tenant_id = $1 AND appointment_id = $2`,
        [tenantId, row.appointment_id],
      );
      const template = text(row.template) as EmailTemplate;
      const stale =
        !projection ||
        (REMINDER_TEMPLATES.includes(template) &&
          (Number(projection.schedule_version) > Number(row.schedule_version) ||
            projection.status !== 'CONFIRMED'));
      if (stale) {
        await this.skip(manager, tenantId, row, attempts + 1, 'SUPERSEDED');
        return null;
      }
      // After an outage a reminder may become due only after the appointment started (BR18).
      if (REMINDER_TEMPLATES.includes(template) && time(projection.start_at) <= now) {
        await this.skip(manager, tenantId, row, attempts + 1, 'EXPIRED');
        return null;
      }
      // Defensive: QUEUED implies a recipient (DB CHECK), never send to "null".
      if (row.recipient === null) {
        await this.skip(manager, tenantId, row, attempts + 1, 'NO_RECIPIENT');
        return null;
      }
      await manager.query(
        `UPDATE email_request SET state = 'SENDING', attempts = attempts + 1, lease_until = $2,
                updated_at = now(), version = version + 1 WHERE id = $1`,
        [id, new Date(now.getTime() + leaseMs)],
      );
      return {
        id,
        tenantId,
        template,
        recipient: text(row.recipient),
        attempt: attempts + 1,
        data: {
          customerName: text(projection.customer_name),
          code: text(projection.code),
          startAt: time(projection.start_at),
        },
      };
    });
  }

  complete(email: ClaimedEmail, result: MailSendResult, now: Date): Promise<void> {
    return this.source.transaction(async (manager) => {
      await setContext(manager, worker(email.tenantId));
      // SMTP 5xx is a permanent refusal (e.g. 550 no mailbox): fail at once, do not retry.
      const permanent = result.kind === 'REJECTED' && /^SMTP_5\d\d$/.test(result.errorCode);
      const retry = result.kind === 'REJECTED' && !permanent && email.attempt < MAX_SEND_ATTEMPTS;
      const state = result.kind === 'ACCEPTED' ? 'SENT' : retry ? 'QUEUED' : 'FAILED';
      const lease = retry
        ? new Date(now.getTime() + RETRY_BASE_MS * 2 ** (email.attempt - 1))
        : null;
      const lastError = result.kind === 'ACCEPTED' ? null : code(result.errorCode);
      // Only the holder of the SENDING lease may record a result.
      const updated = rowsOf(
        await manager.query(
          `UPDATE email_request SET state = $2, lease_until = $3, last_error = $4,
                  updated_at = now(), version = version + 1
            WHERE id = $1 AND state = 'SENDING' AND attempts = $5 RETURNING branch_id`,
          [email.id, state, lease, lastError, email.attempt],
        ),
      );
      if (updated.length === 0) return;
      await insertLog(manager, {
        tenantId: email.tenantId,
        requestId: email.id,
        branchId: text(updated[0].branch_id),
        status:
          result.kind === 'ACCEPTED' ? 'SENT' : result.kind === 'UNKNOWN' ? 'UNKNOWN' : 'FAILED',
        attemptNo: email.attempt,
        errorCode: result.kind === 'ACCEPTED' ? (result.note ?? null) : result.errorCode,
        sent: result.kind === 'ACCEPTED',
      });
    });
  }

  logs(
    scope: LogScope,
    filter: { branchId?: string; appointmentId?: string },
    page: { page: number; pageSize: number },
  ): Promise<Page<NotificationView>> {
    return this.source.transaction(async (manager) => {
      await setContext(manager, scope);
      const conditions: string[] = [];
      const params: unknown[] = [];
      const add = (column: string, value: string | null | undefined) => {
        if (!value) return;
        params.push(value);
        conditions.push(`${column} = $${params.length}`);
      };
      add('tenant_id', scope.tenantId);
      add('branch_id', scope.branchId ?? filter.branchId);
      add('appointment_id', filter.appointmentId);
      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      const [{ count }] = await manager.query(
        `SELECT count(*)::int AS count FROM email_request ${where}`,
        params,
      );
      const rows: Row[] = await manager.query(
        `SELECT id, tenant_id, appointment_id, recipient, template, state, attempts, last_error,
                created_at FROM email_request ${where} ORDER BY created_at, id
          LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, page.pageSize, (page.page - 1) * page.pageSize],
      );
      return { items: rows.map(toView), page: page.page, pageSize: page.pageSize, total: count };
    });
  }

  private async supersedeReminders(
    manager: EntityManager,
    tenantId: string,
    appointmentId: string,
    version: number,
  ): Promise<void> {
    const rows = rowsOf(
      await manager.query(
        `UPDATE email_request SET state = 'SKIPPED', last_error = 'SUPERSEDED', updated_at = now(),
                version = version + 1
          WHERE tenant_id = $1 AND appointment_id = $2 AND state = 'QUEUED'
            AND template = ANY($3::text[]) AND schedule_version < $4
          RETURNING id, branch_id, attempts`,
        [tenantId, appointmentId, REMINDER_TEMPLATES, version],
      ),
    );
    for (const row of rows) {
      await insertLog(manager, {
        tenantId,
        requestId: text(row.id),
        branchId: text(row.branch_id),
        status: 'SKIPPED',
        attemptNo: Number(row.attempts) + 1,
        errorCode: 'SUPERSEDED',
        sent: false,
      });
    }
  }

  private async insertPlanned(
    manager: EntityManager,
    event: AppointmentEvent,
    mail: PlannedEmail,
  ): Promise<void> {
    const a = event.payload.appointment;
    const inserted: Row[] = await manager.query(
      `INSERT INTO email_request (tenant_id, appointment_id, branch_id, schedule_version,
                                  recipient, template, due_at, state, last_error)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (tenant_id, appointment_id, schedule_version, template) DO NOTHING
       RETURNING id`,
      [
        event.tenantId,
        a.id,
        a.branchId,
        mail.scheduleVersion,
        mail.recipient,
        mail.template,
        mail.dueAt,
        mail.state,
        mail.state === 'SKIPPED' ? 'NO_RECIPIENT' : null,
      ],
    );
    if (inserted.length === 0 || mail.state !== 'SKIPPED') return;
    await insertLog(manager, {
      tenantId: event.tenantId,
      requestId: text(inserted[0].id),
      branchId: a.branchId,
      status: 'SKIPPED',
      attemptNo: 1,
      errorCode: 'NO_RECIPIENT',
      sent: false,
    });
  }

  private async expireLease(
    manager: EntityManager,
    tenantId: string,
    row: Row,
    attempts: number,
  ): Promise<void> {
    // The send may or may not have reached the provider: never resend automatically.
    await manager.query(
      `UPDATE email_request SET state = 'FAILED', last_error = 'LEASE_EXPIRED', lease_until = NULL,
              updated_at = now(), version = version + 1 WHERE id = $1`,
      [row.id],
    );
    await insertLog(manager, {
      tenantId,
      requestId: text(row.id),
      branchId: text(row.branch_id),
      status: 'UNKNOWN',
      attemptNo: attempts,
      errorCode: 'LEASE_EXPIRED',
      sent: false,
    });
  }

  private async skip(
    manager: EntityManager,
    tenantId: string,
    row: Row,
    attemptNo: number,
    reason: string,
  ): Promise<void> {
    await manager.query(
      `UPDATE email_request SET state = 'SKIPPED', last_error = $2, lease_until = NULL,
              updated_at = now(), version = version + 1 WHERE id = $1`,
      [row.id, reason],
    );
    await insertLog(manager, {
      tenantId,
      requestId: text(row.id),
      branchId: text(row.branch_id),
      status: 'SKIPPED',
      attemptNo,
      errorCode: reason,
      sent: false,
    });
  }
}
