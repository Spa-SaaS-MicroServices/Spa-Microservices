import { fail, type User } from '../domain/identity';
import {
  adminReason,
  assertPlatformAdmin,
  assertTenantManager,
  assertTenantAction,
  type AdminQuery,
  type PlanInput,
  type ApplicationInput,
  type LegalInput,
  type StaffAccount,
  type StoredDocument,
} from '../domain/platform-admin';
import type { AdminStore, DocumentStore, AdminCatalogPort, AdminTransaction } from './admin-ports';
import type { Tokens, Passwords } from './ports';
export class PlatformAdminService {
  constructor(
    private readonly store: AdminStore,
    private readonly tokens: Tokens,
    private readonly passwords: Passwords,
    private readonly documents: DocumentStore,
    private readonly catalog: AdminCatalogPort,
  ) {}
  overview(a: User) {
    assertPlatformAdmin(a);
    return this.store.transaction(a, (t) => t.overview());
  }
  tenants(a: User, q: AdminQuery) {
    assertPlatformAdmin(a);
    return this.store.transaction(a, (t) => t.listTenants(q));
  }
  tenant(a: User, id: string) {
    if (a.role !== 'SUPER_ADMIN' && (a.role !== 'TENANT_OWNER' || a.tenantId !== id))
      fail(403, 'FORBIDDEN', 'Bạn không có quyền xem hồ sơ này');
    return this.store.transaction(
      a,
      async (t) => (await t.tenant(id)) ?? fail(404, 'NOT_FOUND', 'Không tìm thấy spa'),
    );
  }
  owners(a: User, q: AdminQuery) {
    assertPlatformAdmin(a);
    return this.store.transaction(a, (t) => t.owners(q));
  }
  audit(a: User, q: AdminQuery) {
    if (a.role !== 'SUPER_ADMIN') {
      if (a.role !== 'TENANT_OWNER' || !a.tenantId)
        fail(403, 'FORBIDDEN', 'Bạn không có quyền xem nhật ký');
      q = { ...q, tenantId: a.tenantId };
    }
    return this.store.transaction(a, (t) => t.auditEntries(q));
  }
  plans(a: User, q: AdminQuery) {
    assertPlatformAdmin(a);
    return this.store.transaction(a, (t) => t.plans(q));
  }
  publicPlans(q: AdminQuery) {
    return this.store.transaction(
      {
        id: '00000000-0000-4000-8000-000000000000',
        role: 'CUSTOMER',
        email: '',
        tenantId: null,
        branchId: null,
        customerId: null,
        tokenVersion: 0,
      },
      (t) => t.plans(q, true),
    );
  }
  private mutate<T>(
    a: User,
    op: string,
    key: string,
    body: unknown,
    work: (t: AdminTransaction) => Promise<T>,
  ) {
    return this.store.transaction(a, (t) =>
      t.idempotent(a.id, op, key, this.tokens.hash(JSON.stringify(body)), 200, () => work(t)),
    );
  }
  async register(i: ApplicationInput, bytes: Uint8Array, key: string, requestId: string) {
    const email = i.email.trim().toLowerCase();
    const digest = this.tokens.hash(email);
    const registrationId = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
    const actor: User = {
      id: this.tokens.uuid(),
      role: 'TENANT_OWNER',
      email,
      tenantId: this.tokens.uuid(),
      branchId: null,
      customerId: null,
      tokenVersion: 1,
    };
    const passwordHash = await this.passwords.hash(i.password);
    const { password, ...clean } = i;
    let saved: StoredDocument | undefined;
    try {
      return await this.store.transaction(actor, (t) =>
        t.idempotent(
          registrationId,
          'tenant.application',
          key,
          this.tokens.hash(
            JSON.stringify({
              ...clean,
              email,
              password: this.tokens.hash(password),
              document: this.tokens.hash(Buffer.from(bytes).toString('base64')),
            }),
          ),
          201,
          async () => {
            const p = await t.plan(i.planId, true);
            if (!p?.isActive) fail(409, 'PLAN_INACTIVE', 'Gói không còn nhận đăng ký');
            saved = await this.documents.put(bytes);
            const tenant = await t.createApplication(
              actor,
              { ...clean, email, passwordHash },
              saved,
            );
            await t.recordAudit(
              actor,
              'tenant.application.submitted',
              'tenant',
              tenant.id,
              'Đăng ký thuê nền tảng',
              null,
              { status: 'PENDING', documentSha256: saved.sha256 },
              requestId,
            );
            return tenant;
          },
        ),
      );
    } catch (e) {
      if (saved) await this.documents.remove(saved.key);
      throw e;
    }
  }
  async resubmit(a: User, i: LegalInput, bytes: Uint8Array, key: string, requestId: string) {
    if (a.role !== 'TENANT_OWNER' || !a.tenantId)
      fail(403, 'FORBIDDEN', 'Chỉ chủ spa được nộp hồ sơ');
    let saved: StoredDocument | undefined;
    try {
      return await this.mutate(
        a,
        'tenant.application.resubmitted',
        key,
        { ...i, document: this.tokens.hash(Buffer.from(bytes).toString('base64')) },
        async (t) => {
          const old = await t.tenant(a.tenantId!, true);
          if (!old) fail(404, 'NOT_FOUND', 'Không tìm thấy spa');
          if (
            old.subscription &&
            Date.parse(old.subscription.endAt) > Date.now() &&
            i.planId !== old.subscription.planId
          )
            fail(
              409,
              'PLAN_CHANGE_NOT_ALLOWED',
              'Gói đang sử dụng chỉ được quản trị hệ thống thay đổi khi gia hạn',
            );
          if (old.subscription?.planId !== i.planId && !(await t.plan(i.planId))?.isActive)
            fail(409, 'PLAN_INACTIVE', 'Gói không còn nhận đăng ký');
          saved = await this.documents.put(bytes);
          const next = await t.updateApplication(a, i, saved);
          await t.recordAudit(
            a,
            'tenant.application.resubmitted',
            'tenant',
            a.tenantId!,
            'Nộp lại hồ sơ pháp lý',
            old.legal ? { legalName: old.legal.legalName, taxCode: old.legal.taxCode } : null,
            { legalName: i.legalName, taxCode: i.taxCode, documentSha256: saved.sha256 },
            requestId,
          );
          return next;
        },
      );
    } catch (e) {
      if (saved) await this.documents.remove(saved.key);
      throw e;
    }
  }
  async document(a: User, id: string) {
    await this.tenant(a, id);
    const doc = await this.store.transaction(a, (t) => t.document(id));
    if (!doc) fail(404, 'NOT_FOUND', 'Chưa có giấy phép');
    return { bytes: await this.documents.read(doc.key), mimeType: doc.mimeType };
  }
  tenantAction(
    a: User,
    id: string,
    action: 'approve' | 'reject' | 'suspend' | 'resume',
    reason: string,
    verified: boolean,
    key: string,
    requestId: string,
  ) {
    assertPlatformAdmin(a);
    reason = adminReason(reason);
    if (action === 'approve' && !verified)
      fail(
        400,
        'LEGAL_VERIFICATION_REQUIRED',
        'Vui lòng xác nhận đã đối chiếu giấy phép và thông tin pháp lý',
      );
    return this.mutate(
      a,
      `admin.tenant.${action}`,
      key,
      { id, action, reason, verified },
      async (t) => {
        const old = await t.tenant(id, true);
        if (!old) fail(404, 'NOT_FOUND', 'Không tìm thấy spa');
        assertTenantAction(old, action, new Date());
        const next = await t.tenantAction(id, action, a.id);
        await t.recordAudit(
          a,
          `admin.tenant.${action}`,
          'tenant',
          id,
          reason,
          { status: old.status, legalVerifiedAt: old.legal?.verifiedAt ?? null },
          { status: next.status, legalVerifiedAt: next.legal?.verifiedAt ?? null },
          requestId,
          id,
        );
        await t.notice(
          id,
          `tenant-${action}`,
          action === 'approve'
            ? 'SpaSaaS - Hồ sơ spa đã được duyệt'
            : 'SpaSaaS - Cập nhật hồ sơ spa',
          `Spa ${next.name}: ${reason}. Trạng thái hiện tại: ${next.status}. Vui lòng đăng nhập cổng quản trị SpaSaaS để xem chi tiết.`,
        );
        return next;
      },
    );
  }
  savePlan(
    a: User,
    id: string | null,
    i: PlanInput,
    reason: string,
    key: string,
    requestId: string,
  ) {
    assertPlatformAdmin(a);
    reason = adminReason(reason);
    return this.mutate(a, 'admin.plan.save', key, { id, ...i, reason }, async (t) => {
      const before = id ? await t.plan(id, true) : null;
      if (id && !before) fail(404, 'NOT_FOUND', 'Không tìm thấy gói');
      const p = await t.savePlan(id, i);
      await t.recordAudit(
        a,
        'admin.plan.saved',
        'plan',
        p.id,
        reason,
        before ? { ...before } : null,
        { ...p },
        requestId,
        null,
      );
      return p;
    });
  }
  async renew(
    a: User,
    id: string,
    planId: string,
    reason: string,
    key: string,
    requestId: string,
    token: string,
  ) {
    assertPlatformAdmin(a);
    reason = adminReason(reason);
    const usage = await this.catalog.usage(id, token);
    return this.mutate(a, 'admin.tenant.renew', key, { id, planId, reason }, async (t) => {
      const old = await t.tenant(id, true);
      if (!old) fail(404, 'NOT_FOUND', 'Không tìm thấy spa');
      if (!old.legal?.verifiedAt)
        fail(409, 'LEGAL_DOCUMENT_REQUIRED', 'Cần hồ sơ pháp lý đã được duyệt');
      const p = await t.plan(planId, true);
      if (!p?.isActive) fail(409, 'PLAN_INACTIVE', 'Gói không còn hoạt động');
      if (usage.activeBranches > p.maxBranches)
        fail(409, 'PLAN_LIMIT_EXCEEDED', 'Số chi nhánh đang hoạt động vượt giới hạn gói');
      const sub = await t.renew(old, p, a.id);
      await t.recordAudit(
        a,
        'admin.tenant.renewed',
        'tenant',
        id,
        reason,
        old.subscription
          ? { endAt: old.subscription.endAt, planName: old.subscription.planName }
          : null,
        { ...sub },
        requestId,
        id,
      );
      await t.notice(
        id,
        'tenant-renewed',
        'SpaSaaS - Gia hạn gói sử dụng',
        `Spa ${old.name} được gia hạn gói ${sub.planName} đến ${sub.endAt}. Đây là thông báo kích hoạt, không phải xác nhận thanh toán.`,
      );
      return sub;
    });
  }
  setOwnerActive(
    a: User,
    id: string,
    isActive: boolean,
    reason: string,
    key: string,
    requestId: string,
  ) {
    assertPlatformAdmin(a);
    reason = adminReason(reason);
    return this.mutate(a, 'admin.owner.active', key, { id, isActive, reason }, async (t) => {
      const before = await t.owner(id, true);
      if (!before) fail(404, 'NOT_FOUND', 'Không tìm thấy tài khoản chủ spa');
      const next = await t.setOwnerActive(id, isActive);
      await t.recordAudit(
        a,
        'admin.owner.active',
        'owner',
        id,
        reason,
        { isActive: before.isActive },
        { isActive },
        requestId,
        before.tenantId,
      );
      return next;
    });
  }
  revokeOwnerSessions(a: User, id: string, reason: string, key: string, requestId: string) {
    assertPlatformAdmin(a);
    reason = adminReason(reason);
    return this.mutate(a, 'admin.owner.sessions-revoked', key, { id, reason }, async (t) => {
      const owner = await t.owner(id, true);
      if (!owner) fail(404, 'NOT_FOUND', 'Không tìm thấy chủ spa');
      await t.revokeOwnerSessions(id);
      await t.recordAudit(
        a,
        'admin.owner.sessions-revoked',
        'owner',
        id,
        reason,
        null,
        { revoked: true },
        requestId,
        owner.tenantId,
      );
      return { revoked: true };
    });
  }
  async createOwner(
    a: User,
    tenantId: string,
    email: string,
    password: string,
    reason: string,
    key: string,
    requestId: string,
  ) {
    assertPlatformAdmin(a);
    reason = adminReason(reason);
    const passwordHash = await this.passwords.hash(password);
    email = email.trim().toLowerCase();
    return this.mutate(
      a,
      'admin.owner.created',
      key,
      { tenantId, email, password: this.tokens.hash(password), reason },
      async (t) => {
        if (!(await t.tenant(tenantId, true))) fail(404, 'NOT_FOUND', 'Không tìm thấy spa');
        const owner = await t.createOwner(tenantId, email, passwordHash);
        await t.recordAudit(
          a,
          'admin.owner.created',
          'owner',
          owner.id,
          reason,
          null,
          { email },
          requestId,
          tenantId,
        );
        return owner;
      },
    );
  }
  staffAccounts(a: User, q: AdminQuery) {
    assertTenantManager(a);
    return this.store.transaction(a, (t) => t.staffAccounts(a, q));
  }
  async createStaff(
    a: User,
    i: { email: string; password: string; role: StaffAccount['role']; branchId: string },
    key: string,
    requestId: string,
    token: string,
  ) {
    assertTenantManager(a);
    if (a.role === 'BRANCH_MANAGER' && (i.role === 'BRANCH_MANAGER' || i.branchId !== a.branchId))
      fail(403, 'FORBIDDEN', 'Quản lý chỉ được tạo lễ tân hoặc KTV trong chi nhánh mình');
    await this.catalog.branch(i.branchId, a.tenantId!, token);
    const passwordHash = await this.passwords.hash(i.password);
    return this.mutate(
      a,
      'tenant.staff.created',
      key,
      { ...i, password: this.tokens.hash(i.password) },
      async (t) => {
        const tenant = await t.tenant(a.tenantId!, true);
        if (!tenant || !['ACTIVE', 'TRIAL', 'PAST_DUE'].includes(tenant.status))
          fail(403, 'TENANT_SUSPENDED', 'Spa chưa được phép tạo tài khoản mới');
        const user = await t.createStaffAccount(a, {
          ...i,
          email: i.email.trim().toLowerCase(),
          passwordHash,
        });
        await t.recordAudit(
          a,
          'tenant.staff.created',
          'user',
          user.id,
          'Cấp tài khoản nhân sự',
          null,
          { email: user.email, role: user.role, branchId: user.branchId },
          requestId,
        );
        return user;
      },
    );
  }
  staffActive(
    a: User,
    id: string,
    active: boolean,
    reason: string,
    key: string,
    requestId: string,
  ) {
    assertTenantManager(a);
    reason = adminReason(reason);
    return this.mutate(a, 'tenant.staff.active', key, { id, active, reason }, async (t) => {
      const tenant = await t.tenant(a.tenantId!, true);
      if (!tenant || !['ACTIVE', 'TRIAL', 'PAST_DUE'].includes(tenant.status))
        fail(403, 'TENANT_SUSPENDED', 'Spa chưa được phép thay đổi tài khoản');
      const user = await t.staffActive(a, id, active);
      await t.recordAudit(
        a,
        'tenant.staff.active',
        'user',
        id,
        reason,
        null,
        { isActive: active },
        requestId,
      );
      return user;
    });
  }
}
