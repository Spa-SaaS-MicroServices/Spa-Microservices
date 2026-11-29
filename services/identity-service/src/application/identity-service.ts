import {
  assertActive,
  assertCounter,
  assertStaffLookup,
  fail,
  publicUser,
  type User,
} from '../domain/identity';
import type { IdentityStore, IdentityTransaction, LoginThrottle, Passwords, Tokens } from './ports';

export class IdentityService {
  private readonly dummyHash: Promise<string>;
  constructor(
    private store: IdentityStore,
    private passwords: Passwords,
    private tokens: Tokens,
    private throttle: LoginThrottle,
  ) {
    this.dummyHash = this.passwords.hash(this.tokens.random());
  }
  private async sessionAllowed(tx: IdentityTransaction, actor: User) {
    if (!actor.tenantId || ['TENANT_OWNER', 'SUPER_ADMIN', 'CUSTOMER'].includes(actor.role))
      return true;
    const tenant = await tx.tenant(actor.tenantId);
    return !!tenant && ['TRIAL', 'ACTIVE', 'PAST_DUE'].includes(tenant.status);
  }
  private async issue(tx: IdentityTransaction, account: User, familyId = this.tokens.uuid()) {
    const refreshToken = this.tokens.random();
    await tx.addRefresh(
      account.id,
      this.tokens.hash(refreshToken),
      familyId,
      new Date(Date.now() + 7 * 86400000),
    );
    return {
      accessToken: this.tokens.sign(account),
      refreshToken,
      expiresIn: 900,
      user: publicUser(account),
    };
  }
  async login(input: { email: string; password: string; portal: 'ADMIN' | 'CUSTOMER' }) {
    const email = input.email.trim().toLowerCase();
    const key = this.tokens.hash(email);
    if (await this.throttle.locked(key))
      fail(429, 'ACCOUNT_LOCKED', 'Tài khoản tạm khóa, vui lòng thử lại sau 15 phút');
    const result = await this.store.transaction(async (tx) => {
      const account = await tx.accountByEmail(email);
      const valid = await this.passwords.verify(
        account?.passwordHash ?? (await this.dummyHash),
        input.password,
      );
      if (
        !account ||
        !valid ||
        !account.isActive ||
        (input.portal === 'CUSTOMER') !== (account.role === 'CUSTOMER')
      )
        return null;
      if (!(await this.sessionAllowed(tx, account))) return null;
      return this.issue(tx, account);
    });
    if (!result) {
      await this.throttle.failure(key);
      fail(401, 'INVALID_CREDENTIALS', 'Email hoặc mật khẩu không đúng');
    }
    await this.throttle.reset(key);
    return result;
  }
  async register(input: { email: string; password: string; fullName: string; phone: string }) {
    const passwordHash = await this.passwords.hash(input.password);
    return this.store.transaction(async (tx) => {
      const account = await tx.register({
        ...input,
        email: input.email.trim().toLowerCase(),
        passwordHash,
      });
      return this.issue(tx, account);
    });
  }
  async refresh(refreshToken: string) {
    // A replay must commit family revocation before returning the 401.
    const result = await this.store.transaction(async (tx) => {
      const record = await tx.refresh(this.tokens.hash(refreshToken));
      if (!record) return null;
      if (record.revokedAt) {
        await tx.revokeFamily(record.userId, record.familyId);
        return null;
      }
      const account = await tx.accountById(record.userId);
      if (record.expiresAt.getTime() <= Date.now() || !account?.isActive) return null;
      if (!(await this.sessionAllowed(tx, account))) return null;
      await tx.revokeRefresh(record.id);
      return this.issue(tx, account, record.familyId);
    });
    if (!result) fail(401, 'REFRESH_TOKEN_INVALID', 'Phiên đăng nhập đã hết hạn');
    return result;
  }
  async authenticate(accessToken: string): Promise<User> {
    const claims = this.tokens.verify(accessToken);
    return this.store.transaction(async (tx) => {
      const account = await tx.accountById(claims.id);
      if (!account || account.tokenVersion !== claims.tokenVersion)
        fail(401, 'UNAUTHENTICATED', 'Phiên đăng nhập không hợp lệ');
      assertActive(account);
      if (!(await this.sessionAllowed(tx, account)))
        fail(403, 'TENANT_SUSPENDED', 'Spa đang bị đình chỉ hoạt động');
      return publicUser(account);
    });
  }
  private async operational(tx: IdentityTransaction, actor: User) {
    if (!actor.tenantId) return;
    const tenant = await tx.tenant(actor.tenantId);
    if (!tenant) fail(404, 'NOT_FOUND', 'Không tìm thấy spa');
    if (tenant.status === 'SUSPENDED')
      fail(403, 'TENANT_SUSPENDED', 'Spa đang bị đình chỉ hoạt động');
    if (!['TRIAL', 'ACTIVE', 'PAST_DUE'].includes(tenant.status))
      fail(403, 'FORBIDDEN', 'Spa chưa được phép hoạt động');
  }
  async logout(actor: User, refreshToken: string, key: string) {
    return this.store.transaction((tx) =>
      tx.idempotent(actor.id, 'logout', key, this.tokens.hash(refreshToken), 204, async () => {
        const record = await tx.refresh(this.tokens.hash(refreshToken));
        if (record && record.userId === actor.id) await tx.revokeFamily(actor.id, record.familyId);
        return null;
      }),
    );
  }
  async profile(actor: User) {
    if (actor.role !== 'CUSTOMER') fail(403, 'FORBIDDEN', 'Chỉ khách hàng được xem hồ sơ cá nhân');
    return this.store.transaction(
      async (tx) => (await tx.profile(actor.id)) ?? fail(404, 'NOT_FOUND', 'Không tìm thấy hồ sơ'),
    );
  }
  async updateProfile(
    actor: User,
    input: { fullName: string; phone: string; healthNotes?: string | null },
    key: string,
    requestId: string,
  ) {
    if (actor.role !== 'CUSTOMER') fail(403, 'FORBIDDEN', 'Chỉ khách hàng được sửa hồ sơ cá nhân');
    return this.store.transaction((tx) =>
      tx.idempotent(
        actor.id,
        'updateProfile',
        key,
        this.tokens.hash(JSON.stringify(input)),
        200,
        async () => {
          const profile = await tx.updateProfile(actor.id, {
            ...input,
            healthNotes: input.healthNotes ?? null,
          });
          await tx.audit(actor, 'profile.updated', profile.id, requestId);
          return profile;
        },
      ),
    );
  }
  async context(actor: User, userId: string, purpose: string) {
    return this.store.transaction(async (tx) => {
      if (purpose === 'AUTHORIZATION' && userId !== actor.id)
        fail(404, 'NOT_FOUND', 'Không tìm thấy tài khoản');
      const target = await tx.accountById(userId);
      if (!target) fail(404, 'NOT_FOUND', 'Không tìm thấy tài khoản');
      if (purpose === 'STAFF_LOOKUP') assertStaffLookup(actor, target);
      return {
        user: publicUser(target),
        tenant: target.tenantId ? await tx.tenant(target.tenantId) : null,
        isActive: target.isActive,
        entitlements: target.tenantId
          ? await tx.entitlements(target.tenantId, actor)
          : { maxBranches: null, maxStaff: null, endAt: null },
      };
    });
  }
  async customer(
    actor: User,
    id: string,
    scope: { tenantId?: string; branchId?: string; phone?: string },
    requestId: string,
  ) {
    return this.store.transaction(async (tx) => {
      if (actor.role === 'CUSTOMER') {
        if (actor.customerId !== id) fail(404, 'NOT_FOUND', 'Không tìm thấy hồ sơ');
      } else {
        assertCounter(actor, scope.tenantId ?? null, scope.branchId ?? null);
        await this.operational(tx, actor);
      }
      const customer = await tx.customer(id);
      if (!customer || (actor.role !== 'CUSTOMER' && customer.phone !== scope.phone))
        fail(404, 'NOT_FOUND', 'Không tìm thấy hồ sơ');
      await tx.audit(actor, 'customer.lookup', id, requestId);
      return { ...customer, email: actor.role === 'CUSTOMER' ? customer.email : null };
    });
  }
  async search(
    actor: User,
    scope: { tenantId: string; branchId: string; q: string; page: number; pageSize: number },
    requestId: string,
  ) {
    assertCounter(actor, scope.tenantId, scope.branchId);
    return this.store.transaction(async (tx) => {
      await this.operational(tx, actor);
      const result = await tx.searchCustomers(scope.q, scope.page, scope.pageSize);
      await tx.audit(actor, 'customer.search', actor.id, requestId);
      return { ...result, page: scope.page, pageSize: scope.pageSize };
    });
  }
  async walkIn(
    actor: User,
    input: { fullName: string; phone: string },
    key: string,
    requestId: string,
  ) {
    assertCounter(actor);
    return this.store.transaction(async (tx) => {
      await this.operational(tx, actor);
      return tx.idempotent(
        actor.id,
        'walkIn',
        key,
        this.tokens.hash(JSON.stringify(input)),
        201,
        async () => {
          const customer = await tx.walkIn(input);
          await tx.audit(actor, 'customer.walk-in-created', customer.id, requestId);
          return customer;
        },
      );
    });
  }
  async tenants(page: number, pageSize: number) {
    return this.store.transaction(async (tx) => ({
      ...(await tx.tenants(page, pageSize)),
      page,
      pageSize,
    }));
  }
  async tenant(value: string, byId: boolean, actor?: User) {
    return this.store.transaction(async (tx) => {
      const tenant = byId ? await tx.tenant(value) : await tx.tenantBySubdomain(value);
      if (
        !tenant ||
        (!['TRIAL', 'ACTIVE', 'PAST_DUE', 'SUSPENDED'].includes(tenant.status) &&
          actor?.role !== 'SUPER_ADMIN' &&
          actor?.tenantId !== tenant.id)
      )
        fail(404, 'NOT_FOUND', 'Không tìm thấy spa');
      return tenant;
    });
  }
}
