import {
  Body,
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Param,
  Query,
  Req,
  Res,
  Headers,
  HttpCode,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { plainToInstance } from 'class-transformer';
import {
  validate,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  IsEmail,
  IsUUID,
  IsInt,
  Min,
  Max,
  IsBoolean,
  IsIn,
} from 'class-validator';
import { randomUUID } from 'node:crypto';
import { PlatformAdminService } from '../application/platform-admin-service';
import { IdentityService } from '../application/identity-service';
import { fail } from '../domain/identity';
import { assertPlatformAdmin } from '../domain/platform-admin';
import type { AdminQuery } from '../domain/platform-admin';
class Reason {
  @IsString() @Matches(/\S/) @MaxLength(500) reason!: string;
}
class ActionBody extends Reason {
  @IsIn(['approve', 'reject', 'suspend', 'resume']) action!:
    'approve' | 'reject' | 'suspend' | 'resume';
  @IsBoolean() verified!: boolean;
}
class ActiveBody extends Reason {
  @IsBoolean() isActive!: boolean;
}
class RenewBody extends Reason {
  @IsUUID('4') planId!: string;
}
class PlanBody extends Reason {
  @IsString() @Matches(/\S/) @MaxLength(120) name!: string;
  @IsString() @MaxLength(2000) description!: string;
  @IsInt() @Min(0) @Max(999999999) price!: number;
  @IsInt() @Min(1) @Max(366) periodDays!: number;
  @IsInt() @Min(1) @Max(10000) maxBranches!: number;
  @IsInt() @Min(1) @Max(100000) maxStaff!: number;
  @IsBoolean() isActive!: boolean;
}
class LegalBody {
  @IsString() @Matches(/\S/) @MaxLength(200) legalName!: string;
  @Matches(/^(\d{10}|\d{13})$/) taxCode!: string;
  @IsString() @Matches(/\S/) @MaxLength(500) address!: string;
  @IsString() @Matches(/\S/) @MaxLength(120) representativeName!: string;
  @IsString() @Matches(/\S/) @MaxLength(120) representativeTitle!: string;
  @Matches(/^0\d{9,10}$/) representativePhone!: string;
  @IsUUID('4') planId!: string;
}
class ApplicationBody extends LegalBody {
  @IsString() @Matches(/\S/) @MaxLength(120) name!: string;
  @Matches(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/) subdomain!: string;
  @IsEmail() @MaxLength(254) email!: string;
  @IsString() @MinLength(8) @MaxLength(128) password!: string;
}
class OwnerBody extends Reason {
  @IsUUID('4') tenantId!: string;
  @IsEmail() @MaxLength(254) email!: string;
  @IsString() @MinLength(8) @MaxLength(128) password!: string;
}
class StaffBody {
  @IsEmail() @MaxLength(254) email!: string;
  @IsString() @MinLength(8) @MaxLength(128) password!: string;
  @IsIn(['BRANCH_MANAGER', 'RECEPTIONIST', 'STAFF']) role!:
    'BRANCH_MANAGER' | 'RECEPTIONIST' | 'STAFF';
  @IsUUID('4') branchId!: string;
}
type Request = { headers: Record<string, string | undefined>; requestId?: string };
const upload = FileInterceptor('document', {
  // Busboy emits partsLimit when the counter reaches the configured value.
  // Two legitimate parts need a sentinel third; files/fields still cap each at one.
  limits: { fileSize: 10485760, files: 1, fields: 1, parts: 3 },
});
const uuid = (s: string) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s))
    fail(400, 'VALIDATION_ERROR', 'Mã định danh không hợp lệ');
  return s;
};
function key(req: Request) {
  const k = req.headers['idempotency-key'];
  if (!k || k.length < 8 || k.length > 128)
    fail(400, 'VALIDATION_ERROR', 'Idempotency-Key phải dài từ 8 đến 128 ký tự');
  return k;
}
function query(q: Record<string, string>, allowed: string[]): AdminQuery {
  if (
    Object.keys(q).some((k) => !['page', 'pageSize', ...allowed].includes(k)) ||
    Object.values(q).some((v) => typeof v !== 'string')
  )
    fail(400, 'VALIDATION_ERROR', 'Tham số truy vấn không hợp lệ');
  const page = Number(q.page ?? 1),
    pageSize = Number(q.pageSize ?? 20);
  if (
    !/^\d+$/.test(q.page ?? '1') ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !/^\d+$/.test(q.pageSize ?? '20') ||
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 100 ||
    (page - 1) * pageSize > 2147483647
  )
    fail(400, 'VALIDATION_ERROR', 'Phân trang không hợp lệ');
  if (q.q && q.q.length > 120) fail(400, 'VALIDATION_ERROR', 'Từ khóa quá dài');
  if (q.tenantId) uuid(q.tenantId);
  if (q.entityId) uuid(q.entityId);
  if (
    q.status &&
    !['PENDING', 'REJECTED', 'TRIAL', 'ACTIVE', 'PAST_DUE', 'SUSPENDED'].includes(q.status)
  )
    fail(400, 'VALIDATION_ERROR', 'Trạng thái không hợp lệ');
  if (q.isActive && !['true', 'false'].includes(q.isActive))
    fail(400, 'VALIDATION_ERROR', 'Trạng thái tài khoản không hợp lệ');
  return {
    ...q,
    page,
    pageSize,
    status: q.status as AdminQuery['status'],
    isActive: q.isActive === undefined ? undefined : q.isActive === 'true',
  };
}
async function application<T extends object>(
  body: Record<string, unknown>,
  file: { buffer: Buffer } | undefined,
  Type: new () => T,
) {
  if (Object.keys(body).length !== 1 || typeof body.application !== 'string' || !file)
    fail(400, 'VALIDATION_ERROR', 'Cần thông tin đăng ký và giấy phép ảnh/PDF');
  let raw: unknown;
  try {
    raw = JSON.parse(body.application);
  } catch {
    fail(400, 'VALIDATION_ERROR', 'Thông tin đăng ký không hợp lệ');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    fail(400, 'VALIDATION_ERROR', 'Thông tin đăng ký không hợp lệ');
  const data = plainToInstance(Type, raw);
  if ((await validate(data, { whitelist: true, forbidNonWhitelisted: true })).length)
    fail(400, 'VALIDATION_ERROR', 'Vui lòng kiểm tra các trường thông tin đăng ký');
  return data;
}
@Controller()
export class PlatformAdminController {
  constructor(
    private readonly admin: PlatformAdminService,
    private readonly identity: IdentityService,
  ) {}
  private actor(r: Request) {
    const auth = r.headers.authorization;
    if (!auth?.startsWith('Bearer ')) fail(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập');
    return this.identity.authenticate(auth.slice(7));
  }
  private rid(r: Request) {
    return r.requestId ?? randomUUID();
  }
  @Get('public/plans') publicPlans(@Query() q: Record<string, string>) {
    return this.admin.publicPlans(query(q, []));
  }
  @Post('tenant-applications') @UseInterceptors(upload) async register(
    @Req() r: Request,
    @Body() body: Record<string, unknown>,
    @UploadedFile() file: { buffer: Buffer } | undefined,
  ) {
    const i = await application(body, file, ApplicationBody);
    return this.admin.register(i, file!.buffer, key(r), this.rid(r));
  }
  @Get('tenant/me') async mine(@Req() r: Request) {
    const a = await this.actor(r);
    if (!a.tenantId) fail(403, 'FORBIDDEN', 'Tài khoản không thuộc spa');
    return this.admin.tenant(a, a.tenantId);
  }
  @Put('tenant/me/application') @UseInterceptors(upload) async resubmit(
    @Req() r: Request,
    @Body() body: Record<string, unknown>,
    @UploadedFile() file: { buffer: Buffer } | undefined,
  ) {
    const i = await application(body, file, LegalBody);
    return this.admin.resubmit(await this.actor(r), i, file!.buffer, key(r), this.rid(r));
  }
  private async download(r: Request, id: string, res: any) {
    const d = await this.admin.document(await this.actor(r), uuid(id));
    res.setHeader('Content-Type', d.mimeType);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="business-license.${d.mimeType === 'application/pdf' ? 'pdf' : d.mimeType === 'image/png' ? 'png' : 'jpg'}"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    res.send(Buffer.from(d.bytes));
  }
  @Get('tenant/me/legal-document') async myDocument(@Req() r: Request, @Res() res: any) {
    const a = await this.actor(r);
    if (a.role !== 'TENANT_OWNER' || !a.tenantId)
      fail(403, 'FORBIDDEN', 'Chỉ chủ spa được xem giấy phép');
    return this.download(r, a.tenantId, res);
  }
  @Get('tenant/me/history') async history(@Req() r: Request, @Query() q: Record<string, string>) {
    return this.admin.audit(await this.actor(r), query(q, ['action']));
  }
  @Get('admin/overview') async overview(@Req() r: Request) {
    return this.admin.overview(await this.actor(r));
  }
  @Get('admin/tenants') async tenants(@Req() r: Request, @Query() q: Record<string, string>) {
    return this.admin.tenants(await this.actor(r), query(q, ['q', 'status']));
  }
  @Get('admin/tenants/:id') async tenant(@Req() r: Request, @Param('id') id: string) {
    const a = await this.actor(r);
    assertPlatformAdmin(a);
    return this.admin.tenant(a, uuid(id));
  }
  @Get('admin/tenants/:id/legal-document') async document(
    @Req() r: Request,
    @Param('id') id: string,
    @Res() res: any,
  ) {
    assertPlatformAdmin(await this.actor(r));
    return this.download(r, id, res);
  }
  @Post('admin/tenants/:id/actions') @HttpCode(200) async action(
    @Req() r: Request,
    @Param('id') id: string,
    @Body() b: ActionBody,
  ) {
    return this.admin.tenantAction(
      await this.actor(r),
      uuid(id),
      b.action,
      b.reason,
      b.verified,
      key(r),
      this.rid(r),
    );
  }
  @Post('admin/tenants/:id/renewals') @HttpCode(200) async renew(
    @Req() r: Request,
    @Param('id') id: string,
    @Body() b: RenewBody,
  ) {
    return this.admin.renew(
      await this.actor(r),
      uuid(id),
      b.planId,
      b.reason,
      key(r),
      this.rid(r),
      r.headers.authorization!.slice(7),
    );
  }
  @Get('admin/owners') async owners(@Req() r: Request, @Query() q: Record<string, string>) {
    return this.admin.owners(await this.actor(r), query(q, ['q', 'tenantId', 'isActive']));
  }
  @Post('admin/owners') async createOwner(@Req() r: Request, @Body() b: OwnerBody) {
    return this.admin.createOwner(
      await this.actor(r),
      b.tenantId,
      b.email,
      b.password,
      b.reason,
      key(r),
      this.rid(r),
    );
  }
  @Patch('admin/owners/:id/active') async active(
    @Req() r: Request,
    @Param('id') id: string,
    @Body() b: ActiveBody,
  ) {
    return this.admin.setOwnerActive(
      await this.actor(r),
      uuid(id),
      b.isActive,
      b.reason,
      key(r),
      this.rid(r),
    );
  }
  @Post('admin/owners/:id/sessions') @HttpCode(200) async revoke(
    @Req() r: Request,
    @Param('id') id: string,
    @Body() b: Reason,
  ) {
    return this.admin.revokeOwnerSessions(
      await this.actor(r),
      uuid(id),
      b.reason,
      key(r),
      this.rid(r),
    );
  }
  @Get('admin/plans') async plans(@Req() r: Request, @Query() q: Record<string, string>) {
    return this.admin.plans(await this.actor(r), query(q, ['q', 'isActive']));
  }
  @Post('admin/plans') async createPlan(@Req() r: Request, @Body() b: PlanBody) {
    const { reason, ...i } = b;
    return this.admin.savePlan(await this.actor(r), null, i, reason, key(r), this.rid(r));
  }
  @Put('admin/plans/:id') async plan(
    @Req() r: Request,
    @Param('id') id: string,
    @Body() b: PlanBody,
  ) {
    const { reason, ...i } = b;
    return this.admin.savePlan(await this.actor(r), uuid(id), i, reason, key(r), this.rid(r));
  }
  @Get('admin/audit') async audit(@Req() r: Request, @Query() q: Record<string, string>) {
    return this.admin.audit(await this.actor(r), query(q, ['tenantId', 'entityId', 'action']));
  }
  @Get('tenant/staff-accounts') async staff(@Req() r: Request, @Query() q: Record<string, string>) {
    return this.admin.staffAccounts(await this.actor(r), query(q, ['q']));
  }
  @Post('tenant/staff-accounts') async createStaff(@Req() r: Request, @Body() b: StaffBody) {
    return this.admin.createStaff(
      await this.actor(r),
      b,
      key(r),
      this.rid(r),
      r.headers.authorization!.slice(7),
    );
  }
  @Patch('tenant/staff-accounts/:id/active') async staffActive(
    @Req() r: Request,
    @Param('id') id: string,
    @Body() b: ActiveBody,
  ) {
    return this.admin.staffActive(
      await this.actor(r),
      uuid(id),
      b.isActive,
      b.reason,
      key(r),
      this.rid(r),
    );
  }
}
