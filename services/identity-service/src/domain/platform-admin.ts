import { fail, type Tenant, type User } from './identity';
export interface PlanInput {
  name: string;
  description: string;
  price: number;
  periodDays: number;
  maxBranches: number;
  maxStaff: number;
  isActive: boolean;
}
export interface Plan extends PlanInput {
  id: string;
  createdAt: string;
  updatedAt: string;
}
export interface LegalInput {
  legalName: string;
  taxCode: string;
  address: string;
  representativeName: string;
  representativeTitle: string;
  representativePhone: string;
  planId: string;
}
export interface ApplicationInput extends LegalInput {
  name: string;
  subdomain: string;
  email: string;
  password: string;
}
export interface LegalProfile extends LegalInput {
  documentType: string;
  documentSize: number;
  verifiedAt: string | null;
  verifiedBy: string | null;
}
export interface StoredDocument {
  key: string;
  mimeType: string;
  size: number;
  sha256: string;
}
export interface Subscription {
  id: string;
  tenantId: string;
  planId: string;
  planName: string;
  price: number;
  periodDays: number;
  maxBranches: number;
  maxStaff: number;
  startAt: string;
  endAt: string;
  activatedAt: string;
  activatedBy: string;
}
export interface AdminTenant extends Tenant {
  createdAt: string;
  updatedAt: string;
  ownerCount: number;
  legal: LegalProfile | null;
  subscription: Subscription | null;
  suspensionReason: 'ADMIN' | 'EXPIRED' | null;
  reviewPending: boolean;
}
export interface AdminOwner {
  id: string;
  email: string;
  tenantId: string;
  tenantName: string;
  isActive: boolean;
  createdAt: string;
}
export interface StaffAccount extends AdminOwner {
  role: 'BRANCH_MANAGER' | 'RECEPTIONIST' | 'STAFF';
  branchId: string;
}
export interface AdminAudit {
  id: string;
  createdAt: string;
  actorId: string;
  actorEmail: string | null;
  tenantId: string | null;
  action: string;
  entityType: string;
  entityId: string;
  reason: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  requestId: string;
}
export interface AdminOverview {
  tenants: number;
  pendingTenants: number;
  activeTenants: number;
  suspendedTenants: number;
  owners: number;
  disabledOwners: number;
  activePlans: number;
  pendingReviews: number;
}
export interface AdminPage<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}
export interface AdminQuery {
  page: number;
  pageSize: number;
  q?: string;
  status?: Tenant['status'];
  tenantId?: string;
  isActive?: boolean;
  action?: string;
  entityId?: string;
}
export interface Entitlements {
  maxBranches: number | null;
  maxStaff: number | null;
  endAt: string | null;
}
export function assertPlatformAdmin(actor: User) {
  if (actor.role !== 'SUPER_ADMIN' || actor.tenantId !== null || actor.branchId !== null)
    fail(403, 'FORBIDDEN', 'Chỉ quản trị hệ thống được thực hiện thao tác này');
}
export function assertTenantManager(actor: User) {
  if (!['TENANT_OWNER', 'BRANCH_MANAGER'].includes(actor.role) || !actor.tenantId)
    fail(403, 'FORBIDDEN', 'Chỉ chủ spa hoặc quản lý chi nhánh được thực hiện thao tác này');
}
export function adminReason(value: string) {
  const reason = value.trim();
  if (!reason || reason.length > 500)
    fail(400, 'VALIDATION_ERROR', 'Lý do phải dài từ 1 đến 500 ký tự');
  return reason;
}
export function subscriptionEnd(now: Date, periodDays: number) {
  return new Date(now.getTime() + periodDays * 86400000);
}
export function assertTenantAction(
  tenant: AdminTenant,
  action: 'approve' | 'reject' | 'suspend' | 'resume',
  now: Date,
) {
  if (action === 'approve' || action === 'reject') {
    if (!tenant.reviewPending)
      fail(409, 'TENANT_INVALID_TRANSITION', 'Hồ sơ không ở trạng thái chờ duyệt');
    if (action === 'approve' && !tenant.legal)
      fail(409, 'LEGAL_DOCUMENT_REQUIRED', 'Chưa có hồ sơ pháp lý');
  } else if (action === 'suspend') {
    if (!['ACTIVE', 'TRIAL', 'PAST_DUE'].includes(tenant.status))
      fail(409, 'TENANT_INVALID_TRANSITION', 'Spa chưa hoạt động hoặc đã bị đình chỉ');
  } else {
    if (tenant.status !== 'SUSPENDED')
      fail(409, 'TENANT_INVALID_TRANSITION', 'Spa không ở trạng thái đình chỉ');
    if (
      tenant.legal &&
      (!tenant.subscription || Date.parse(tenant.subscription.endAt) <= now.getTime())
    )
      fail(409, 'SUBSCRIPTION_EXPIRED', 'Cần gia hạn gói trước khi mở lại');
  }
}
