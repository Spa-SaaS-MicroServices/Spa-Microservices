import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  ROLES,
  type AccessPort,
  type Actor,
  type IdentityPort,
  type Role,
} from '../application/ports';
import { fail } from '../domain/errors';

/**
 * Mọi request được bảo vệ: kiểm access JWT HS256 tại booking (thuật toán cố định, chữ ký, exp,
 * claim đúng kiểu), rồi đối chiếu live với identity /internal/access-context (architecture §4,
 * P0 không cache quyền). Claim lệch context, tài khoản inactive hoặc tokenVersion cũ → 401.
 * Architecture ghi issuer `spa-identity`/audience `spa-api`; identity 1.0.1 chưa phát hai claim
 * này nên chỉ kiểm khi có mặt (lệch giá trị vẫn bị từ chối).
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIN_SECRET_LENGTH = 32;
export const JWT_ISSUER = 'spa-identity';
export const JWT_AUDIENCE = 'spa-api';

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
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const nullableUuid = (value: unknown): value is string | null =>
  value === null || (typeof value === 'string' && UUID.test(value));

function decodePart(part: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    return unauthenticated();
  }
  return isRecord(value) ? value : unauthenticated();
}

function audienceMatches(aud: unknown): boolean {
  if (aud === undefined) return true;
  return aud === JWT_AUDIENCE || (Array.isArray(aud) && aud.includes(JWT_AUDIENCE));
}

export function verifyAccessToken(token: string, secret: string, nowSeconds: number): AccessClaims {
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => !part)) unauthenticated();
  const [header, payload, signature] = parts;
  const head = decodePart(header);
  if (head.alg !== 'HS256' || (head.typ !== undefined && head.typ !== 'JWT')) unauthenticated();
  const expected = createHmac('sha256', secret).update(`${header}.${payload}`).digest();
  const given = Buffer.from(signature, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) unauthenticated();
  const claims = decodePart(payload);
  const valid =
    typeof claims.sub === 'string' &&
    UUID.test(claims.sub) &&
    (claims.id === undefined || claims.id === claims.sub) &&
    typeof claims.exp === 'number' &&
    claims.exp > nowSeconds &&
    (claims.nbf === undefined || (typeof claims.nbf === 'number' && claims.nbf <= nowSeconds)) &&
    (claims.iss === undefined || claims.iss === JWT_ISSUER) &&
    audienceMatches(claims.aud) &&
    ROLES.includes(claims.role as Role) &&
    Number.isInteger(claims.tokenVersion) &&
    nullableUuid(claims.tenantId ?? null) &&
    nullableUuid(claims.branchId ?? null) &&
    nullableUuid(claims.customerId ?? null);
  if (!valid) unauthenticated();
  return {
    sub: claims.sub as string,
    role: claims.role as Role,
    tenantId: (claims.tenantId as string | null | undefined) ?? null,
    branchId: (claims.branchId as string | null | undefined) ?? null,
    customerId: (claims.customerId as string | null | undefined) ?? null,
    tokenVersion: claims.tokenVersion as number,
    exp: claims.exp as number,
  };
}

export interface JwtAccessConfig {
  readonly secret: string;
  readonly nowSeconds?: () => number;
}

export class JwtAccess implements AccessPort {
  private readonly nowSeconds: () => number;

  constructor(
    private readonly config: JwtAccessConfig,
    private readonly identity: IdentityPort,
  ) {
    if (config.secret.length < MIN_SECRET_LENGTH)
      throw new Error('JWT_SECRET phải có ít nhất 32 ký tự');
    this.nowSeconds = config.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  }

  async authenticate(authorization: string | undefined, requestId: string): Promise<Actor> {
    if (!authorization?.startsWith('Bearer ')) fail(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập');
    const token = authorization.slice('Bearer '.length).trim();
    const claims = verifyAccessToken(token, this.config.secret, this.nowSeconds());
    const context = await this.identity.accessContext(claims.sub, {
      requestId,
      bearerToken: token,
    });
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
    // Actor có tenant phải kèm trạng thái tenant live (fail closed cho SUSPENDED).
    if (claims.tenantId && context.tenant?.id !== claims.tenantId)
      fail(503, 'DEPENDENCY_UNAVAILABLE', 'Dịch vụ xác thực trả ngữ cảnh không hợp lệ');
    return {
      id: claims.sub,
      role: claims.role,
      tenantId: claims.tenantId,
      branchId: claims.branchId,
      customerId: claims.customerId,
      tenant: claims.tenantId ? context.tenant : null,
      bearerToken: token,
    };
  }
}
