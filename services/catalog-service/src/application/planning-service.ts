import {
  fail,
  isLocalDate,
  vietnamToday,
  type Branch,
  type CatalogPlanning,
} from '../domain/catalog';
import { requestHash, type MutationMeta } from './catalog-service';
import type {
  AccessPort,
  Actor,
  CatalogStore,
  Clock,
  IdentityPort,
  Page,
  PageQuery,
  PublishedDay,
  Service,
} from './ports';

export type PublicService = Omit<Service, 'commissionRate'>;
const PUBLIC_STATUSES = ['TRIAL', 'ACTIVE', 'PAST_DUE', 'SUSPENDED'];
const notFound = (what: string): never => fail(404, 'NOT_FOUND', `Không tìm thấy ${what}`);
const invalidDate = (field: string): never =>
  fail(400, 'VALIDATION_ERROR', 'Dữ liệu không hợp lệ', [{ field, message: 'Ngày không hợp lệ' }]);

/**
 * T-M2-D3: publish snapshot bất biến theo branch-day (ADR04/BR06), đọc nội bộ cho booking và
 * workforce (ADR11), đọc công khai cho web khách (FR-SVC-04/05). Không có endpoint sửa/xóa
 * snapshot P0. Public không trả commissionRate (architecture "Dữ liệu công khai").
 */
export class PlanningService {
  constructor(
    private readonly deps: {
      store: CatalogStore;
      access: AccessPort;
      identity: IdentityPort;
      clock: Clock;
      /** Constant-time check of X-Internal-Token (infrastructure). */
      verifyInternalToken: (token: string | undefined) => boolean;
    },
  ) {}

  authenticate(authorization: string | undefined, requestId: string) {
    return this.deps.access.authenticate(authorization, requestId);
  }
  private manager(actor: Actor, branchId: string, write: boolean) {
    if (!['TENANT_OWNER', 'BRANCH_MANAGER'].includes(actor.role) || !actor.tenantId)
      fail(403, 'FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này');
    if (actor.role === 'BRANCH_MANAGER' && actor.branchId !== branchId) notFound('chi nhánh');
    if (write && actor.tenant && !['ACTIVE', 'TRIAL', 'PAST_DUE'].includes(actor.tenant.status))
      fail(403, 'TENANT_SUSPENDED', 'Spa đang tạm ngừng, không thể thay đổi dữ liệu');
    return actor.tenantId as string;
  }
  private internal(token: string | undefined) {
    if (!this.deps.verifyInternalToken(token))
      fail(401, 'UNAUTHENTICATED', 'Yêu cầu nội bộ không hợp lệ');
  }
  async internalUsage(
    token: string | undefined,
    authorization: string | undefined,
    requestId: string,
    tenantId: string,
  ) {
    this.internal(token);
    const a = await this.deps.access.authenticate(authorization, requestId);
    if (a.role !== 'SUPER_ADMIN' && (a.role !== 'TENANT_OWNER' || a.tenantId !== tenantId))
      fail(403, 'FORBIDDEN', 'Không có quyền kiểm tra mức sử dụng');
    return this.deps.store.run(
      { tenantId, userId: a.id },
      async (tx) => ({
        activeBranches: (await tx.listBranches({ page: 1, pageSize: 1 }, true)).total,
      }),
      { readOnly: true },
    );
  }

  // ---------- publish (TO / BM branch mình) ----------
  async publishDay(actor: Actor, branchId: string, date: string, meta: MutationMeta) {
    const tenantId = this.manager(actor, branchId, true);
    if (!isLocalDate(date)) invalidDate('date');
    const operation = `POST /branches/${branchId}/planning-days`;
    return this.deps.store.run(
      { tenantId, userId: actor.id },
      (tx) =>
        tx.idempotent(
          {
            actorId: actor.id,
            operation: 'POST /branches/:id/planning-days',
            key: meta.idempotencyKey,
            hash: requestHash({ operation, payload: { date } }),
          },
          async () => {
            // Trong callback để replay sau nửa đêm vẫn trả kết quả cũ thay vì 400.
            // Ngày đã qua theo giờ VN không còn đặt lịch được; không publish quá khứ.
            if (date < vietnamToday(this.deps.clock.now())) invalidDate('date');
            await tx.lockPlanningDay(branchId, date);
            const branch = (await tx.branch(branchId)) ?? notFound('chi nhánh');
            if (!branch.isActive) notFound('chi nhánh');
            if (await tx.planningDay(branchId, date))
              fail(409, 'PLANNING_DAY_PUBLISHED', 'Ngày này đã được công bố, không thể sửa');
            const snapshot =
              (await tx.buildSnapshot(branchId, date, 1, this.deps.clock.now())) ??
              notFound('chi nhánh');
            // Unique (tenant, branch, date) là lớp cuối khi hai publish chạy song song.
            const day = await tx.insertPlanningDay(snapshot);
            await tx.audit({
              action: 'PLANNING_DAY_PUBLISHED',
              entityType: 'catalog_planning_day',
              entityId: branchId,
              before: null,
              after: { date, revision: day.revision, services: snapshot.services.length },
              requestId: meta.requestId,
            });
            return { status: 201, body: day };
          },
        ),
      // Master đọc trong một snapshot nhất quán (architecture: REPEATABLE READ).
      { isolation: 'REPEATABLE READ' },
    );
  }

