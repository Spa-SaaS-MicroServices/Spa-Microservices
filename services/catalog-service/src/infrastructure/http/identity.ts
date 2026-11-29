import type {
  AccessContext,
  CallContext,
  IdentityPort,
  Role,
  TenantInfo,
  TenantStatus,
} from '../../application/ports';
import { ROLES } from '../../application/ports';
import { CatalogError, fail } from '../../domain/catalog';

/**
 * identity-service internal adapter (contracts README): X-Internal-Token + Bearer gốc (nếu có)
 * + x-request-id; timeout 3s; GET retry 1 lần có jitter; lỗi mạng/5xx/body sai hợp đồng → 503,
 * không giả dữ liệu. Không đi theo redirect để không lộ token nội bộ.
 */
const TIMEOUT_MS = 3000;
const MIN_TOKEN_LENGTH = 32;
const STATUSES: TenantStatus[] = [
  'PENDING',
  'REJECTED',
  'TRIAL',
  'ACTIVE',
  'PAST_DUE',
  'SUSPENDED',
];
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const nullableString = (value: unknown): value is string | null =>
  value === null || value === undefined || typeof value === 'string';
const unavailable = (): never =>
  fail(503, 'DEPENDENCY_UNAVAILABLE', 'Không kết nối được identity-service, vui lòng thử lại');

export class IdentityClient {
  private readonly baseUrl: string;
  constructor(
    baseUrl: string,
    private readonly internalToken: string,
    private readonly timeoutMs = TIMEOUT_MS,
  ) {
    if (internalToken.length < MIN_TOKEN_LENGTH)
      throw new Error('INTERNAL_TOKEN phải dài ít nhất 32 ký tự');
    if (!/^https?:\/\/[^/]+/.test(baseUrl)) throw new Error('IDENTITY_URL không hợp lệ');
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async get(path: string, context: CallContext, query?: Record<string, string>): Promise<unknown> {
    const headers: Record<string, string> = {
      accept: 'application/json',
      'x-internal-token': this.internalToken,
      'x-request-id': context.requestId,
    };
    if (context.bearerToken) headers.authorization = `Bearer ${context.bearerToken}`;
    const search = query ? `?${new URLSearchParams(query)}` : '';
    for (let attempt = 1; attempt <= 2; attempt++) {
      let response: Response;
      try {
        response = await fetch(`${this.baseUrl}${path}${search}`, {
          headers,
          signal: AbortSignal.timeout(this.timeoutMs),
          redirect: 'error',
        });
      } catch {
        if (attempt === 1) await new Promise((r) => setTimeout(r, 50 + Math.random() * 100));
        continue;
      }
      if (response.status >= 500) {
        await response.body?.cancel();
        if (attempt === 1) await new Promise((r) => setTimeout(r, 50 + Math.random() * 100));
        continue;
      }
      if (response.status === 200) return response.json().catch(unavailable);
      const body: unknown = await response.json().catch(() => null);
      if (response.status === 401) fail(401, 'UNAUTHENTICATED', 'Phiên đăng nhập không hợp lệ');
      // identity từ chối nhân sự tenant SUSPENDED bằng code riêng; giữ nguyên cho client.
      if (response.status === 403 && isRecord(body) && body.code === 'TENANT_SUSPENDED')
        fail(403, 'TENANT_SUSPENDED', 'Spa đang tạm ngừng hoạt động');
      if (response.status === 403)
        fail(403, 'FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này');
      if (response.status === 404) fail(404, 'NOT_FOUND', 'Không tìm thấy dữ liệu');
      return unavailable();
    }
    return unavailable();
  }
}

function tenantFrom(body: unknown): TenantInfo {
  if (
    !isRecord(body) ||
    typeof body.id !== 'string' ||
    !STATUSES.includes(body.status as TenantStatus)
  )
    throw new TypeError('tenant');
  return { id: body.id, status: body.status as TenantStatus };
}
function contract<T>(map: () => T): T {
  try {
    return map();
  } catch (error) {
    if (error instanceof CatalogError) throw error;
    return fail(503, 'DEPENDENCY_UNAVAILABLE', 'Dữ liệu từ identity-service không đúng hợp đồng');
  }
}

export class HttpIdentity implements IdentityPort {
  constructor(private readonly client: IdentityClient) {}

  async accessContext(userId: string, context: CallContext): Promise<AccessContext> {
    let body: unknown;
    try {
      body = await this.client.get(
        `/internal/access-context/${encodeURIComponent(userId)}`,
        context,
        {
          purpose: 'AUTHORIZATION',
        },
      );
    } catch (error) {
      // Tài khoản không còn = phiên không hợp lệ.
      if (error instanceof CatalogError && error.status === 404)
        fail(401, 'UNAUTHENTICATED', 'Phiên đăng nhập không hợp lệ');
      throw error;
    }
    return contract(() => {
      if (!isRecord(body) || !isRecord(body.user) || typeof body.isActive !== 'boolean')
        throw new TypeError('access-context');
      const user = body.user;
      if (
        typeof user.id !== 'string' ||
        !ROLES.includes(user.role as Role) ||
        !Number.isInteger(user.tokenVersion) ||
        !nullableString(user.tenantId) ||
        !nullableString(user.branchId) ||
        !nullableString(user.customerId)
      )
        throw new TypeError('user');
      return {
        user: {
          id: user.id,
          role: user.role as Role,
          tenantId: (user.tenantId as string | null | undefined) ?? null,
          branchId: (user.branchId as string | null | undefined) ?? null,
          customerId: (user.customerId as string | null | undefined) ?? null,
          tokenVersion: user.tokenVersion as number,
        },
        tenant: body.tenant
          ? {
              ...tenantFrom(body.tenant),
              maxBranches: (() => {
                if (body.entitlements === undefined) return null;
                if (!isRecord(body.entitlements)) throw new TypeError('entitlements');
                const limit = body.entitlements.maxBranches;
                if (limit !== null && (!Number.isInteger(limit) || Number(limit) < 1))
                  throw new TypeError('maxBranches');
                return limit as number | null;
              })(),
            }
          : null,
        isActive: body.isActive,
      };
    });
  }

  async tenant(tenantId: string, context: CallContext): Promise<TenantInfo> {
    let body: unknown;
    try {
      body = await this.client.get(`/internal/tenants/${encodeURIComponent(tenantId)}`, context);
    } catch (error) {
      if (error instanceof CatalogError && error.status === 404)
        fail(404, 'NOT_FOUND', 'Không tìm thấy spa');
      throw error;
    }
    const tenant = contract(() => tenantFrom(body));
    if (
      tenant.id !== tenantId ||
      !['TRIAL', 'ACTIVE', 'PAST_DUE', 'SUSPENDED'].includes(tenant.status)
    )
      fail(404, 'NOT_FOUND', 'Không tìm thấy spa');
    return tenant;
  }
}
