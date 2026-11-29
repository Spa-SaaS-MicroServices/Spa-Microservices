import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import { Transaction } from './identity-store';
import { fail, type User } from '../../domain/identity';
import type { AdminStore, AdminTransaction } from '../../application/admin-ports';
import type {
  AdminTenant,
  AdminOwner,
  AdminAudit,
  AdminQuery,
  AdminPage,
  Plan,
  PlanInput,
  ApplicationInput,
  LegalInput,
  StoredDocument,
  Subscription,
  StaffAccount,
} from '../../domain/platform-admin';
type Row = Record<string, any>;
const iso = (x: any) => new Date(x).toISOString();
const planDto = (r: Row): Plan => ({
  id: r.id,
  name: r.name,
  description: r.description,
  price: Number(r.price),
  periodDays: r.period_days,
  maxBranches: r.max_branches,
  maxStaff: r.max_staff,
  isActive: r.is_active,
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
});
const subDto = (r: Row): Subscription => ({
  id: r.id,
  tenantId: r.tenant_id,
  planId: r.plan_id,
  planName: r.plan_name,
  price: Number(r.price),
  periodDays: r.period_days,
  maxBranches: r.max_branches,
  maxStaff: r.max_staff,
  startAt: iso(r.start_at),
  endAt: iso(r.end_at),
  activatedAt: iso(r.activated_at),
  activatedBy: r.activated_by,
});
const ownerDto = (r: Row): AdminOwner => ({
  id: r.id,
  email: r.email,
  tenantId: r.tenant_id,
  tenantName: r.tenant_name,
  isActive: r.is_active,
  createdAt: iso(r.created_at),
});
const staffDto = (r: Row): StaffAccount => ({
  ...ownerDto(r),
  role: r.role,
  branchId: r.branch_id,
});
function page<T>(items: T[], total: number, q: AdminQuery): AdminPage<T> {
  return { items, total, page: q.page, pageSize: q.pageSize };
}
async function context(db: EntityManager, actor: User, tenantId = actor.tenantId) {
  await db.query(
    `SELECT set_config('app.user_id',$1,true),set_config('app.role',$2,true),set_config('app.tenant_id',$3,true)`,
    [actor.id, actor.role, tenantId ?? ''],
  );
}
class AdminTx extends Transaction implements AdminTransaction {
  constructor(private readonly db: EntityManager) {
    super(db);
  }
  async tenant(id: string, lock = false): Promise<AdminTenant | null> {
    const [t] = await this.db.query(
      `SELECT * FROM tenant WHERE id=$1 ${lock ? 'FOR UPDATE' : ''}`,
      [id],
    );
    if (!t) return null;
    const [[legal], [sub], [count]] = await Promise.all([
      this.db.query('SELECT * FROM tenant_legal_profile WHERE tenant_id=$1', [id]),
      this.db.query(
        'SELECT * FROM tenant_subscription WHERE tenant_id=$1 ORDER BY end_at DESC,id DESC LIMIT 1',
        [id],
      ),
      this.db.query(
        "SELECT count(*)::int AS n FROM users WHERE tenant_id=$1 AND role='TENANT_OWNER'",
        [id],
      ),
    ]);
    const expired =
      sub &&
      Date.parse(iso(sub.end_at)) <= Date.now() &&
      ['ACTIVE', 'TRIAL', 'PAST_DUE'].includes(t.status);
    return {
      id: t.id,
      name: t.name,
      subdomain: t.subdomain,
      status: expired ? 'SUSPENDED' : t.status,
      taxRate: Number(t.tax_rate),
      cancelWindowHours: t.cancel_window_hours,
      createdAt: iso(t.created_at),
      updatedAt: iso(t.updated_at),
      ownerCount: count.n,
      suspensionReason: expired ? 'EXPIRED' : t.suspension_reason,
      reviewPending: legal?.review_pending ?? false,
      legal: legal
        ? {
            legalName: legal.legal_name,
            taxCode: legal.tax_code,
            address: legal.address,
            representativeName: legal.representative_name,
            representativeTitle: legal.representative_title,
            representativePhone: legal.representative_phone,
            planId: legal.requested_plan_id,
            documentType: legal.document_type,
            documentSize: legal.document_size,
            verifiedAt: legal.verified_at ? iso(legal.verified_at) : null,
            verifiedBy: legal.verified_by,
          }
        : null,
      subscription: sub ? subDto(sub) : null,
    };
  }
  async overview() {
    const [r] = await this.db.query(
      `SELECT (SELECT count(*)::int FROM tenant) AS tenants,(SELECT count(*)::int FROM tenant WHERE status='PENDING') AS pending,(SELECT count(*)::int FROM tenant WHERE status IN ('ACTIVE','TRIAL','PAST_DUE') AND NOT EXISTS(SELECT 1 FROM tenant_subscription s WHERE s.tenant_id=tenant.id) OR status IN ('ACTIVE','TRIAL','PAST_DUE') AND EXISTS(SELECT 1 FROM tenant_subscription s WHERE s.tenant_id=tenant.id AND end_at>clock_timestamp())) AS active,(SELECT count(*)::int FROM tenant WHERE status='SUSPENDED') AS suspended,(SELECT count(*)::int FROM users WHERE role='TENANT_OWNER') AS owners,(SELECT count(*)::int FROM users WHERE role='TENANT_OWNER' AND NOT is_active) AS disabled,(SELECT count(*)::int FROM platform_plan WHERE is_active) AS plans,(SELECT count(*)::int FROM tenant_legal_profile WHERE review_pending) AS reviews`,
    );
    return {
      tenants: r.tenants,
      pendingTenants: r.pending,
      activeTenants: r.active,
      suspendedTenants: r.suspended,
      owners: r.owners,
      disabledOwners: r.disabled,
      activePlans: r.plans,
      pendingReviews: r.reviews,
    };
  }
  async listTenants(q: AdminQuery) {
    const params = [q.q ? `%${q.q}%` : null, q.status ?? null];
    const where = `($1::text IS NULL OR name ILIKE $1 OR subdomain ILIKE $1) AND ($2::text IS NULL OR status=$2)`;
    const rows = await this.db.query(
      `SELECT id FROM tenant WHERE ${where} ORDER BY created_at,id LIMIT $3 OFFSET $4`,
      [...params, q.pageSize, (q.page - 1) * q.pageSize],
    );
    const [n] = await this.db.query(`SELECT count(*)::int AS n FROM tenant WHERE ${where}`, params);
    return page(
      (await Promise.all(rows.map((r: Row) => this.tenant(r.id)))) as AdminTenant[],
      n.n,
      q,
    );
  }
  async owners(q: AdminQuery) {
    const params = [q.q ? `%${q.q}%` : null, q.tenantId ?? null, q.isActive ?? null];
    const where = `u.role='TENANT_OWNER' AND ($1::text IS NULL OR u.email ILIKE $1 OR t.name ILIKE $1) AND ($2::uuid IS NULL OR u.tenant_id=$2) AND ($3::boolean IS NULL OR u.is_active=$3)`;
    const rows = await this.db.query(
      `SELECT u.*,t.name tenant_name FROM users u JOIN tenant t ON t.id=u.tenant_id WHERE ${where} ORDER BY u.created_at,u.id LIMIT $4 OFFSET $5`,
      [...params, q.pageSize, (q.page - 1) * q.pageSize],
    );
    const [n] = await this.db.query(
      `SELECT count(*)::int n FROM users u JOIN tenant t ON t.id=u.tenant_id WHERE ${where}`,
      params,
    );
    return page<AdminOwner>(rows.map(ownerDto), n.n, q);
  }
  async owner(id: string, lock = false) {
    if (lock)
      await this.db.query("SELECT id FROM users WHERE id=$1 AND role='TENANT_OWNER' FOR UPDATE", [
        id,
      ]);
    const [r] = await this.db.query(
      "SELECT u.*,t.name tenant_name FROM users u JOIN tenant t ON t.id=u.tenant_id WHERE u.id=$1 AND u.role='TENANT_OWNER'",
      [id],
    );
    return r ? ownerDto(r) : null;
  }
  async revokeOwnerSessions(id: string) {
    await this.db.query(
      'UPDATE users SET token_version=token_version+1,updated_at=clock_timestamp(),version=version+1 WHERE id=$1',
      [id],
    );
    await this.db.query(
      'UPDATE refresh_token SET revoked_at=COALESCE(revoked_at,clock_timestamp()) WHERE user_id=$1',
      [id],
    );
  }
  async setOwnerActive(id: string, active: boolean) {
    await this.db.query(
      "UPDATE users SET is_active=$2,updated_at=clock_timestamp(),version=version+1 WHERE id=$1 AND role='TENANT_OWNER'",
      [id, active],
    );
    await this.revokeOwnerSessions(id);
    return (await this.owner(id))!;
  }
  async createOwner(tenantId: string, email: string, passwordHash: string) {
    const [r] = await this.db.query(
      "INSERT INTO users(email,password_hash,role,tenant_id) VALUES($1,$2,'TENANT_OWNER',$3) RETURNING id",
      [email, passwordHash, tenantId],
    );
    return (await this.owner(r.id))!;
  }
  async plans(q: AdminQuery, publicOnly = false) {
    const p = [q.q ? `%${q.q}%` : null, publicOnly ? true : (q.isActive ?? null)];
    const where = `($1::text IS NULL OR name ILIKE $1) AND ($2::boolean IS NULL OR is_active=$2)`;
    const rows = await this.db.query(
      `SELECT * FROM platform_plan WHERE ${where} ORDER BY created_at,id LIMIT $3 OFFSET $4`,
      [...p, q.pageSize, (q.page - 1) * q.pageSize],
    );
    const [n] = await this.db.query(`SELECT count(*)::int n FROM platform_plan WHERE ${where}`, p);
    return page<Plan>(rows.map(planDto), n.n, q);
  }
  async plan(id: string, lock = false) {
    const [r] = await this.db.query(
      `SELECT * FROM platform_plan WHERE id=$1 ${lock ? 'FOR UPDATE' : ''}`,
      [id],
    );
    return r ? planDto(r) : null;
  }
  async savePlan(id: string | null, input: PlanInput) {
    const p = [
      input.name.trim(),
      input.description.trim(),
      input.price,
      input.periodDays,
      input.maxBranches,
      input.maxStaff,
      input.isActive,
    ];
    const [r] = id
      ? await this.db.query(
          'WITH updated AS (UPDATE platform_plan SET name=$1,description=$2,price=$3,period_days=$4,max_branches=$5,max_staff=$6,is_active=$7,updated_at=clock_timestamp() WHERE id=$8 RETURNING *) SELECT * FROM updated',
          [...p, id],
        )
      : await this.db.query(
          'INSERT INTO platform_plan(name,description,price,period_days,max_branches,max_staff,is_active) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',
          p,
        );
    if (!r) fail(404, 'NOT_FOUND', 'Không tìm thấy gói');
    return planDto(r);
  }
  async createApplication(
    actor: User,
    input: Omit<ApplicationInput, 'password'> & { passwordHash: string },
    doc: StoredDocument,
  ) {
    await this.db.query("INSERT INTO tenant(id,name,subdomain,status) VALUES($1,$2,$3,'PENDING')", [
      actor.tenantId,
      input.name.trim(),
      input.subdomain,
    ]);
    await this.db.query(
      "INSERT INTO users(id,email,password_hash,role,tenant_id) VALUES($1,$2,$3,'TENANT_OWNER',$4)",
      [actor.id, input.email, input.passwordHash, actor.tenantId],
    );
    await this.writeLegal(actor.tenantId!, input, doc);
    return (await this.tenant(actor.tenantId!))!;
  }
  private async writeLegal(tenantId: string, i: LegalInput, d: StoredDocument) {
    await this.db.query(
      `INSERT INTO tenant_legal_profile(tenant_id,legal_name,tax_code,address,representative_name,representative_title,representative_phone,requested_plan_id,document_key,document_type,document_size,document_sha256)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(tenant_id) DO UPDATE SET legal_name=$2,tax_code=$3,address=$4,representative_name=$5,representative_title=$6,representative_phone=$7,requested_plan_id=$8,document_key=$9,document_type=$10,document_size=$11,document_sha256=$12,verified_at=NULL,verified_by=NULL,review_pending=true,updated_at=clock_timestamp()`,
      [
        tenantId,
        i.legalName,
        i.taxCode,
        i.address,
        i.representativeName,
        i.representativeTitle,
        i.representativePhone,
        i.planId,
        d.key,
        d.mimeType,
        d.size,
        d.sha256,
      ],
    );
  }
  async updateApplication(actor: User, i: LegalInput, d: StoredDocument) {
    const before = await this.tenant(actor.tenantId!, true);
    if (!before) fail(404, 'NOT_FOUND', 'Không tìm thấy spa');
    await this.writeLegal(actor.tenantId!, i, d);
    if (before.status === 'REJECTED')
      await this.db.query(
        "UPDATE tenant SET status='PENDING',updated_at=clock_timestamp() WHERE id=$1",
        [actor.tenantId],
      );
    return (await this.tenant(actor.tenantId!))!;
  }
  async document(tenantId: string) {
    const [r] = await this.db.query(
      'SELECT document_key,document_type,document_size,document_sha256 FROM tenant_legal_profile WHERE tenant_id=$1',
      [tenantId],
    );
    return r
      ? {
          key: r.document_key,
          mimeType: r.document_type,
          size: r.document_size,
          sha256: r.document_sha256,
        }
      : null;
  }
  async tenantAction(
    id: string,
    action: 'approve' | 'reject' | 'suspend' | 'resume',
    actorId: string,
  ) {
    const t = (await this.tenant(id, true))!;
    if (action === 'approve') {
      // Re-review verifies legal details without granting a new term or changing its plan.
      const p = !t.subscription ? await this.plan(t.legal!.planId, true) : null;
      if (!t.subscription && !p?.isActive)
        fail(409, 'PLAN_INACTIVE', 'Gói đã ngừng nhận đăng ký, vui lòng chọn gói khác');
      await this.db.query(
        'UPDATE tenant_legal_profile SET verified_at=clock_timestamp(),verified_by=$2,review_pending=false WHERE tenant_id=$1',
        [id, actorId],
      );
      if (!t.subscription) {
        await this.renew(t, p!, actorId);
      }
      await this.db.query(
        "UPDATE tenant SET status=CASE WHEN suspension_reason='ADMIN' THEN status WHEN EXISTS(SELECT 1 FROM tenant_subscription s WHERE s.tenant_id=tenant.id AND s.end_at>clock_timestamp()) THEN 'ACTIVE' ELSE 'SUSPENDED' END,updated_at=clock_timestamp() WHERE id=$1",
        [id],
      );
    } else if (action === 'reject') {
      await this.db.query(
        'UPDATE tenant_legal_profile SET review_pending=false WHERE tenant_id=$1',
        [id],
      );
      if (t.status === 'PENDING')
        await this.db.query(
          "UPDATE tenant SET status='REJECTED',updated_at=clock_timestamp() WHERE id=$1",
          [id],
        );
    } else {
      await this.db.query(
        'UPDATE tenant SET status=$2,suspension_reason=$3,updated_at=clock_timestamp(),version=version+1 WHERE id=$1',
        [id, action === 'suspend' ? 'SUSPENDED' : 'ACTIVE', action === 'suspend' ? 'ADMIN' : null],
      );
    }
    if ((action === 'reject' && t.status === 'PENDING') || action === 'suspend') {
      const rows = await this.db.query(
        'SELECT id FROM users WHERE tenant_id=$1 ORDER BY id FOR UPDATE',
        [id],
      );
      for (const r of rows) await this.revokeOwnerSessions(r.id);
    }
    return (await this.tenant(id))!;
  }
  async renew(t: AdminTenant, p: Plan, actorId: string) {
    const [clock] = await this.db.query('SELECT clock_timestamp() AS now');
    const start = new Date(
      Math.max(
        new Date(clock.now).getTime(),
        t.subscription ? Date.parse(t.subscription.endAt) : 0,
      ),
    );
    const end = new Date(start.getTime() + p.periodDays * 86400000);
    const [n] = await this.db.query(
      "SELECT count(*)::int n FROM users WHERE tenant_id=$1 AND role IN ('BRANCH_MANAGER','RECEPTIONIST','STAFF') AND is_active",
      [t.id],
    );
    if (n.n > p.maxStaff)
      fail(409, 'PLAN_LIMIT_EXCEEDED', 'Số nhân sự đang hoạt động vượt giới hạn gói');
    const [r] = await this.db.query(
      'INSERT INTO tenant_subscription(tenant_id,plan_id,plan_name,price,period_days,max_branches,max_staff,start_at,end_at,activated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *',
      [t.id, p.id, p.name, p.price, p.periodDays, p.maxBranches, p.maxStaff, start, end, actorId],
    );
    await this.db.query(
      "UPDATE tenant SET status=CASE WHEN suspension_reason='ADMIN' THEN status ELSE 'ACTIVE' END,suspension_reason=CASE WHEN suspension_reason='ADMIN' THEN 'ADMIN' ELSE NULL END,updated_at=clock_timestamp() WHERE id=$1",
      [t.id],
    );
    return subDto(r);
  }
  async subscriptions(q: AdminQuery) {
    const rows = await this.db.query(
      'SELECT * FROM tenant_subscription WHERE ($1::uuid IS NULL OR tenant_id=$1) ORDER BY activated_at DESC,id DESC LIMIT $2 OFFSET $3',
      [q.tenantId ?? null, q.pageSize, (q.page - 1) * q.pageSize],
    );
    const [n] = await this.db.query(
      'SELECT count(*)::int n FROM tenant_subscription WHERE ($1::uuid IS NULL OR tenant_id=$1)',
      [q.tenantId ?? null],
    );
    return page<Subscription>(rows.map(subDto), n.n, q);
  }
  async entitlements(tenantId: string) {
    const [r] = await this.db.query(
      'SELECT max_branches,max_staff,end_at FROM tenant_subscription WHERE tenant_id=$1 AND start_at<=clock_timestamp() ORDER BY end_at DESC,id DESC LIMIT 1',
      [tenantId],
    );
    return {
      maxBranches: r?.max_branches ?? null,
      maxStaff: r?.max_staff ?? null,
      endAt: r ? iso(r.end_at) : null,
    };
  }
  async auditEntries(q: AdminQuery) {
    const p = [q.tenantId ?? null, q.entityId ?? null, q.action ?? null];
    const where = `($1::uuid IS NULL OR a.tenant_id=$1) AND ($2::uuid IS NULL OR a.entity_id=$2) AND ($3::text IS NULL OR a.action=$3)`;
    const rows = await this.db.query(
      `SELECT a.*,u.email actor_email FROM audit_log a LEFT JOIN users u ON u.id=a.actor_id WHERE ${where} ORDER BY a.created_at DESC,a.id DESC LIMIT $4 OFFSET $5`,
      [...p, q.pageSize, (q.page - 1) * q.pageSize],
    );
    const [n] = await this.db.query(`SELECT count(*)::int n FROM audit_log a WHERE ${where}`, p);
    return page<AdminAudit>(
      rows.map((r: Row) => ({
        id: r.id,
        createdAt: iso(r.created_at),
        actorId: r.actor_id,
        actorEmail: r.actor_email,
        tenantId: r.tenant_id,
        action: r.action,
        entityType: r.entity_type,
        entityId: r.entity_id,
        reason: r.reason,
        before: r.before_data,
        after: r.after_data,
        requestId: r.request_id,
      })),
      n.n,
      q,
    );
  }
  async recordAudit(
    actor: User,
    action: string,
    entityType: string,
    entityId: string,
    reason: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
    requestId: string,
    tenantId = actor.tenantId,
  ) {
    await context(this.db, actor, tenantId);
    await this.db.query(
      'INSERT INTO audit_log(tenant_id,actor_id,action,entity_type,entity_id,before_data,after_data,reason,request_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [tenantId, actor.id, action, entityType, entityId, before, after, reason, requestId],
    );
  }
  async staffAccounts(actor: User, q: AdminQuery) {
    const p = [
      actor.tenantId,
      actor.role === 'BRANCH_MANAGER' ? actor.branchId : null,
      q.q ? `%${q.q}%` : null,
    ];
    const w = `u.tenant_id=$1 AND ($2::uuid IS NULL OR u.branch_id=$2) AND u.role IN ('BRANCH_MANAGER','RECEPTIONIST','STAFF') AND ($3::text IS NULL OR u.email ILIKE $3)`;
    const rows = await this.db.query(
      `SELECT u.*,t.name tenant_name FROM users u JOIN tenant t ON t.id=u.tenant_id WHERE ${w} ORDER BY u.created_at,u.id LIMIT $4 OFFSET $5`,
      [...p, q.pageSize, (q.page - 1) * q.pageSize],
    );
    const [n] = await this.db.query(`SELECT count(*)::int n FROM users u WHERE ${w}`, p);
    return page<StaffAccount>(rows.map(staffDto), n.n, q);
  }
  async createStaffAccount(
    actor: User,
    i: { email: string; passwordHash: string; role: StaffAccount['role']; branchId: string },
  ) {
    await this.tenant(actor.tenantId!, true);
    await this.assertStaffCapacity(actor.tenantId!);
    const [r] = await this.db.query(
      'INSERT INTO users(email,password_hash,role,tenant_id,branch_id) VALUES($1,$2,$3,$4,$5) RETURNING *',
      [i.email, i.passwordHash, i.role, actor.tenantId, i.branchId],
    );
    const t = (await this.tenant(actor.tenantId!))!;
    return staffDto({ ...r, tenant_name: t.name });
  }
  private async assertStaffCapacity(tenantId: string) {
    const e = await this.entitlements(tenantId);
    if (e.maxStaff !== null) {
      const [r] = await this.db.query(
        "SELECT count(*)::int n FROM users WHERE tenant_id=$1 AND role IN ('BRANCH_MANAGER','RECEPTIONIST','STAFF') AND is_active",
        [tenantId],
      );
      if (r.n >= e.maxStaff)
        fail(409, 'PLAN_LIMIT_EXCEEDED', 'Đã đạt giới hạn tài khoản nhân sự của gói');
    }
  }
  async staffActive(actor: User, id: string, active: boolean) {
    await this.tenant(actor.tenantId!, true);
    const [r] = await this.db.query(
      "SELECT u.*,t.name tenant_name FROM users u JOIN tenant t ON t.id=u.tenant_id WHERE u.id=$1 AND u.tenant_id=$2 AND u.role IN ('BRANCH_MANAGER','RECEPTIONIST','STAFF') FOR UPDATE OF u",
      [id, actor.tenantId],
    );
    if (
      !r ||
      (actor.role === 'BRANCH_MANAGER' &&
        (r.branch_id !== actor.branchId || r.role === 'BRANCH_MANAGER'))
    )
      fail(404, 'NOT_FOUND', 'Không tìm thấy tài khoản');
    if (active && !r.is_active) await this.assertStaffCapacity(actor.tenantId!);
    await this.db.query('UPDATE users SET is_active=$2 WHERE id=$1', [id, active]);
    await this.revokeOwnerSessions(id);
    return staffDto({ ...r, is_active: active });
  }
  async notice(tenantId: string, kind: string, subject: string, message: string) {
    await this.db.query(
      "INSERT INTO identity_outbox(tenant_id,kind,recipient,subject,message) SELECT $1,$2,email,$3,$4 FROM users WHERE tenant_id=$1 AND role='TENANT_OWNER'",
      [tenantId, kind, subject, message],
    );
  }
}
export class PgAdminStore implements AdminStore {
  constructor(private readonly source: DataSource) {}
  async transaction<T>(actor: User, work: (tx: AdminTransaction) => Promise<T>): Promise<T> {
    try {
      return await this.source.transaction(async (db) => {
        await context(db, actor);
        return work(new AdminTx(db));
      });
    } catch (e) {
      if (e instanceof QueryFailedError && (e.driverError as any).code === '23505') {
        const c = (e.driverError as any).constraint ?? '';
        fail(
          409,
          c.includes('email')
            ? 'EMAIL_EXISTS'
            : c.includes('tax')
              ? 'TAX_CODE_EXISTS'
              : c.includes('subdomain')
                ? 'SUBDOMAIN_EXISTS'
                : 'ALREADY_EXISTS',
          'Email, mã số thuế, subdomain hoặc tên gói đã được sử dụng',
        );
      }
      throw e;
    }
  }
  async expireSubscriptions() {
    return this.source.transaction(async (db) => {
      const system: User = {
        id: '00000000-0000-4000-8000-000000000001',
        email: '',
        role: 'SUPER_ADMIN',
        tenantId: null,
        branchId: null,
        customerId: null,
        tokenVersion: 0,
      };
      await context(db, system);
      const candidates = await db.query(
        "SELECT id FROM tenant t WHERE status IN ('ACTIVE','TRIAL','PAST_DUE') AND EXISTS(SELECT 1 FROM tenant_subscription s WHERE s.tenant_id=t.id) AND NOT EXISTS(SELECT 1 FROM tenant_subscription s WHERE s.tenant_id=t.id AND s.end_at>clock_timestamp()) ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED",
      );
      const tx = new AdminTx(db);
      let count = 0;
      for (const row of candidates) {
        // Renewal uses the same tenant lock. Re-check after acquiring it.
        const [future] = await db.query(
          'SELECT EXISTS(SELECT 1 FROM tenant_subscription WHERE tenant_id=$1 AND end_at>clock_timestamp()) AS valid',
          [row.id],
        );
        if (future.valid) continue;
        await db.query(
          "UPDATE tenant SET status='SUSPENDED',suspension_reason='EXPIRED',updated_at=clock_timestamp(),version=version+1 WHERE id=$1",
          [row.id],
        );
        await tx.recordAudit(
          system,
          'system.tenant.expired',
          'tenant',
          row.id,
          'Hết kỳ hạn sử dụng',
          null,
          { status: 'SUSPENDED', suspensionReason: 'EXPIRED' },
          randomUUID(),
          row.id,
        );
        await tx.notice(
          row.id,
          'tenant-expired',
          'SpaSaaS - Gói sử dụng đã hết hạn',
          'Gói sử dụng đã hết hạn. Vui lòng liên hệ quản trị hệ thống để gia hạn. Lịch sử dữ liệu được giữ lại.',
        );
        count++;
      }
      return count;
    });
  }
}
