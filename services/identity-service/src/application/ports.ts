import type { Account, Profile, Tenant, User } from '../domain/identity';
export interface RefreshRecord {
  id: string;
  userId: string;
  familyId: string;
  expiresAt: Date;
  revokedAt: Date | null;
}
export interface IdentityTransaction {
  accountByEmail(email: string): Promise<Account | null>;
  accountById(id: string): Promise<Account | null>;
  tenant(id: string): Promise<Tenant | null>;
  entitlements(
    tenantId: string,
    actor: User,
  ): Promise<{ maxBranches: number | null; maxStaff: number | null; endAt: string | null }>;
  register(input: {
    email: string;
    passwordHash: string;
    fullName: string;
    phone: string;
  }): Promise<Account>;
  refresh(hash: string): Promise<RefreshRecord | null>;
  addRefresh(userId: string, hash: string, familyId: string, expiresAt: Date): Promise<void>;
  revokeRefresh(id: string): Promise<void>;
  revokeFamily(userId: string, familyId: string): Promise<void>;
  profile(userId: string): Promise<Profile | null>;
  updateProfile(userId: string, input: Omit<Profile, 'id'>): Promise<Profile>;
  customer(
    id: string,
  ): Promise<{ id: string; fullName: string; phone: string; email: string | null } | null>;
  searchCustomers(
    phone: string,
    page: number,
    pageSize: number,
  ): Promise<{
    items: { id: string; fullName: string; phone: string; email: null }[];
    total: number;
  }>;
  walkIn(input: {
    fullName: string;
    phone: string;
  }): Promise<{ id: string; fullName: string; phone: string; email: null }>;
  tenants(page: number, pageSize: number): Promise<{ items: Tenant[]; total: number }>;
  tenantBySubdomain(subdomain: string): Promise<Tenant | null>;
  audit(actor: User, action: string, entityId: string, requestId: string): Promise<void>;
  idempotent<T>(
    actorId: string,
    operation: string,
    key: string,
    hash: string,
    status: number,
    work: () => Promise<T>,
  ): Promise<T>;
}
export interface IdentityStore {
  transaction<T>(work: (tx: IdentityTransaction) => Promise<T>): Promise<T>;
}
export interface Passwords {
  hash(value: string): Promise<string>;
  verify(hash: string, value: string): Promise<boolean>;
}
export interface Tokens {
  sign(user: User): string;
  verify(value: string): User;
  random(): string;
  hash(value: string): string;
  uuid(): string;
}
export interface LoginThrottle {
  locked(key: string): Promise<boolean>;
  failure(key: string): Promise<void>;
  reset(key: string): Promise<void>;
}
