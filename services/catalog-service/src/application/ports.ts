import type {
  Branch,
  CatalogPlanning,
  BranchConfig,
  Requirement,
  Resource,
  ResourceStatus,
  ServiceConfig,
} from '../domain/catalog';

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
export interface TenantInfo {
  id: string;
  status: TenantStatus;
  maxBranches?: number | null;
}
export interface Actor {
  id: string;
  role: Role;
  tenantId: string | null;
  branchId: string | null;
  tenant: TenantInfo | null;
  bearerToken: string;
}
export interface CallContext {
  requestId: string;
  bearerToken?: string;
}
export interface AccessContext {
  user: {
    id: string;
    role: Role;
    tenantId: string | null;
    branchId: string | null;
    customerId: string | null;
    tokenVersion: number;
  };
  tenant: TenantInfo | null;
  isActive: boolean;
}
/** identity-service internal APIs (ADR11). */
export interface IdentityPort {
  accessContext(userId: string, context: CallContext): Promise<AccessContext>;
  /** Public directory resolve; 404 (CatalogError) for PENDING/REJECTED/unknown tenant. */
  tenant(tenantId: string, context: CallContext): Promise<TenantInfo>;
}
export interface AccessPort {
  authenticate(authorization: string | undefined, requestId: string): Promise<Actor>;
}
export interface Clock {
  now(): Date;
}

export interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}
export interface PageQuery {
  page: number;
  pageSize: number;
}
export interface ListFilter extends PageQuery {
  q?: string;
  branchId?: string;
}

export interface Named {
  id: string;
  name: string;
  isActive: boolean;
}
export type NamedKind = 'category' | 'resourceType';
export interface Service extends ServiceConfig {
  id: string;
  tenantId: string;
  basePrice: number;
  isActive: boolean;
}
export interface Outcome<T> {
  status: number;
  body: T;
}
export interface IdempotencyRequest {
  actorId: string;
  operation: string;
  key: string;
  hash: string;
}
export interface AuditEntry {
  action: string;
  entityType: string;
  entityId: string;
  before: unknown;
  after: unknown;
  requestId: string;
}

/** Transaction with `app.tenant_id`/`app.user_id` set locally (RLS). */
export interface CatalogTx {
  idempotent<T>(request: IdempotencyRequest, work: () => Promise<Outcome<T>>): Promise<Outcome<T>>;
  audit(entry: AuditEntry): Promise<void>;

  listBranches(filter: ListFilter, onlyActive?: boolean): Promise<Page<Branch>>;
  branch(id: string, lock?: boolean): Promise<Branch | null>;
  insertBranch(input: BranchConfig): Promise<Branch>;
  assertBranchCapacity(limit: number): Promise<void>;
  updateBranch(id: string, input: Partial<BranchConfig> & { isActive?: boolean }): Promise<Branch>;

  listNamed(kind: NamedKind, filter: ListFilter): Promise<Page<Named>>;
  named(kind: NamedKind, id: string, lock?: boolean): Promise<Named | null>;
  insertNamed(kind: NamedKind, name: string): Promise<Named>;
  updateNamed(
    kind: NamedKind,
    id: string,
    input: { name?: string; isActive?: boolean },
  ): Promise<Named>;

  listServices(filter: ListFilter, at: Date, onlyActive?: boolean): Promise<Page<Service>>;
  service(id: string, at: Date, lock?: boolean): Promise<Service | null>;
  insertService(input: ServiceConfig, at: Date, actorId: string): Promise<Service>;
  updateService(
    id: string,
    input: Partial<ServiceConfig> & { isActive?: boolean },
    at: Date,
    actorId: string,
  ): Promise<Service>;

  listResources(filter: ListFilter): Promise<Page<Resource>>;
  resource(id: string, lock?: boolean): Promise<Resource | null>;
  insertResource(input: { branchId: string; typeId: string; name: string }): Promise<Resource>;
  updateResource(
    id: string,
    input: {
      branchId?: string;
      typeId?: string;
      name?: string;
      isActive?: boolean;
      status?: ResourceStatus;
    },
  ): Promise<Resource>;

  requirements(serviceId: string): Promise<Requirement[]>;
  replaceRequirements(serviceId: string, items: Requirement[]): Promise<Requirement[]>;

  /** Serializes publishes of one tenant-branch-day inside the transaction (T-M2-D3). */
  lockPlanningDay(branchId: string, date: string): Promise<void>;
  planningDay(branchId: string, date: string): Promise<StoredPlanningDay | null>;
  /** Builds the snapshot from master data visible to this transaction. */
  buildSnapshot(
    branchId: string,
    date: string,
    revision: number,
    priceAt: Date,
  ): Promise<CatalogPlanning | null>;
  /** INSERT only; an existing row for the day → CatalogError 409 PLANNING_DAY_PUBLISHED. */
  insertPlanningDay(snapshot: CatalogPlanning): Promise<PublishedDay>;
  listPlanningDays(
    branchId: string,
    from: string,
    to: string,
    page: PageQuery,
  ): Promise<Page<PublishedDay>>;
}
export interface PublishedDay {
  branchId: string;
  date: string;
  revision: number;
  publishedAt: string;
}
export interface StoredPlanningDay {
  day: PublishedDay;
  snapshot: CatalogPlanning;
}
export interface CatalogStore {
  run<T>(
    context: { tenantId: string; userId: string | null },
    work: (tx: CatalogTx) => Promise<T>,
    options?: { readOnly?: boolean; isolation?: 'REPEATABLE READ' },
  ): Promise<T>;
}
