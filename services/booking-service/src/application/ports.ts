import type { AppointmentStatus, ChangeKind } from '../domain/appointment';
import type {
  AppointmentItemSnapshot,
  AppointmentSnapshot,
  HistoryEntry,
  HoldSnapshot,
} from '../domain/model';
import type { CustomerQuery } from '../domain/customer';
import type { OccupancyDraft, OccupancyRow } from '../domain/occupancy';
import type {
  CatalogPlanningSnapshot,
  PlanningDay,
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
  /** Giờ DB hiện tại tại lúc gọi, kể cả sau khi chờ khóa; không dùng mốc bắt đầu transaction. */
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

/**
 * Người gọi đã xác thực: JWT HS256 kiểm tại booking + access-context live của identity mỗi
 * request (architecture §4, không cache). `tenant` là trạng thái live (null với CUSTOMER).
 */
export interface Actor {
  readonly id: string;
  readonly role: Role;
  readonly tenantId: string | null;
  readonly branchId: string | null;
  readonly customerId: string | null;
  readonly tenant: TenantInfo | null;
  /** JWT gốc, chỉ để forward khi gọi service khác thay mặt actor. */
  readonly bearerToken: string;
}

export interface AccessPort {
  /** 401 UNAUTHENTICATED khi thiếu/sai token hoặc lệch access-context; 503 khi identity lỗi. */
  authenticate(authorization: string | undefined, requestId: string): Promise<Actor>;
}

/** Kết quả HTTP của một mutation; được lưu nguyên trong idempotency_record để replay. */
export interface Outcome<T> {
  readonly status: number;
  readonly body: T;
}

/** unique(actor, operation, key) + SHA-256 nội dung yêu cầu (contracts README "Idempotency"). */
export interface IdempotencyRequest {
  readonly actorId: string;
  readonly operation: string;
  readonly key: string;
  readonly hash: string;
}

export const OUTBOX_DESTINATIONS = ['notification', 'workforce', 'payment'] as const;
export type OutboxDestination = (typeof OUTBOX_DESTINATIONS)[number];

/** Dòng outbox_event: cột envelope + `payload` của event (dispatcher dựng lại envelope). */
export interface OutboxEvent {
  readonly eventId: string;
  readonly type:
    | 'appointment.created.v1'
    | 'appointment.rescheduled.v1'
    | 'appointment.cancelled.v1'
    | 'appointment.item-completed.v1'
    | 'appointment.completed.v1';
  readonly aggregateId: string;
  readonly aggregateVersion: number;
  readonly occurredAt: Date;
  readonly tenantId: string;
  readonly requestId: string;
  readonly payload: Record<string, unknown>;
  readonly destinations: readonly OutboxDestination[];
}

/** audit_log append-only; không ghi token/SĐT/email hay dữ liệu thừa. */
export interface AuditEntry {
  readonly actorId: string;
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly before: Record<string, unknown> | null;
  readonly after: Record<string, unknown> | null;
  readonly reason: string | null;
  readonly requestId: string;
}

export interface HistoryDraft {
  readonly appointmentId: string;
  readonly kind: ChangeKind;
  readonly fromStatus: AppointmentStatus | null;
  readonly toStatus: AppointmentStatus;
  readonly actorId: string;
  readonly reason: string | null;
}

/** Hold đọc dưới khóa: thêm `holdsOccupancy` sau khi prepareDays đã nhả chỗ hết hạn. */
export interface LockedHold extends HoldSnapshot {
  readonly holdsOccupancy: boolean;
}

/**
 * Giao dịch nghiệp vụ booking trên cùng một transaction DB với occupancy: mutation, history,
 * outbox, audit và idempotency_record commit hoặc rollback cùng nhau (BR10, events.md §2).
 */
export interface BookingTransaction extends OccupancyTransaction {
  /** Khóa thử (actor, operation, key); replay DONE trả kết quả cũ, khác nội dung → 409. */
  idempotent<T>(request: IdempotencyRequest, work: () => Promise<Outcome<T>>): Promise<Outcome<T>>;
  /** Lưu snapshot ngày đã dùng (bất biến); revision khác bản đã lưu → 503. Gọi sau prepareDays. */
  savePlanningSnapshot(day: PlanningDay): Promise<void>;
  insertHold(hold: HoldSnapshot): Promise<void>;
  /** SELECT … FOR UPDATE trong tenant của giao dịch; gọi sau prepareDays (thứ tự khóa cố định). */
  lockHold(holdId: string): Promise<LockedHold | null>;
  consumeHold(holdId: string): Promise<void>;
  /** Số thứ tự mã lịch trong ngày VN của tenant; chỉ gọi khi đã khóa ngày đó. */
  nextAppointmentSequence(date: LocalDate): Promise<number>;
  /** Snapshot khách từ lịch gần nhất của chính khách tại branch (ADR14: chỉ trong scope branch). */
  branchCustomer(branchId: string, customerId: string): Promise<CustomerSnapshot | null>;
  insertAppointment(appointment: AppointmentSnapshot): Promise<void>;
  /** Khóa ngày trước, rồi row lịch; application kiểm lại ngày/scope dưới khóa. */
  lockAppointment(appointmentId: string): Promise<AppointmentSnapshot | null>;
  updateAppointment(appointment: AppointmentSnapshot, previousVersion: number): Promise<void>;
  /** Ánh xạ userId → staff profile qua snapshot workforce đã dùng, không giả hai ID bằng nhau. */
  staffOwnsItem(itemId: string, userId: string): Promise<boolean>;
  appendHistory(entry: HistoryDraft): Promise<void>;
  appendOutbox(event: OutboxEvent): Promise<void>;
  appendAudit(entry: AuditEntry): Promise<void>;
}

export interface Pagination {
  readonly page: number;
  readonly pageSize: number;
}
export interface AppointmentLookup {
  readonly appointmentId?: string;
  readonly itemId?: string;
  readonly branchId?: string;
  readonly staffUserId?: string;
}
export interface AppointmentList extends Pagination {
  readonly branchId?: string;
  readonly range?: Interval;
}
export interface AssignedItem {
  readonly item: AppointmentItemSnapshot;
  readonly appointment: AppointmentSnapshot;
}

export interface BookingStore {
  transaction<T>(context: DbContext, work: (tx: BookingTransaction) => Promise<T>): Promise<T>;
  /** Hold của chính khách (RLS theo app.customer_id, chưa cần tenant context); không khóa. */
  customerHold(customerId: string, holdId: string): Promise<HoldSnapshot | null>;
  /** Kiểm replay trước khi gọi phụ thuộc; khác nội dung → 409 IDEMPOTENCY_CONFLICT. */
  storedOutcome(request: IdempotencyRequest): Promise<Outcome<unknown> | null>;
  appointment(context: DbContext, lookup: AppointmentLookup): Promise<AppointmentSnapshot | null>;
  appointments(context: DbContext, query: AppointmentList): Promise<Page<AppointmentSnapshot>>;
  history(context: DbContext, appointmentId: string, page: Pagination): Promise<Page<HistoryEntry>>;
  assignedItems(
    context: DbContext,
    userId: string,
    query: Pagination & { readonly range: Interval },
  ): Promise<Page<AssignedItem>>;
  searchBranchCustomers(
    context: DbContext,
    query: Pagination & { readonly branchId: string; readonly query: CustomerQuery },
  ): Promise<Page<CustomerSnapshot>>;
}
