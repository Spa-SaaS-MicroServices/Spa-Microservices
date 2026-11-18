import { createHmac, timingSafeEqual } from 'node:crypto';
import { fail } from '../domain/errors';
import type { AccessPort, Actor, Role } from '../application/ports';

/*
 * Same verification as payment-service (no cross-service import allowed): HS256 access
 * token checked locally (fixed alg, signature, exp), then confirmed live with
 * identity /internal/access-context (architecture §4). No authorization cache in P0.
 */
const ROLES: readonly Role[] = [
  'SUPER_ADMIN',
  'TENANT_OWNER',
  'BRANCH_MANAGER',
  'RECEPTIONIST',
  'STAFF',
  'CUSTOMER',
];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIN_SECRET_LENGTH = 32;
const DEFAULT_TIMEOUT_MS = 3000;
const MAX_ATTEMPTS = 2;
const RETRY_BASE_MS = 50;
const RETRY_JITTER_MS = 100;

export interface AccessClaims {
  readonly sub: string;
  readonly role: Role;
  readonly tenantId: string | null;
  readonly branchId: string | null;
  readonly customerId: string | null;
  readonly tokenVersion: number;
  readonly exp: number;
}

const unauthenticated = (): never => fail(401, 'UNAUTHENTICATED', 'Phiên đăng nhập không hợp lệ');
const unavailable = (): never =>
  fail(503, 'DEPENDENCY_UNAVAILABLE', 'Dịch vụ xác thực tạm thời không khả dụng');
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const nullableUuid = (v: unknown): v is string | null =>
  v === null || (typeof v === 'string' && UUID.test(v));

function decodePart(part: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    return unauthenticated();
  }
  return isRecord(value) ? value : unauthenticated();
}

export function verifyAccessToken(token: string, secret: string, nowSeconds: number): AccessClaims {
  const parts = token.split('.');
  if (parts.length !== 3) unauthenticated();
  const [header, payload, signature] = parts;
  if (decodePart(header).alg !== 'HS256') unauthenticated();
  const expected = createHmac('sha256', secret).update(`${header}.${payload}`).digest();
  const given = Buffer.from(signature, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) unauthenticated();
  const c = decodePart(payload);
  const valid =
    typeof c.sub === 'string' &&
    UUID.test(c.sub) &&
    c.sub === c.id &&
    typeof c.exp === 'number' &&
    c.exp > nowSeconds &&
    ROLES.includes(c.role as Role) &&
    Number.isInteger(c.tokenVersion) &&
    nullableUuid(c.tenantId) &&
    nullableUuid(c.branchId) &&
    nullableUuid(c.customerId);
  if (!valid) unauthenticated();
  return {
    sub: c.sub as string,
    role: c.role as Role,
    tenantId: c.tenantId as string | null,
    branchId: c.branchId as string | null,
    customerId: c.customerId as string | null,
    tokenVersion: c.tokenVersion as number,
    exp: c.exp as number,
  };
}

export interface IdentityAccessConfig {
  readonly secret: string;
  readonly internalToken: string;
  readonly identityUrl: string;
  readonly timeoutMs?: number;
  readonly nowSeconds?: () => number;
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class HttpIdentityAccess implements AccessPort {
  private readonly timeoutMs: number;
  private readonly nowSeconds: () => number;

  constructor(private readonly config: IdentityAccessConfig) {
    if (config.secret.length < MIN_SECRET_LENGTH)
      throw new Error('JWT_SECRET phải có ít nhất 32 ký tự');
    if (config.internalToken.length < MIN_SECRET_LENGTH || config.internalToken === config.secret)
      throw new Error('INTERNAL_TOKEN phải riêng biệt và dài ít nhất 32 ký tự');
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.nowSeconds = config.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  }

  async authenticate(authorization: string | undefined, requestId: string): Promise<Actor> {
    if (!authorization?.startsWith('Bearer ')) fail(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập');
    const token = authorization.slice('Bearer '.length);
    const claims = verifyAccessToken(token, this.config.secret, this.nowSeconds());
    const context = await this.fetchContext(token, claims.sub, requestId);
    return this.toActor(claims, context);
  }

  private async fetchContext(token: string, userId: string, requestId: string): Promise<unknown> {
    const url = `${this.config.identityUrl}/internal/access-context/${encodeURIComponent(userId)}`;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      let response: Response;
      try {
        response = await fetch(url, {
          headers: {
            authorization: `Bearer ${token}`,
            'x-internal-token': this.config.internalToken,
            'x-request-id': requestId,
          },
          signal: AbortSignal.timeout(this.timeoutMs),
          // Never forward X-Internal-Token to a redirect target.
          redirect: 'error',
        });
      } catch {
        if (attempt < MAX_ATTEMPTS) await delay(RETRY_BASE_MS + Math.random() * RETRY_JITTER_MS);
        continue;
      }
      if (response.status >= 500) {
        await response.body?.cancel();
        if (attempt < MAX_ATTEMPTS) await delay(RETRY_BASE_MS + Math.random() * RETRY_JITTER_MS);
        continue;
      }
      if (response.status === 200) return response.json().catch(unavailable);
      return this.rejected(response);
    }
    return unavailable();
  }

  private async rejected(response: Response): Promise<never> {
    const body: unknown = await response.json().catch(() => null);
    const code = isRecord(body) ? body.code : null;
    if (response.status === 401 || response.status === 404) return unauthenticated();
    if (response.status === 403 && code === 'TENANT_SUSPENDED')
      return fail(403, 'TENANT_SUSPENDED', 'Spa đang bị đình chỉ hoạt động');
    if (response.status === 403) return fail(403, 'FORBIDDEN', 'Bạn không có quyền thực hiện');
    return unavailable();
  }

  private toActor(claims: AccessClaims, body: unknown): Actor {
    if (!isRecord(body) || !isRecord(body.user) || typeof body.isActive !== 'boolean')
      unavailable();
    const context = body as { user: Record<string, unknown>; tenant: unknown; isActive: boolean };
    const user = context.user;
    const consistent =
      context.isActive &&
      user.id === claims.sub &&
      user.role === claims.role &&
      user.tenantId === claims.tenantId &&
      user.branchId === claims.branchId &&
      user.customerId === claims.customerId &&
      user.tokenVersion === claims.tokenVersion;
    if (!consistent) unauthenticated();
    const tenant = isRecord(context.tenant) ? context.tenant : null;
    // A tenant-scoped caller must come with its live tenant status (fail closed).
    if (claims.tenantId && (!tenant || typeof tenant.status !== 'string')) unavailable();
    return {
      id: claims.sub,
      role: claims.role,
      tenantId: claims.tenantId,
      branchId: claims.branchId,
      customerId: claims.customerId,
      tenantStatus: tenant && typeof tenant.status === 'string' ? tenant.status : null,
    };
  }
}
