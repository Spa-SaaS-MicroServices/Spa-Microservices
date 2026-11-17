import type { OccupancyDraft, OccupancyRow } from '../domain/occupancy';
import type {
  CatalogPlanningSnapshot,
  PlanningScope,
  StaffPlanningSnapshot,
} from '../domain/planning';
import type { Interval, LocalDate } from '../domain/time';

/**
 * Port của booking. Adapter HTTP thật (catalog/workforce/identity) và fake in-memory cùng
 * implement các interface này; application/domain không biết transport hay TypeORM.
 */
export interface Clock {
  now(): Date;
}

/** Ngữ cảnh gọi service khác: requestId + JWT gốc của actor (service token do adapter giữ). */
export interface CallContext {
  readonly requestId: string;
  readonly bearerToken: string | null;
}

/**
 * Snapshot ngày đã publish, lấy TRƯỚC giao dịch DB (không HTTP khi đang giữ khóa).
 * Lỗi theo contract: 404 NOT_FOUND (branch ngoài tenant), 409 PLANNING_DAY_NOT_PUBLISHED,
 * 503 DEPENDENCY_UNAVAILABLE (timeout 3s/lỗi mạng/5xx; không giả danh sách slot rỗng).
 */
export interface CatalogPlanningPort {
  publishedDay(scope: PlanningScope, context: CallContext): Promise<CatalogPlanningSnapshot>;
}

export interface WorkforcePlanningPort {
  publishedDay(scope: PlanningScope, context: CallContext): Promise<StaffPlanningSnapshot>;
}

export const ROLES = [
  'SUPER_ADMIN',
  'TENANT_OWNER',
  'BRANCH_MANAGER',
  'RECEPTIONIST',
  'STAFF',
  'CUSTOMER',
] as const;
export type Role = (typeof ROLES)[number];
export type TenantStatus = 'PENDING' | 'REJECTED' | 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED';
/** Tenant được ghi booking mới; SUSPENDED chỉ cho khách đọc lịch cũ (ADR14). */
export const OPERATIONAL_TENANT_STATUSES: readonly TenantStatus[] = ['TRIAL', 'ACTIVE', 'PAST_DUE'];

export interface TenantInfo {
  readonly id: string;
  readonly name: string;
  readonly subdomain: string;
  readonly status: TenantStatus;
  readonly taxRate: number;
  readonly cancelWindowHours: number;
}

export interface ActorUser {
  readonly id: string;
  readonly email: string;
  readonly role: Role;
  readonly tenantId: string | null;
  readonly branchId: string | null;
  readonly customerId: string | null;
  readonly tokenVersion: number;
}

export interface AccessContext {
  readonly user: ActorUser;
  readonly tenant: TenantInfo | null;
  readonly isActive: boolean;
}

/** Hồ sơ khách tối thiểu (ADR14): quầy luôn nhận email=null. */
export interface CustomerSnapshot {
  readonly id: string;
  readonly fullName: string;
  readonly phone: string;
  readonly email: string | null;
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

/** Scope quầy khi đọc customer: tenant/branch phải khớp JWT và phone đúng hồ sơ. */
export interface CounterScope {
  readonly tenantId: string;
  readonly branchId: string;
  readonly phone: string;
}

export interface IdentityPort {
  /** GET /internal/access-context/{userId}?purpose=AUTHORIZATION — kiểm phiên mỗi request. */
  accessContext(userId: string, context: CallContext): Promise<AccessContext>;
  /** GET /internal/tenants/{tenantId}: status/tax/cancelWindowHours live, không cache. */
  tenant(tenantId: string, context: CallContext): Promise<TenantInfo>;
  /** GET /internal/customers/{id}: CUSTOMER chỉ chính mình (scope=null); quầy gửi CounterScope. */
  customer(
    customerId: string,
    scope: CounterScope | null,
    context: CallContext,
  ): Promise<CustomerSnapshot>;
  /** GET /internal/customers?q=<SĐT chính xác>: nhiều hồ sơ cùng SĐT trả theo trang. */
  searchCustomers(
    query: {
      readonly tenantId: string;
      readonly branchId: string;
      readonly phone: string;
      readonly page: number;
      readonly pageSize: number;
    },
    context: CallContext,
  ): Promise<Page<CustomerSnapshot>>;
  /** POST /internal/walk-in-customers: luôn tạo hồ sơ mới, không gộp theo SĐT. */
  createWalkIn(
    input: { readonly fullName: string; readonly phone: string },
    idempotencyKey: string,
    context: CallContext,
  ): Promise<CustomerSnapshot>;
}

/** Ngữ cảnh RLS đặt bằng set_config(..., true) trong từng giao dịch (architecture §2). */
export interface DbContext {
  readonly tenantId: string;
  readonly userId?: string | null;
  readonly role?: Role | null;
  readonly customerId?: string | null;
}

export interface OccupancyQuery {
  readonly range: Interval;
  readonly staffIds: readonly string[];
  readonly resourceIds: readonly string[];
}

/**
 * Authority chiếm chỗ duy nhất cho hold + appointment (BR09, booking AGENTS):
 * prepareDays (khóa tenant+ngày tăng dần, nhả hold hết hạn) → blocking → domain planner →
 * insert. Ràng buộc EXCLUDE trong DB là lớp chặn cuối; vi phạm được trả 409 SLOT_TAKEN.
 */
export interface OccupancyTransaction {
  readonly tenantId: string;
  /** Giờ của giao dịch DB: một nguồn thời gian cho planner, TTL hold và bước nhả hết hạn. */
  now(): Promise<Date>;
  /** Gọi đúng một lần mỗi giao dịch, với MỌI ngày cần ghi/nhả (ví dụ ngày cũ + mới khi đổi lịch). */
  prepareDays(dates: readonly LocalDate[]): Promise<{ readonly releasedExpired: number }>;
  /** Dòng còn chặn chỗ (chưa nhả, chưa hết hạn) của KTV/tài nguyên giao với khoảng thời gian. */
  blocking(query: OccupancyQuery): Promise<OccupancyRow[]>;
  /** Chỉ ghi vào ngày đã prepare; trùng chỗ → BookingError 409 SLOT_TAKEN. */
  insert(drafts: readonly OccupancyDraft[]): Promise<string[]>;
  /** Nhả mọi chỗ còn hiệu lực của hold hoặc của các item; chỉ trong ngày đã prepare. */
  release(
    owner: { readonly holdId: string } | { readonly itemIds: readonly string[] },
  ): Promise<number>;
}

export interface OccupancyStore {
  transaction<T>(context: DbContext, work: (tx: OccupancyTransaction) => Promise<T>): Promise<T>;
}
