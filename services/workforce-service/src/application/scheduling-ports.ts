import type {
  Planning,
  PlanningKey,
  PlanningStaff,
  PublishedDay,
  Role,
  Shift,
  ShiftInput,
  Staff,
  StaffInput,
  TenantStatus,
} from '../domain/scheduling';

export interface User {
  id: string;
  role: Role;
  tenantId: string | null;
  branchId: string | null;
  customerId: string | null;
  tokenVersion: number;
}

export interface Actor extends User {
  tenantStatus: TenantStatus | null;
  token: string;
}

export interface AccessContext {
  user: User;
  isActive: boolean;
  tenant: { id: string; status: TenantStatus } | null;
}

export interface CallContext {
  requestId: string;
  token?: string;
}

export interface IdentityPort {
  accessContext(
    userId: string,
    purpose: 'AUTHORIZATION' | 'STAFF_LOOKUP',
    context: CallContext,
  ): Promise<AccessContext>;
}

export interface CatalogPort {
  branch(tenantId: string, branchId: string, context: CallContext): Promise<{ isActive: boolean }>;
  publicBranchExists(tenantId: string, branchId: string, context: CallContext): Promise<boolean>;
  validateServices(
    tenantId: string,
    branchId: string,
    ids: readonly string[],
    context: CallContext,
  ): Promise<void>;
}

export interface PageInput {
  page: number;
  pageSize: number;
}

export interface DatePage extends PageInput {
  from: string;
  to: string;
}

export interface Page<T> extends PageInput {
  items: T[];
  total: number;
}

export interface Scope {
  role: Role | 'PLANNING_READER';
  tenantId: string;
  userId?: string;
}

export interface Mutation {
  actorId: string;
  operation: string;
  key: string;
  input: unknown;
  status: 200 | 201;
}

export interface AuditEntry {
  action: string;
  entity: 'staff_profile' | 'work_shift' | 'workforce_planning_day';
  entityId: string;
  requestId: string;
  before: unknown;
  after: unknown;
}

export interface SchedulingTransaction {
  listStaff(homeBranch: string | null, activeOnly: boolean, page: PageInput): Promise<Page<Staff>>;
  staffById(id: string, homeBranch: string | null, lock?: boolean): Promise<Staff | null>;
  createStaff(input: StaffInput): Promise<Staff>;
  updateStaff(id: string, input: StaffInput): Promise<Staff>;
  setStaffActive(id: string, active: boolean): Promise<Staff>;
  listShifts(
    query: DatePage,
    branchId: string | null,
    homeBranch: string | null,
    userId: string | null,
  ): Promise<Page<Shift>>;
  shiftById(id: string, homeBranch: string | null): Promise<Shift | null>;
  lockShift(id: string): Promise<void>;
  lockDays(dates: readonly string[]): Promise<void>;
  shiftDayFrozen(input: ShiftInput): Promise<boolean>;
  saveShift(input: ShiftInput, id?: string): Promise<Shift>;
  planning(date: string, branchId: string): Promise<Planning | null>;
  planningStaff(date: string, branchId: string): Promise<PlanningStaff[]>;
  publish(snapshot: Planning): Promise<PublishedDay & { id: string }>;
  listPlanning(branchId: string, query: DatePage): Promise<Page<PublishedDay>>;
  replay<T>(request: Mutation): Promise<{ body: T } | null>;
  once<T>(request: Mutation, action: () => Promise<T>): Promise<T>;
  audit(entry: AuditEntry): Promise<void>;
}

export interface SchedulingStore {
  transaction<T>(scope: Scope, work: (tx: SchedulingTransaction) => Promise<T>): Promise<T>;
}

export interface PlanningReader {
  readPlanning(key: PlanningKey, actor: Actor | null, requestId: string): Promise<Planning>;
}
