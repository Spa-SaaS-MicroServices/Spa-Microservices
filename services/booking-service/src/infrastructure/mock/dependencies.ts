import type {
  AccessContext,
  CallContext,
  CatalogPlanningPort,
  Clock,
  CounterScope,
  CustomerSnapshot,
  IdentityPort,
  Page,
  TenantInfo,
  WorkforcePlanningPort,
} from '../../application/ports';
import { assertFullName, assertPhone, PHONE_PATTERN } from '../../domain/customer';
import { fail } from '../../domain/errors';
import type {
  CatalogPlanningSnapshot,
  PlanningScope,
  StaffPlanningSnapshot,
} from '../../domain/planning';
import {
  accessContextFromContract,
  catalogPlanningFromContract,
  customerFromContract,
  staffPlanningFromContract,
  tenantFromContract,
  type CatalogPlanningDto,
  type CustomerDto,
  type StaffPlanningDto,
  type TenantDto,
  type UserDto,
} from '../dependencies/contract-mappers';
import {
  fixtureId,
  MOCK_BRANCH_TENANT,
  MOCK_CUSTOMERS,
  MOCK_TENANTS,
  MOCK_USERS,
  mockCalendar,
  mockCatalogDays,
  mockStaffDays,
  type MockCalendar,
} from './fixtures';

/**
 * Fake in-memory cho catalog/workforce/identity theo đúng lỗi/status của contract, để booking
 * code và test độc lập (không chờ API thật, không cần pnpm mock). Không lưu xuống DB, không phải
 * nguồn sự thật. Snapshot trả về bị đóng băng sâu để phát hiện code vô tình sửa dữ liệu publish.
 */
function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function unavailable(service: string): never {
  return fail(503, 'DEPENDENCY_UNAVAILABLE', `Không kết nối được ${service}, vui lòng thử lại`);
}

abstract class Switchable {
  /** Đặt false để giả lập timeout/5xx → 503 DEPENDENCY_UNAVAILABLE. */
  available = true;
  readonly calls: { readonly operation: string; readonly context: CallContext }[] = [];
  protected record(operation: string, context: CallContext, service: string) {
    this.calls.push({ operation, context });
    if (!this.available) unavailable(service);
  }
}

function findDay<T extends PlanningScope>(
  days: readonly T[],
  branchTenant: ReadonlyMap<string, string>,
  scope: PlanningScope,
): T {
  if (branchTenant.get(scope.branchId) !== scope.tenantId)
    fail(404, 'NOT_FOUND', 'Không tìm thấy chi nhánh');
  return (
    days.find(
      (day) =>
        day.tenantId === scope.tenantId &&
        day.branchId === scope.branchId &&
        day.date === scope.date,
    ) ?? fail(409, 'PLANNING_DAY_NOT_PUBLISHED', 'Ngày này chưa được công bố lịch')
  );
}

export class InMemoryCatalogPlanning extends Switchable implements CatalogPlanningPort {
  private readonly days: readonly CatalogPlanningSnapshot[];
  constructor(
    days: readonly CatalogPlanningDto[],
    private readonly branchTenant: ReadonlyMap<string, string> = MOCK_BRANCH_TENANT,
  ) {
    super();
    this.days = deepFreeze(days.map(catalogPlanningFromContract));
  }
  async publishedDay(scope: PlanningScope, context: CallContext) {
    this.record('catalogPlanningDay', context, 'catalog-service');
    return findDay(this.days, this.branchTenant, scope);
  }
}

export class InMemoryWorkforcePlanning extends Switchable implements WorkforcePlanningPort {
  private readonly days: readonly StaffPlanningSnapshot[];
  constructor(
    days: readonly StaffPlanningDto[],
    private readonly branchTenant: ReadonlyMap<string, string> = MOCK_BRANCH_TENANT,
  ) {
    super();
    this.days = deepFreeze(days.map(staffPlanningFromContract));
  }
  async publishedDay(scope: PlanningScope, context: CallContext) {
    this.record('workforcePlanningDay', context, 'workforce-service');
    return findDay(this.days, this.branchTenant, scope);
  }
}

function notFound(message = 'Không tìm thấy dữ liệu'): never {
  return fail(404, 'NOT_FOUND', message);
}
const minimal = (customer: CustomerDto): CustomerSnapshot => ({
  ...customerFromContract(customer),
  email: null,
});

/**
 * Identity fake theo ADR14: tra SĐT chính xác trả id/fullName/phone với email=null; nhiều hồ sơ
 * cùng SĐT trả đủ theo trang; walk-in luôn tạo hồ sơ mới (idempotent theo key, không gộp phone).
 */
export class InMemoryIdentity extends Switchable implements IdentityPort {
  private readonly tenants = new Map<string, TenantDto>();
  private readonly users = new Map<string, UserDto>();
  private readonly customers: CustomerDto[];
  private readonly walkIns = new Map<string, { body: string; customer: CustomerDto }>();
  private walkInSequence = 0;

