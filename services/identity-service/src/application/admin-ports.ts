import type {
  AdminAudit,
  AdminOverview,
  AdminOwner,
  AdminPage,
  AdminQuery,
  AdminTenant,
  ApplicationInput,
  Plan,
  PlanInput,
  StoredDocument,
  Subscription,
  LegalInput,
  Entitlements,
  StaffAccount,
} from '../domain/platform-admin';
import type { User } from '../domain/identity';
import type { IdentityTransaction } from './ports';
export interface AdminTransaction extends Pick<IdentityTransaction, 'idempotent'> {
  overview(): Promise<AdminOverview>;
  listTenants(q: AdminQuery): Promise<AdminPage<AdminTenant>>;
  tenant(id: string, lock?: boolean): Promise<AdminTenant | null>;
  owners(q: AdminQuery): Promise<AdminPage<AdminOwner>>;
  owner(id: string, lock?: boolean): Promise<AdminOwner | null>;
  setOwnerActive(id: string, active: boolean): Promise<AdminOwner>;
  revokeOwnerSessions(id: string): Promise<void>;
  createOwner(tenantId: string, email: string, passwordHash: string): Promise<AdminOwner>;
  plans(q: AdminQuery, publicOnly?: boolean): Promise<AdminPage<Plan>>;
  plan(id: string, lock?: boolean): Promise<Plan | null>;
  savePlan(id: string | null, input: PlanInput): Promise<Plan>;
  createApplication(
    actor: User,
    input: Omit<ApplicationInput, 'password'> & { passwordHash: string },
    document: StoredDocument,
  ): Promise<AdminTenant>;
  updateApplication(actor: User, input: LegalInput, document: StoredDocument): Promise<AdminTenant>;
  document(tenantId: string): Promise<StoredDocument | null>;
  tenantAction(
    id: string,
    action: 'approve' | 'reject' | 'suspend' | 'resume',
    actorId: string,
  ): Promise<AdminTenant>;
  renew(tenant: AdminTenant, plan: Plan, actorId: string): Promise<Subscription>;
  subscriptions(q: AdminQuery): Promise<AdminPage<Subscription>>;
  auditEntries(q: AdminQuery): Promise<AdminPage<AdminAudit>>;
  recordAudit(
    actor: User,
    action: string,
    entityType: string,
    entityId: string,
    reason: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
    requestId: string,
    tenantId?: string | null,
  ): Promise<void>;
  entitlements(tenantId: string): Promise<Entitlements>;
  staffAccounts(actor: User, q: AdminQuery): Promise<AdminPage<StaffAccount>>;
  createStaffAccount(
    actor: User,
    input: { email: string; passwordHash: string; role: StaffAccount['role']; branchId: string },
  ): Promise<StaffAccount>;
  staffActive(actor: User, id: string, active: boolean): Promise<StaffAccount>;
  notice(tenantId: string, kind: string, subject: string, message: string): Promise<void>;
}
export interface AdminStore {
  transaction<T>(actor: User, work: (tx: AdminTransaction) => Promise<T>): Promise<T>;
  expireSubscriptions(): Promise<number>;
}
export interface DocumentStore {
  put(bytes: Uint8Array): Promise<StoredDocument>;
  read(key: string): Promise<Uint8Array>;
  remove(key: string): Promise<void>;
}
export interface AdminCatalogPort {
  branch(id: string, tenantId: string, token: string): Promise<void>;
  usage(tenantId: string, token: string): Promise<{ activeBranches: number }>;
}
