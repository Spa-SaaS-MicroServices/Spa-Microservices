import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { IdentityService } from '../application/identity-service';
import { fail } from '../domain/identity';
import { verifyInternal } from '../infrastructure/security';
import { LoginDto, ProfileDto, RefreshDto, RegisterDto, WalkInDto } from './dtos';

type Request = { headers: Record<string, string | undefined>; requestId?: string };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function uuid(value: string) {
  if (!uuidPattern.test(value)) fail(400, 'VALIDATION_ERROR', 'Mã định danh không hợp lệ');
  return value;
}
function key(value: string | undefined) {
  if (!value || value.length < 8 || value.length > 128)
    fail(400, 'VALIDATION_ERROR', 'Idempotency-Key phải dài 8 đến 128 ký tự');
  return value;
}
function pagination(query: Record<string, string>) {
  const page = Number(query.page ?? 1),
    pageSize = Number(query.pageSize ?? 20);
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 100 ||
    (page - 1) * pageSize > 2147483647
  )
    fail(400, 'VALIDATION_ERROR', 'Phân trang không hợp lệ');
  return { page, pageSize };
}
function queryKeys(query: Record<string, string>, allowed: string[]) {
  if (
    Object.keys(query).some((k) => !allowed.includes(k)) ||
    Object.values(query).some((v) => typeof v !== 'string')
  )
    fail(400, 'VALIDATION_ERROR', 'Tham số truy vấn không hợp lệ');
}
@Controller()
export class IdentityController {
  constructor(private identity: IdentityService) {}
  private requestId(req: Request) {
    return req.requestId ?? randomUUID();
  }
  private async actor(req: Request) {
    const authorization = req.headers.authorization;
    if (!authorization?.startsWith('Bearer ')) fail(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập');
    return this.identity.authenticate(authorization.slice(7));
  }
  private internal(req: Request) {
    verifyInternal(req.headers['x-internal-token'], process.env.INTERNAL_TOKEN!);
  }
  @Get('health') health() {
    return { status: 'ok', service: 'identity-service', mode: 'business' };
  }
  @Post('auth/login') @HttpCode(200) login(@Body() body: LoginDto) {
    return this.identity.login(body);
  }
  @Post('auth/register') register(@Body() body: RegisterDto) {
    return this.identity.register({ ...body, fullName: body.fullName.trim() });
  }
  @Post('auth/refresh') @HttpCode(200) refresh(@Body() body: RefreshDto) {
    return this.identity.refresh(body.refreshToken);
  }
  @Post('auth/logout') @HttpCode(204) async logout(
    @Req() req: Request,
    @Body() body: RefreshDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    await this.identity.logout(await this.actor(req), body.refreshToken, key(idempotencyKey));
  }
  @Get('auth/me') async me(@Req() req: Request) {
    return this.actor(req);
  }
  @Get('me/profile') async profile(@Req() req: Request) {
    return this.identity.profile(await this.actor(req));
  }
  @Put('me/profile') async updateProfile(
    @Req() req: Request,
    @Body() body: ProfileDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.identity.updateProfile(
      await this.actor(req),
      { ...body, fullName: body.fullName.trim() },
      key(idempotencyKey),
      this.requestId(req),
    );
  }
  @Get('public/tenants') tenants(@Query() query: Record<string, string>) {
    queryKeys(query, ['page', 'pageSize']);
    const { page, pageSize } = pagination(query);
    return this.identity.tenants(page, pageSize);
  }
  @Get('public/tenants/:subdomain') tenant(@Param('subdomain') subdomain: string) {
    return this.identity.tenant(subdomain, false);
  }
  @Get('internal/access-context/:userId') async context(
    @Req() req: Request,
    @Param('userId') userId: string,
    @Query() query: Record<string, string>,
  ) {
    this.internal(req);
    queryKeys(query, ['purpose']);
    const purpose = query.purpose ?? 'AUTHORIZATION';
    if (!['AUTHORIZATION', 'STAFF_LOOKUP'].includes(purpose))
      fail(400, 'VALIDATION_ERROR', 'Mục đích tra cứu không hợp lệ');
    return this.identity.context(await this.actor(req), uuid(userId), purpose);
  }
  @Get('internal/customers') async search(
    @Req() req: Request,
    @Query() query: Record<string, string>,
  ) {
    this.internal(req);
    queryKeys(query, ['tenantId', 'branchId', 'q', 'page', 'pageSize']);
    if (!/^0\d{9,10}$/.test(query.q ?? ''))
      fail(400, 'VALIDATION_ERROR', 'Chỉ hỗ trợ số điện thoại đầy đủ');
    return this.identity.search(
      await this.actor(req),
      {
        tenantId: uuid(query.tenantId ?? ''),
        branchId: uuid(query.branchId ?? ''),
        q: query.q,
        ...pagination(query),
      },
      this.requestId(req),
    );
  }
  @Get('internal/customers/:customerId') async customer(
    @Req() req: Request,
    @Param('customerId') customerId: string,
    @Query() query: Record<string, string>,
  ) {
    this.internal(req);
    queryKeys(query, ['tenantId', 'branchId', 'phone']);
    if (query.tenantId) uuid(query.tenantId);
    if (query.branchId) uuid(query.branchId);
    if (query.phone && !/^0\d{9,10}$/.test(query.phone))
      fail(400, 'VALIDATION_ERROR', 'Số điện thoại không hợp lệ');
    return this.identity.customer(
      await this.actor(req),
      uuid(customerId),
      query,
      this.requestId(req),
    );
  }
  @Post('internal/walk-in-customers') async walkIn(
    @Req() req: Request,
    @Body() body: WalkInDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    this.internal(req);
    return this.identity.walkIn(
      await this.actor(req),
      { ...body, fullName: body.fullName.trim() },
      key(idempotencyKey),
      this.requestId(req),
    );
  }
  @Get('internal/tenants/:tenantId') async internalTenant(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
  ) {
    this.internal(req);
    const actor = req.headers.authorization ? await this.actor(req) : undefined;
    return this.identity.tenant(uuid(tenantId), true, actor);
  }
}