  constructor(
    tenants: readonly TenantDto[] = MOCK_TENANTS,
    users: readonly UserDto[] = MOCK_USERS,
    customers: readonly CustomerDto[] = MOCK_CUSTOMERS,
    private readonly branchTenant: ReadonlyMap<string, string> = MOCK_BRANCH_TENANT,
  ) {
    super();
    for (const tenant of tenants) this.tenants.set(tenant.id, tenant);
    for (const user of users) this.users.set(user.id, user);
    this.customers = customers.map((customer) => ({ ...customer }));
  }

  async accessContext(userId: string, context: CallContext): Promise<AccessContext> {
    this.record('getAccessContext', context, 'identity-service');
    const user =
      this.users.get(userId) ?? fail(401, 'UNAUTHENTICATED', 'Phiên đăng nhập không hợp lệ');
    const tenant = user.tenantId ? (this.tenants.get(user.tenantId) ?? null) : null;
    return accessContextFromContract({ user, tenant, isActive: true });
  }

  async tenant(tenantId: string, context: CallContext): Promise<TenantInfo> {
    this.record('getInternalTenant', context, 'identity-service');
    const tenant = this.tenants.get(tenantId);
    if (!tenant || tenant.status === 'PENDING' || tenant.status === 'REJECTED')
      notFound('Không tìm thấy spa');
    return tenantFromContract(tenant);
  }

  private assertCounterBranch(tenantId: string, branchId: string) {
    if (this.branchTenant.get(branchId) !== tenantId) notFound();
  }

  async customer(
    customerId: string,
    scope: CounterScope | null,
    context: CallContext,
  ): Promise<CustomerSnapshot> {
    this.record('getCustomer', context, 'identity-service');
    const customer = this.customers.find((candidate) => candidate.id === customerId) ?? notFound();
    if (!scope) return customerFromContract(customer);
    this.assertCounterBranch(scope.tenantId, scope.branchId);
    if (customer.phone !== scope.phone) notFound();
    return minimal(customer);
  }

  async searchCustomers(
    query: { tenantId: string; branchId: string; phone: string; page: number; pageSize: number },
    context: CallContext,
  ): Promise<Page<CustomerSnapshot>> {
    this.record('searchCustomers', context, 'identity-service');
    if (!PHONE_PATTERN.test(query.phone))
      fail(400, 'VALIDATION_ERROR', 'Chỉ tra cứu theo số điện thoại chính xác', [
        { field: 'q', message: 'Số điện thoại phải có 10–11 chữ số và bắt đầu bằng 0' },
      ]);
    this.assertCounterBranch(query.tenantId, query.branchId);
    const matches = this.customers.filter((customer) => customer.phone === query.phone);
    const start = (query.page - 1) * query.pageSize;
    return {
      items: matches.slice(start, start + query.pageSize).map(minimal),
      page: query.page,
      pageSize: query.pageSize,
      total: matches.length,
    };
  }

  async createWalkIn(
    input: { fullName: string; phone: string },
    idempotencyKey: string,
    context: CallContext,
  ): Promise<CustomerSnapshot> {
    this.record('createWalkIn', context, 'identity-service');
    const fullName = assertFullName(input.fullName);
    const phone = assertPhone(input.phone);
    const body = JSON.stringify({ fullName, phone });
    const replay = this.walkIns.get(idempotencyKey);
    if (replay) {
      if (replay.body !== body)
        fail(409, 'IDEMPOTENCY_CONFLICT', 'Mã yêu cầu đã dùng cho nội dung khác');
      return minimal(replay.customer);
    }
    const customer = { id: fixtureId('39', ++this.walkInSequence), fullName, phone, email: null };
    this.customers.push(customer);
    this.walkIns.set(idempotencyKey, { body, customer });
    return minimal(customer);
  }
}

export class FixedClock implements Clock {
  constructor(private instant: Date) {}
  now() {
    return new Date(this.instant.getTime());
  }
  advance(milliseconds: number) {
    this.instant = new Date(this.instant.getTime() + milliseconds);
  }
}

export interface MockDependencies {
  readonly calendar: MockCalendar;
  readonly clock: FixedClock;
  readonly catalog: InMemoryCatalogPlanning;
  readonly workforce: InMemoryWorkforcePlanning;
  readonly identity: InMemoryIdentity;
}

/** Bộ phụ thuộc mock dựng theo `now`: D=hôm nay(VN)+1 như seed local. */
export function createMockDependencies(now: Date = new Date()): MockDependencies {
  const calendar = mockCalendar(now);
  return {
    calendar,
    clock: new FixedClock(now),
    catalog: new InMemoryCatalogPlanning(mockCatalogDays(calendar)),
    workforce: new InMemoryWorkforcePlanning(mockStaffDays(calendar)),
    identity: new InMemoryIdentity(),
  };
}
