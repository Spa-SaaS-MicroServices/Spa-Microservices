import { DataSource, EntityManager, In, QueryFailedError } from 'typeorm';
import type { IdentityStore, IdentityTransaction } from '../../application/ports';
import { fail, type Account, type Profile, type Tenant, type User } from '../../domain/identity';
import {
  AuditRecord,
  IdempotencyRecord,
  ProfileRecord,
  RefreshRecord,
  TenantRecord,
  UserRecord,
} from './entities/records';

const publicStatuses: Tenant['status'][] = ['TRIAL', 'ACTIVE', 'PAST_DUE', 'SUSPENDED'];
const tenantDto = (row: TenantRecord): Tenant => ({
  id: row.id,
  name: row.name,
  subdomain: row.subdomain,
  status: row.status,
  taxRate: Number(row.taxRate),
  cancelWindowHours: row.cancelWindowHours,
});
const profileDto = (row: ProfileRecord): Profile => ({
  id: row.id,
  fullName: row.fullName,
  phone: row.phone,
  healthNotes: row.healthNotes,
});

export class Transaction implements IdentityTransaction {
  constructor(private manager: EntityManager) {}
  private async account(row: UserRecord | null): Promise<Account | null> {
    if (!row) return null;
    const profile = await this.manager.findOneBy(ProfileRecord, { userId: row.id });
    return {
      id: row.id,
      email: row.email,
      role: row.role,
      tenantId: row.tenantId,
      branchId: row.branchId,
      customerId: profile?.id ?? null,
      tokenVersion: row.tokenVersion,
      isActive: row.isActive,
      passwordHash: row.passwordHash,
    };
  }
  async accountByEmail(email: string) {
    return this.account(
      await this.manager
        .getRepository(UserRecord)
        .createQueryBuilder('u')
        .addSelect('u.passwordHash')
        .where('lower(u.email) = :email', { email })
        .getOne(),
    );
  }
  async accountById(id: string) {
    return this.account(
      await this.manager
        .getRepository(UserRecord)
        .createQueryBuilder('u')
        .addSelect('u.passwordHash')
        .where('u.id = :id', { id })
        .getOne(),
    );
  }
  async tenant(id: string) {
    const row = await this.manager.findOneBy(TenantRecord, { id });
    if (!row) return null;
    await this.manager.query("SELECT set_config('app.tenant_id',$1,true)", [id]);
    const [term] = await this.manager.query(
      'SELECT max(end_at) AS end_at FROM tenant_subscription WHERE tenant_id=$1',
      [id],
    );
    const result = tenantDto(row);
    if (
      term?.end_at &&
      new Date(term.end_at).getTime() <= Date.now() &&
      ['ACTIVE', 'TRIAL', 'PAST_DUE'].includes(result.status)
    )
      result.status = 'SUSPENDED';
    return result;
  }
  async entitlements(tenantId: string, actor: User) {
    await this.manager.query(
      "SELECT set_config('app.tenant_id',$1,true),set_config('app.role',$2,true)",
      [tenantId, actor.role],
    );
    const [r] = await this.manager.query(
      'SELECT max_branches,max_staff,end_at FROM tenant_subscription WHERE tenant_id=$1 AND start_at<=clock_timestamp() ORDER BY end_at DESC,id DESC LIMIT 1',
      [tenantId],
    );
    return {
      maxBranches: r?.max_branches ?? null,
      maxStaff: r?.max_staff ?? null,
      endAt: r?.end_at ? new Date(r.end_at).toISOString() : null,
    };
  }
  async register(input: { email: string; passwordHash: string; fullName: string; phone: string }) {
    const repository = this.manager.getRepository(UserRecord);
    const user = await repository.save(
      repository.create({
        email: input.email,
        passwordHash: input.passwordHash,
        role: 'CUSTOMER',
        tenantId: null,
        branchId: null,
        isActive: true,
        tokenVersion: 1,
      }),
    );
    await this.manager.save(
      ProfileRecord,
      this.manager.create(ProfileRecord, {
        userId: user.id,
        fullName: input.fullName,
        phone: input.phone,
        healthNotes: null,
      }),
    );
    return (await this.account(user))!;
  }
  async refresh(hash: string) {
    const repo = this.manager.getRepository(RefreshRecord);
    const initial = await repo.findOneBy({ tokenHash: hash });
    if (!initial) return null;
    // Serialize a whole family through its user row, including replay of an older token.
    await this.manager
      .getRepository(UserRecord)
      .createQueryBuilder('u')
      .where('u.id = :id', { id: initial.userId })
      .setLock('pessimistic_write')
      .getOne();
    return repo
      .createQueryBuilder('r')
      .where('r.tokenHash = :hash', { hash })
      .setLock('pessimistic_write')
      .getOne();
  }
  async addRefresh(userId: string, tokenHash: string, familyId: string, expiresAt: Date) {
    await this.manager.insert(RefreshRecord, {
      userId,
      tokenHash,
      familyId,
      expiresAt,
      revokedAt: null,
    });
  }
  async revokeRefresh(id: string) {
    await this.manager.update(RefreshRecord, { id }, { revokedAt: new Date() });
  }
  async revokeFamily(userId: string, familyId: string) {
    await this.manager.update(RefreshRecord, { userId, familyId }, { revokedAt: new Date() });
  }
  async profile(userId: string) {
    const row = await this.manager.findOneBy(ProfileRecord, { userId });
    return row ? profileDto(row) : null;
  }
  async updateProfile(userId: string, input: Omit<Profile, 'id'>) {
    const repo = this.manager.getRepository(ProfileRecord);
    const row = await repo
      .createQueryBuilder('p')
      .where('p.userId = :userId', { userId })
      .setLock('pessimistic_write')
      .getOne();
    if (!row) fail(404, 'NOT_FOUND', 'Không tìm thấy hồ sơ');
    return profileDto(await repo.save(Object.assign(row, input)));
  }
  async customer(id: string) {
    const row = await this.manager.findOneBy(ProfileRecord, { id });
    if (!row) return null;
    const user = row.userId ? await this.manager.findOneBy(UserRecord, { id: row.userId }) : null;
    return { id: row.id, fullName: row.fullName, phone: row.phone, email: user?.email ?? null };
  }
  async searchCustomers(phone: string, page: number, pageSize: number) {
    const [rows, total] = await this.manager.findAndCount(ProfileRecord, {
      where: { phone },
      order: { createdAt: 'ASC', id: 'ASC' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      items: rows.map((row) => ({
        id: row.id,
        fullName: row.fullName,
        phone: row.phone,
        email: null as null,
      })),
      total,
    };
  }
  async walkIn(input: { fullName: string; phone: string }) {
    const row = await this.manager.save(
      ProfileRecord,
      this.manager.create(ProfileRecord, { ...input, userId: null, healthNotes: null }),
    );
    return { id: row.id, fullName: row.fullName, phone: row.phone, email: null };
  }
  async tenants(page: number, pageSize: number) {
    const [rows, total] = await this.manager.findAndCount(TenantRecord, {
      where: { status: In(publicStatuses) },
      order: { createdAt: 'ASC', id: 'ASC' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      items: await Promise.all(rows.map(async (row) => (await this.tenant(row.id))!)),
      total,
    };
  }
  async tenantBySubdomain(subdomain: string) {
    const row = await this.manager.findOneBy(TenantRecord, {
      subdomain,
      status: In(publicStatuses),
    });
    return row ? this.tenant(row.id) : null;
  }
  async audit(actor: User, action: string, entityId: string, requestId: string) {
    // SET LOCAL using parameters: context never leaks into the connection pool.
    await this.manager.query(
      `SELECT set_config('app.user_id',$1,true), set_config('app.tenant_id',$2,true), set_config('app.role',$3,true)`,
      [actor.id, actor.tenantId ?? '', actor.role],
    );
    await this.manager.insert(AuditRecord, {
      tenantId: actor.tenantId,
      actorId: actor.id,
      action,
      entityId,
      entityType: action.split('.')[0],
      requestId,
      beforeData: null,
      afterData: { branchId: actor.branchId },
      reason: null,
    });
  }
  async idempotent<T>(
    actorId: string,
    operation: string,
    key: string,
    hash: string,
    status: number,
    work: () => Promise<T>,
  ): Promise<T> {
    // Nonblocking advisory lock handles concurrent inserts before a record is visible.
    const [lock] = await this.manager.query(
      'SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired',
      [JSON.stringify([actorId, operation, key])],
    );
    if (!lock.acquired) fail(409, 'REQUEST_IN_PROGRESS', 'Yêu cầu đang được xử lý');
    const repo = this.manager.getRepository(IdempotencyRecord);
    let record = await repo.findOneBy({ actorId, operation, key });
    if (record && record.expiresAt.getTime() > Date.now()) {
      if (record.requestHash !== hash)
        fail(409, 'IDEMPOTENCY_CONFLICT', 'Mã yêu cầu đã dùng cho nội dung khác');
      if (record.state !== 'DONE') fail(409, 'REQUEST_IN_PROGRESS', 'Yêu cầu đang được xử lý');
      return record.responseBody as T;
    }
    record = await repo.save(
      repo.create({
        ...record,
        actorId,
        operation,
        key,
        requestHash: hash,
        state: 'PENDING',
        responseStatus: null,
        responseBody: null,
        expiresAt: new Date(Date.now() + 86400000),
      }),
    );
    const result = await work();
    await repo.update(record.id, {
      state: 'DONE',
      responseStatus: status,
      responseBody: result as never,
    });
    return result;
  }
}

export class TypeormIdentityStore implements IdentityStore {
  constructor(private source: DataSource) {}
  async transaction<T>(work: (tx: IdentityTransaction) => Promise<T>): Promise<T> {
    try {
      return await this.source.transaction((manager) => work(new Transaction(manager)));
    } catch (error) {
      if (
        error instanceof QueryFailedError &&
        (error.driverError as { code?: string; constraint?: string }).code === '23505' &&
        (error.driverError as { constraint?: string }).constraint === 'users_email_unique'
      )
        fail(409, 'EMAIL_EXISTS', 'Email đã được đăng ký');
      throw error;
    }
  }
}
