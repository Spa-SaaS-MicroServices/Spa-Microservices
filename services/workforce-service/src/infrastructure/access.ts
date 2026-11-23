import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Actor, IdentityPort, User } from '../application/scheduling-ports';
import { fail, roles, uuidPattern, type Role } from '../domain/scheduling';

const unauthorized = () => fail(401, 'UNAUTHENTICATED', 'Phiên đăng nhập không hợp lệ');
const minSecretLength = 32;

export function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const base64Url = /^[A-Za-z0-9_-]+$/;
export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && uuidPattern.test(value);
const nullableUuid = (value: unknown): value is string | null => value === null || isUuid(value);
const isRole = (value: unknown): value is Role => roles.includes(value as Role);

export function readUser(id: unknown, input: Record<string, unknown>): User | null {
  const { role, tenantId, branchId, customerId, tokenVersion } = input;
  if (
    !isUuid(id) ||
    !isRole(role) ||
    !nullableUuid(tenantId) ||
    !nullableUuid(branchId) ||
    !nullableUuid(customerId) ||
    typeof tokenVersion !== 'number' ||
    !Number.isSafeInteger(tokenVersion) ||
    tokenVersion < 1
  )
    return null;
  return { id, role, tenantId, branchId, customerId, tokenVersion };
}

function decode(part: string) {
  try {
    return record(JSON.parse(Buffer.from(part, 'base64url').toString('utf8')));
  } catch {
    return null;
  }
}

export function verifyJwt(token: string, secret: string, now: number): User {
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => !base64Url.test(part))) return unauthorized();
  const [head, payload, signature] = parts;
  const header = decode(head);
  if (header?.alg !== 'HS256') return unauthorized();
  const expected = createHmac('sha256', secret).update(`${head}.${payload}`).digest('base64url');
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !timingSafeEqual(actual, Buffer.from(expected))) {
    return unauthorized();
  }
  const claims = decode(payload);
  if (!claims) return unauthorized();
  const { sub, iss, aud, exp, nbf, iat } = claims;
  if (
    iss !== 'spa-identity' ||
    !(aud === 'spa-api' || (Array.isArray(aud) && aud.includes('spa-api'))) ||
    typeof exp !== 'number' ||
    !Number.isSafeInteger(exp) ||
    exp <= now ||
    typeof iat !== 'number' ||
    !Number.isSafeInteger(iat) ||
    iat > now ||
    (nbf !== undefined && (typeof nbf !== 'number' || !Number.isSafeInteger(nbf) || nbf > now)) ||
    (claims.id !== undefined && claims.id !== sub)
  )
    return unauthorized();
  return readUser(sub, claims) ?? unauthorized();
}

export class WorkforceAccess {
  constructor(
    private readonly identity: IdentityPort,
    private readonly jwtSecret: string,
    private readonly internalToken: string,
  ) {
    if (
      jwtSecret.length < minSecretLength ||
      internalToken.length < minSecretLength ||
      jwtSecret === internalToken
    ) {
      throw new Error('JWT_SECRET và INTERNAL_TOKEN phải khác nhau, mỗi giá trị ít nhất 32 ký tự');
    }
  }

  async authenticate(authorization: string | undefined, requestId: string): Promise<Actor> {
    if (!authorization?.startsWith('Bearer ')) return unauthorized();
    const token = authorization.slice(7);
    const claims = verifyJwt(token, this.jwtSecret, Math.floor(Date.now() / 1000));
    const { user, isActive, tenant } = await this.identity.accessContext(
      claims.id,
      'AUTHORIZATION',
      { token, requestId },
    );
    if (
      !isActive ||
      user.id !== claims.id ||
      user.role !== claims.role ||
      user.tenantId !== claims.tenantId ||
      user.branchId !== claims.branchId ||
      user.customerId !== claims.customerId ||
      user.tokenVersion !== claims.tokenVersion
    ) {
      return unauthorized();
    }
    if ((tenant?.id ?? null) !== user.tenantId) {
      fail(503, 'DEPENDENCY_UNAVAILABLE', 'Identity trả ngữ cảnh tenant không hợp lệ');
    }
    if (tenant?.status === 'SUSPENDED' && user.role !== 'TENANT_OWNER') {
      fail(403, 'TENANT_SUSPENDED', 'Spa đang tạm ngừng hoạt động');
    }
    return { ...user, tenantStatus: tenant?.status ?? null, token };
  }

  requireInternal(token: string | undefined) {
    const actual = Buffer.from(token ?? '');
    const expected = Buffer.from(this.internalToken);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) unauthorized();
  }
}
