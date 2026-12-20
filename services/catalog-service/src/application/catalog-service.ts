import { createHash } from 'node:crypto';
import {
  fail,
  normalizeBranch,
  normalizeName,
  normalizeRequirements,
  normalizeService,
  resourceStatuses,
  type BranchConfig,
  type Requirement,
  type ResourceStatus,
  type ServiceConfig,
} from '../domain/catalog';
import type {
  AccessPort,
  Actor,
  CatalogStore,
  CatalogTx,
  Clock,
  ListFilter,
  NamedKind,
  Outcome,
  Role,
} from './ports';

export interface MutationMeta {
  idempotencyKey: string;
  requestId: string;
}
type StaffActor = Actor & { tenantId: string };

const TO: Role[] = ['TENANT_OWNER'];
const TO_BM: Role[] = ['TENANT_OWNER', 'BRANCH_MANAGER'];
const TO_BM_RC: Role[] = ['TENANT_OWNER', 'BRANCH_MANAGER', 'RECEPTIONIST'];
const BRANCH_SCOPED: Role[] = ['BRANCH_MANAGER', 'RECEPTIONIST'];

const notFound = (what: string): never => fail(404, 'NOT_FOUND', `Không tìm thấy ${what}`);
const UUID_IN_PATH = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** JSON with object keys sorted recursively so equal requests hash equally. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    );
  return value;
}
export const requestHash = (value: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');

/**
 * Master catalog use cases (T-M2-D2). RBAC theo baseline mục5: TO CRUD master của tenant;
 * BM sửa branch mình, CRUD resource branch mình, đặt requirements; RC chỉ xem dịch vụ/tài
 * nguyên branch mình. Ngoài scope → 404 (không lộ tồn tại); vai trò không có quyền → 403.
 * Tenant SUSPENDED: đọc được, ghi → 403 TENANT_SUSPENDED (ADR14).
 */
export class CatalogService {
  constructor(private readonly deps: { store: CatalogStore; access: AccessPort; clock: Clock }) {}

  authenticate(authorization: string | undefined, requestId: string) {
    return this.deps.access.authenticate(authorization, requestId);
  }

  private staff(actor: Actor, roles: Role[]): StaffActor {
    if (!roles.includes(actor.role) || !actor.tenantId)
      fail(403, 'FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này');
    if (BRANCH_SCOPED.includes(actor.role) && !actor.branchId)
      fail(403, 'FORBIDDEN', 'Tài khoản chưa được gán chi nhánh');
    return actor as StaffActor;
  }
  private writer(actor: Actor, roles: Role[]): StaffActor {
    const staff = this.staff(actor, roles);
    if (staff.tenant?.status === 'SUSPENDED')
      fail(403, 'TENANT_SUSPENDED', 'Spa đang tạm ngừng, không thể thay đổi dữ liệu');
    if (staff.tenant && !['ACTIVE', 'TRIAL', 'PAST_DUE'].includes(staff.tenant.status))
      fail(403, 'TENANT_NOT_ACTIVE', 'Spa chưa được duyệt hoạt động');
    return staff;
  }
  private read<T>(actor: StaffActor, work: (tx: CatalogTx) => Promise<T>) {
    return this.deps.store.run({ tenantId: actor.tenantId, userId: actor.id }, work, {
      readOnly: true,
    });
  }
  private mutate<T>(
    actor: StaffActor,
    operation: string,
    payload: unknown,
    meta: MutationMeta,
    work: (tx: CatalogTx) => Promise<Outcome<T>>,
  ): Promise<Outcome<T>> {
    return this.deps.store.run({ tenantId: actor.tenantId, userId: actor.id }, (tx) =>
      tx.idempotent(
        {
          actorId: actor.id,
          // Operation = route template; target ids go into the hash so reusing one key on
          // another resource is a 409 conflict instead of a second write.
          operation: operation.replace(UUID_IN_PATH, ':id'),
          key: meta.idempotencyKey,
          hash: requestHash({ operation, payload }),
        },
        () => work(tx),
      ),
    );
  }
  /** BM/RC chỉ thấy branch của mình; branchId khác → 404. */
  private scopedBranchFilter(actor: StaffActor, filter: ListFilter): ListFilter {
    if (!BRANCH_SCOPED.includes(actor.role)) return filter;
    if (filter.branchId && filter.branchId !== actor.branchId) notFound('chi nhánh');
    return { ...filter, branchId: actor.branchId as string };
  }
  private async assertBranchVisible(tx: CatalogTx, actor: StaffActor, branchId?: string) {
    if (!branchId) return;
    if (BRANCH_SCOPED.includes(actor.role) && branchId !== actor.branchId) notFound('chi nhánh');
    if (!(await tx.branch(branchId))) notFound('chi nhánh');
  }

  // ---------- Branch (FR-BRANCH-01/03) ----------
  listBranches(actor: Actor, filter: ListFilter) {
    const staff = this.staff(actor, TO_BM);
    return this.read(staff, async (tx) => {
      const scoped = this.scopedBranchFilter(staff, filter);
      // Unknown/foreign branchId → 404 like the other list filters (no silent empty page).
      if (filter.branchId) await this.assertBranchVisible(tx, staff, scoped.branchId);
      return tx.listBranches(scoped);
    });
  }
  createBranch(actor: Actor, input: BranchConfig, meta: MutationMeta) {
    const staff = this.writer(actor, TO);
    const clean = normalizeBranch(input);
    return this.mutate(staff, 'POST /branches', clean, meta, async (tx) => {
      if (staff.tenant?.maxBranches != null)
        await tx.assertBranchCapacity(staff.tenant.maxBranches);
      const branch = await tx.insertBranch(clean);
      await tx.audit(entry('BRANCH_CREATED', 'branch', branch.id, null, branch, meta));
      return { status: 201, body: branch };
    });
  }
  updateBranch(actor: Actor, branchId: string, input: BranchConfig, meta: MutationMeta) {
    const staff = this.writer(actor, TO_BM);
    if (staff.role === 'BRANCH_MANAGER' && branchId !== staff.branchId) notFound('chi nhánh');
    const clean = normalizeBranch(input);
    return this.mutate(staff, `PUT /branches/${branchId}`, clean, meta, async (tx) => {
      const before = (await tx.branch(branchId, true)) ?? notFound('chi nhánh');
      const branch = await tx.updateBranch(branchId, clean);
      await tx.audit(entry('BRANCH_UPDATED', 'branch', branchId, before, branch, meta));
      return { status: 200, body: branch };
    });
  }
  setBranchActive(actor: Actor, branchId: string, isActive: boolean, meta: MutationMeta) {
    const staff = this.writer(actor, TO);
    return this.mutate(
      staff,
      `PATCH /branches/${branchId}/active`,
      { isActive },
      meta,
      async (tx) => {
        const before = (await tx.branch(branchId, true)) ?? notFound('chi nhánh');
        if (isActive && !before.isActive && staff.tenant?.maxBranches != null)
          await tx.assertBranchCapacity(staff.tenant.maxBranches);
        const branch = await tx.updateBranch(branchId, { isActive });
        await tx.audit(
          entry(
            isActive ? 'BRANCH_SHOWN' : 'BRANCH_HIDDEN',
            'branch',
            branchId,
            before,
            branch,
            meta,
          ),
        );
        return { status: 200, body: branch };
      },
    );
  }

  // ---------- Category / resource type (FR-SVC-01, FR-RES-06) ----------
  listNamed(actor: Actor, kind: NamedKind, filter: ListFilter) {
    const staff = this.staff(actor, TO_BM);
    return this.read(staff, async (tx) => {
      await this.assertBranchVisible(tx, staff, filter.branchId);
      return tx.listNamed(kind, filter);
    });
  }
  createNamed(actor: Actor, kind: NamedKind, name: string, meta: MutationMeta) {
    const staff = this.writer(actor, TO);
    return this.mutate(staff, `POST /${path(kind)}`, { name }, meta, async (tx) => {
      const row = await tx.insertNamed(kind, normalizeName(name));
      await tx.audit(entry(`${label(kind)}_CREATED`, entity(kind), row.id, null, row, meta));
      return { status: 201, body: row };
    });
  }
  updateNamed(actor: Actor, kind: NamedKind, id: string, name: string, meta: MutationMeta) {
    const staff = this.writer(actor, TO);
    return this.mutate(staff, `PUT /${path(kind)}/${id}`, { name }, meta, async (tx) => {
      const before = (await tx.named(kind, id, true)) ?? notFound(what(kind));
      const row = await tx.updateNamed(kind, id, { name: normalizeName(name) });
      await tx.audit(entry(`${label(kind)}_UPDATED`, entity(kind), id, before, row, meta));
      return { status: 200, body: row };
    });
  }
  setNamedActive(actor: Actor, kind: NamedKind, id: string, isActive: boolean, meta: MutationMeta) {
    const staff = this.writer(actor, TO);
    return this.mutate(
      staff,
      `PATCH /${path(kind)}/${id}/active`,
      { isActive },
      meta,
      async (tx) => {
        const before = (await tx.named(kind, id, true)) ?? notFound(what(kind));
        const row = await tx.updateNamed(kind, id, { isActive });
        const action = `${label(kind)}_${isActive ? 'SHOWN' : 'HIDDEN'}`;
        await tx.audit(entry(action, entity(kind), id, before, row, meta));
        return { status: 200, body: row };
      },
    );
  }

  // ---------- Service + base price history (FR-SVC-01, BR05) ----------
  listServices(actor: Actor, filter: ListFilter) {
    const staff = this.staff(actor, TO_BM_RC);
    return this.read(staff, async (tx) => {
      await this.assertBranchVisible(tx, staff, filter.branchId);
      return tx.listServices(filter, this.deps.clock.now());
    });
  }
  createService(actor: Actor, input: ServiceConfig, meta: MutationMeta) {
    const staff = this.writer(actor, TO);
    const clean = normalizeService(input);
    return this.mutate(staff, 'POST /services', clean, meta, async (tx) => {
      await assertCategoryUsable(tx, clean.categoryId, null);
      const service = await tx.insertService(clean, this.deps.clock.now(), staff.id);
      await tx.audit(entry('SERVICE_CREATED', 'service', service.id, null, service, meta));
      return { status: 201, body: service };
    });
  }
  updateService(actor: Actor, serviceId: string, input: ServiceConfig, meta: MutationMeta) {
    const staff = this.writer(actor, TO);
    const clean = normalizeService(input);
    return this.mutate(staff, `PUT /services/${serviceId}`, clean, meta, async (tx) => {
      const now = this.deps.clock.now();
      const before = (await tx.service(serviceId, now, true)) ?? notFound('dịch vụ');
      await assertCategoryUsable(tx, clean.categoryId, before.categoryId);
      // Giá khác kỳ đang mở → đóng kỳ đó và mở kỳ mới (store chọn thời điểm sau kỳ cũ);
      // snapshot đã publish giữ nguyên (BR05/BR06).
      const service = await tx.updateService(serviceId, clean, now, staff.id);
      await tx.audit(entry('SERVICE_UPDATED', 'service', serviceId, before, service, meta));
      return { status: 200, body: service };
    });
  }
  setServiceActive(actor: Actor, serviceId: string, isActive: boolean, meta: MutationMeta) {
    const staff = this.writer(actor, TO);
    return this.mutate(
      staff,
      `PATCH /services/${serviceId}/active`,
      { isActive },
      meta,
      async (tx) => {
        const now = this.deps.clock.now();
        const before = (await tx.service(serviceId, now, true)) ?? notFound('dịch vụ');
        const service = await tx.updateService(serviceId, { isActive }, now, staff.id);
        const action = isActive ? 'SERVICE_SHOWN' : 'SERVICE_HIDDEN';
        await tx.audit(entry(action, 'service', serviceId, before, service, meta));
        return { status: 200, body: service };
      },
    );
  }

  // ---------- Requirements (FR-RES-02) ----------
  getRequirements(actor: Actor, serviceId: string) {
    const staff = this.staff(actor, TO_BM);
    return this.read(staff, async (tx) => {
      if (!(await tx.service(serviceId, this.deps.clock.now()))) notFound('dịch vụ');
      return { items: await tx.requirements(serviceId) };
    });
  }
  setRequirements(actor: Actor, serviceId: string, items: Requirement[], meta: MutationMeta) {
    const staff = this.writer(actor, TO_BM);
    const clean = normalizeRequirements(items);
    return this.mutate(
      staff,
      `PUT /services/${serviceId}/resource-requirements`,
      { items: clean },
      meta,
      async (tx) => {
        if (!(await tx.service(serviceId, this.deps.clock.now(), true))) notFound('dịch vụ');
        const before = await tx.requirements(serviceId);
        const kept = new Set(before.map((item) => item.resourceTypeId));
        for (const item of clean) {
          const type =
            (await tx.named('resourceType', item.resourceTypeId, true)) ??
            notFound('loại tài nguyên');
          // Khóa dòng loại (FOR UPDATE, thứ tự id tăng dần) để không chạy song song với thao tác
          // ẩn loại. Loại đã ẩn không được thêm mới vào định mức (snapshot sẽ coi dịch vụ là
          // không bán được); dòng đã có từ trước vẫn được giữ để sửa các dòng khác.
          if (!type.isActive && !kept.has(item.resourceTypeId)) typeInactive();
        }
        const after = await tx.replaceRequirements(serviceId, clean);
        await tx.audit(
          entry(
            'REQUIREMENTS_REPLACED',
            'service',
            serviceId,
            { items: before },
            { items: after },
            meta,
          ),
        );
        return { status: 200, body: { items: after } };
      },
    );
  }

  // ---------- Resource (FR-RES-01) ----------
  listResources(actor: Actor, filter: ListFilter) {
    const staff = this.staff(actor, TO_BM_RC);
    return this.read(staff, async (tx) => {
      const scoped = this.scopedBranchFilter(staff, filter);
      await this.assertBranchVisible(tx, staff, scoped.branchId);
      return tx.listResources(scoped);
    });
  }
  /**
   * Khóa dòng chi nhánh/loại để không chạy song song với thao tác ẩn.
   * Chi nhánh/loại phải thuộc tenant (404). Không gắn mới vào chi nhánh/loại đã ẩn (409): snapshot
   * loại bỏ chúng nên tài nguyên sẽ không bao giờ dùng được. Giữ nguyên giá trị cũ khi sửa thì
   * vẫn cho phép (ví dụ đổi tên tài nguyên thuộc loại vừa bị ẩn).
   */
  private async resourceTargets(
    tx: CatalogTx,
    staff: StaffActor,
    input: { branchId: string; typeId: string },
    before: { branchId: string; typeId: string } | null,
  ) {
    if (staff.role === 'BRANCH_MANAGER' && input.branchId !== staff.branchId) notFound('chi nhánh');
    const branch = (await tx.branch(input.branchId, true)) ?? notFound('chi nhánh');
    const type =
      (await tx.named('resourceType', input.typeId, true)) ?? notFound('loại tài nguyên');
    if (!branch.isActive && before?.branchId !== input.branchId)
      fail(409, 'BRANCH_INACTIVE', 'Chi nhánh đã ẩn, không thể thêm hoặc chuyển tài nguyên vào');
    if (!type.isActive && before?.typeId !== input.typeId) typeInactive();
  }
  private async ownedResource(tx: CatalogTx, staff: StaffActor, resourceId: string) {
    const resource = (await tx.resource(resourceId, true)) ?? notFound('tài nguyên');
    if (staff.role === 'BRANCH_MANAGER' && resource.branchId !== staff.branchId)
      notFound('tài nguyên');
    return resource;
  }
  createResource(
    actor: Actor,
    input: { branchId: string; typeId: string; name: string },
    meta: MutationMeta,
  ) {
    const staff = this.writer(actor, TO_BM);
    return this.mutate(staff, 'POST /resources', input, meta, async (tx) => {
      const clean = {
        branchId: input.branchId,
        typeId: input.typeId,
        name: normalizeName(input.name),
      };
      await this.resourceTargets(tx, staff, clean, null);
      const resource = await tx.insertResource(clean);
      await tx.audit(entry('RESOURCE_CREATED', 'resource', resource.id, null, resource, meta));
      return { status: 201, body: resource };
    });
  }
  updateResource(
    actor: Actor,
    resourceId: string,
    input: { branchId: string; typeId: string; name: string },
    meta: MutationMeta,
  ) {
    const staff = this.writer(actor, TO_BM);
    return this.mutate(staff, `PUT /resources/${resourceId}`, input, meta, async (tx) => {
      const before = await this.ownedResource(tx, staff, resourceId);
      const clean = {
        branchId: input.branchId,
        typeId: input.typeId,
        name: normalizeName(input.name),
      };
      await this.resourceTargets(tx, staff, clean, before);
      const resource = await tx.updateResource(resourceId, clean);
      await tx.audit(entry('RESOURCE_UPDATED', 'resource', resourceId, before, resource, meta));
      return { status: 200, body: resource };
    });
  }
  setResourceActive(actor: Actor, resourceId: string, isActive: boolean, meta: MutationMeta) {
    const staff = this.writer(actor, TO_BM);
    return this.mutate(
      staff,
      `PATCH /resources/${resourceId}/active`,
      { isActive },
      meta,
      async (tx) => {
        const before = await this.ownedResource(tx, staff, resourceId);
        const resource = await tx.updateResource(resourceId, { isActive });
        const action = isActive ? 'RESOURCE_SHOWN' : 'RESOURCE_HIDDEN';
        await tx.audit(entry(action, 'resource', resourceId, before, resource, meta));
        return { status: 200, body: resource };
      },
    );
  }
  setResourceStatus(actor: Actor, resourceId: string, status: ResourceStatus, meta: MutationMeta) {
    const staff = this.writer(actor, TO_BM);
    if (!resourceStatuses.includes(status))
      fail(400, 'VALIDATION_ERROR', 'Dữ liệu không hợp lệ', [
        { field: 'status', message: 'Trạng thái phải là AVAILABLE hoặc MAINTENANCE' },
      ]);
    return this.mutate(
      staff,
      `PATCH /resources/${resourceId}/status`,
      { status },
      meta,
      async (tx) => {
        const before = await this.ownedResource(tx, staff, resourceId);
        const resource = await tx.updateResource(resourceId, { status });
        await tx.audit(
          entry('RESOURCE_STATUS_CHANGED', 'resource', resourceId, before, resource, meta),
        );
        return { status: 200, body: resource };
      },
    );
  }
}

const typeInactive = (): never =>
  fail(409, 'RESOURCE_TYPE_INACTIVE', 'Loại tài nguyên đã ẩn, hãy hiện lại loại trước khi dùng');
/** Nhóm phải thuộc tenant (404); không chuyển dịch vụ sang nhóm đã ẩn, giữ nhóm cũ thì được. */
async function assertCategoryUsable(
  tx: CatalogTx,
  categoryId: string | null | undefined,
  current: string | null,
) {
  if (!categoryId) return;
  const category = (await tx.named('category', categoryId, true)) ?? notFound('nhóm dịch vụ');
  if (!category.isActive && categoryId !== current)
    fail(409, 'CATEGORY_INACTIVE', 'Nhóm dịch vụ đã ẩn, hãy chọn nhóm khác hoặc hiện lại nhóm');
}
const path = (kind: NamedKind) => (kind === 'category' ? 'service-categories' : 'resource-types');
const label = (kind: NamedKind) => (kind === 'category' ? 'CATEGORY' : 'RESOURCE_TYPE');
const entity = (kind: NamedKind) => (kind === 'category' ? 'service_category' : 'resource_type');
const what = (kind: NamedKind) => (kind === 'category' ? 'nhóm dịch vụ' : 'loại tài nguyên');
function entry(
  action: string,
  entityType: string,
  entityId: string,
  before: unknown,
  after: unknown,
  meta: MutationMeta,
) {
  return { action, entityType, entityId, before, after, requestId: meta.requestId };
}
