export const roles = [
  'SUPER_ADMIN',
  'TENANT_OWNER',
  'BRANCH_MANAGER',
  'RECEPTIONIST',
  'STAFF',
  'CUSTOMER',
] as const;
export type Role = (typeof roles)[number];
export interface User {
  id: string;
  email: string;
  role: Role;
  tenantId: string | null;
  branchId: string | null;
  customerId: string | null;
  tokenVersion: number;
}
export interface Account extends User {
  passwordHash: string;
  isActive: boolean;
}
export interface Tenant {
  id: string;
  name: string;
  subdomain: string;
  status: 'PENDING' | 'REJECTED' | 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED';
  taxRate: number;
  cancelWindowHours: number;
}
export interface Profile {
  id: string;
  fullName: string;
  phone: string;
  healthNotes: string | null;
}
export class IdentityError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
export function fail(status: number, code: string, message: string): never {
  throw new IdentityError(status, code, message);
}
export function publicUser(account: User): User {
  const { id, email, role, tenantId, branchId, customerId, tokenVersion } = account;
  return { id, email, role, tenantId, branchId, customerId, tokenVersion };
}
export function assertActive(account: Account) {
  if (!account.isActive) fail(401, 'UNAUTHENTICATED', 'Phiên đăng nhập không hợp lệ');
}
export function assertCounter(actor: User, tenantId = actor.tenantId, branchId = actor.branchId) {
  if (
    !['BRANCH_MANAGER', 'RECEPTIONIST'].includes(actor.role) ||
    !actor.tenantId ||
    !actor.branchId ||
    tenantId !== actor.tenantId ||
    branchId !== actor.branchId
  )
    fail(404, 'NOT_FOUND', 'Không tìm thấy dữ liệu');
}
export function assertStaffLookup(actor: User, target: User) {
  if (
    !['TENANT_OWNER', 'BRANCH_MANAGER'].includes(actor.role) ||
    !actor.tenantId ||
    target.tenantId !== actor.tenantId ||
    !['BRANCH_MANAGER', 'RECEPTIONIST', 'STAFF'].includes(target.role) ||
    (actor.role === 'BRANCH_MANAGER' && target.branchId !== actor.branchId)
  )
    fail(404, 'NOT_FOUND', 'Không tìm thấy dữ liệu');
}