  listDays(
    actor: Actor,
    branchId: string,
    range: { from: string; to: string },
    page: PageQuery,
  ): Promise<Page<PublishedDay>> {
    const tenantId = this.manager(actor, branchId, false);
    if (!isLocalDate(range.from)) invalidDate('from');
    if (!isLocalDate(range.to) || range.to < range.from) invalidDate('to');
    return this.deps.store.run(
      { tenantId, userId: actor.id },
      async (tx) => {
        if (!(await tx.branch(branchId))) notFound('chi nhánh');
        return tx.listPlanningDays(branchId, range.from, range.to, page);
      },
      { readOnly: true },
    );
  }

  // ---------- internal (Docker network only; gateway trả 404 cho /internal) ----------
  /** booking: snapshot đã publish; chưa publish → 409 PLANNING_DAY_NOT_PUBLISHED. */
  async internalPlanningDay(
    token: string | undefined,
    query: { tenantId: string; branchId: string; date: string },
    forwarded?: { authorization?: string; requestId: string },
  ): Promise<CatalogPlanning> {
    this.internal(token);
    if (!isLocalDate(query.date)) invalidDate('date');
    // Guest/CUSTOMER booking không có tenant trong JWT; actor nhân sự phải cùng tenant.
    if (forwarded?.authorization) {
      const actor = await this.deps.access.authenticate(
        forwarded.authorization,
        forwarded.requestId,
      );
      if (actor.tenantId && actor.tenantId !== query.tenantId) notFound('chi nhánh');
    }
    return this.deps.store.run(
      { tenantId: query.tenantId, userId: null },
      async (tx) => {
        if (!(await tx.branch(query.branchId))) notFound('chi nhánh');
        const stored = await tx.planningDay(query.branchId, query.date);
        if (!stored) fail(409, 'PLANNING_DAY_NOT_PUBLISHED', 'Ngày này chưa được công bố danh mục');
        return stored.snapshot;
      },
      { readOnly: true },
    );
  }

  /** workforce: metadata branch cùng tenant JWT (TO/BM; BM được đọc branch nhận điều động). */
  async internalBranch(
    token: string | undefined,
    authorization: string | undefined,
    requestId: string,
    query: { tenantId: string; branchId: string },
  ): Promise<Branch> {
    this.internal(token);
    const actor = await this.deps.access.authenticate(authorization, requestId);
    if (!['TENANT_OWNER', 'BRANCH_MANAGER'].includes(actor.role) || !actor.tenantId)
      fail(403, 'FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này');
    if (query.tenantId !== actor.tenantId) notFound('chi nhánh');
    return this.deps.store.run(
      { tenantId: actor.tenantId, userId: actor.id },
      async (tx) => (await tx.branch(query.branchId)) ?? notFound('chi nhánh'),
      { readOnly: true },
    );
  }

  // ---------- public (guest/CUSTOMER) ----------
  private async publicTenant(tenantId: string, requestId: string) {
    // Chỉ tenant trong public directory (TRIAL/ACTIVE/PAST_DUE/SUSPENDED); khác → 404.
    const tenant = await this.deps.identity.tenant(tenantId, { requestId });
    if (tenant.id !== tenantId || !PUBLIC_STATUSES.includes(tenant.status)) notFound('spa');
  }
  async publicBranches(tenantId: string, page: PageQuery, requestId: string) {
    await this.publicTenant(tenantId, requestId);
    return this.deps.store.run(
      { tenantId, userId: null },
      (tx) => tx.listBranches({ ...page }, true),
      { readOnly: true },
    );
  }
  async publicServices(
    tenantId: string,
    query: PageQuery & { branchId: string; q?: string },
    requestId: string,
  ): Promise<Page<PublicService>> {
    await this.publicTenant(tenantId, requestId);
    return this.deps.store.run(
      { tenantId, userId: null },
      async (tx) => {
        const branch = await tx.branch(query.branchId);
        if (!branch?.isActive) notFound('chi nhánh');
        const page = await tx.listServices(
          { page: query.page, pageSize: query.pageSize, q: query.q },
          this.deps.clock.now(),
          true,
        );
        return { ...page, items: page.items.map(toPublic) };
      },
      { readOnly: true },
    );
  }
  async publicService(
    tenantId: string,
    serviceId: string,
    branchId: string,
    requestId: string,
  ): Promise<PublicService> {
    await this.publicTenant(tenantId, requestId);
    return this.deps.store.run(
      { tenantId, userId: null },
      async (tx) => {
        const branch = await tx.branch(branchId);
        if (!branch?.isActive) notFound('chi nhánh');
        const service = await tx.service(serviceId, this.deps.clock.now());
        if (!service || !service.isActive) return notFound('dịch vụ');
        if (service.categoryId && !(await tx.named('category', service.categoryId))?.isActive)
          notFound('dịch vụ');
        return toPublic(service);
      },
      { readOnly: true },
    );
  }
}

function toPublic(service: Service): PublicService {
  const { commissionRate: _hidden, ...rest } = service;
  return {
    id: rest.id,
    tenantId: rest.tenantId,
    categoryId: rest.categoryId,
    name: rest.name,
    description: rest.description,
    durationMinutes: rest.durationMinutes,
    basePrice: rest.basePrice,
    imageUrl: rest.imageUrl,
    isActive: rest.isActive,
  };
}
