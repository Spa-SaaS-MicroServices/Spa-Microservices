import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import Redis from 'ioredis';
import type { Passwords, Tokens, LoginThrottle } from '../application/ports';
import { fail, publicUser, roles, type User } from '../domain/identity';

/** docs/02 "JWT/session đích": issuer/audience fixed; other services verify both. */
export const JWT_ISSUER = 'spa-identity';
export const JWT_AUDIENCE = 'spa-api';

export const passwords: Passwords = {
  hash: (value) => argon2.hash(value, { type: argon2.argon2id }),
  verify: (hash, value) => argon2.verify(hash, value),
};
export class JwtTokens implements Tokens {
  private jwt: JwtService;
  constructor(secret: string) {
    if (secret.length < 32) throw new Error('JWT_SECRET phải có ít nhất 32 ký tự');
    this.jwt = new JwtService({ secret });
  }
  sign(user: User) {
    // Whitelist the public claims: callers may pass an Account (password hash, isActive), and
    // anything spread here would be readable by every client holding the token.
    return this.jwt.sign(
      { ...publicUser(user), sub: user.id },
      { algorithm: 'HS256', expiresIn: 900, issuer: JWT_ISSUER, audience: JWT_AUDIENCE },
    );
  }
  verify(value: string): User {
    try {
      const payload = this.jwt.verify<User & { sub: string; exp: number }>(value, {
        algorithms: ['HS256'],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      });
      if (
        !payload.sub ||
        payload.sub !== payload.id ||
        !payload.exp ||
        !roles.includes(payload.role) ||
        !Number.isInteger(payload.tokenVersion)
      )
        throw new Error();
      return payload;
    } catch {
      return fail(401, 'UNAUTHENTICATED', 'Phiên đăng nhập không hợp lệ');
    }
  }
  random() {
    return randomBytes(48).toString('base64url');
  }
  hash(value: string) {
    return createHash('sha256').update(value).digest('hex');
  }
  uuid() {
    return randomUUID();
  }
}
export function verifyInternal(provided: string | undefined, expected: string) {
  const a = Buffer.from(provided ?? '');
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b))
    fail(401, 'UNAUTHENTICATED', 'Không thể xác thực yêu cầu nội bộ');
}
export class RedisLoginThrottle implements LoginThrottle {
  constructor(private redis: Redis) {}
  private key(value: string) {
    return `spa.identity.login.${value}`;
  }
  async locked(key: string) {
    return (await this.redis.exists(`${this.key(key)}.locked`)) === 1;
  }
  async failure(key: string) {
    await this.redis.eval(
      `
      local n = redis.call('INCR', KEYS[1])
      if n == 1 then redis.call('PEXPIRE', KEYS[1], 900000) end
      if n >= 5 then redis.call('SET', KEYS[2], '1', 'PX', 900000) end
      return n`,
      2,
      this.key(key),
      `${this.key(key)}.locked`,
    );
  }
  async reset(key: string) {
    await this.redis.del(this.key(key), `${this.key(key)}.locked`);
  }
}
