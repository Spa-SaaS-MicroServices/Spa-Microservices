import { Body, Controller, Get, Headers, Param, Post, Query, Req, Res } from '@nestjs/common';
import { PlanningService } from '../application/planning-service';
import { invalid, idempotencyKey, pageQuery, queryKeys, uuid } from './requests';
import type { Request, Response } from './controller';

type Query = Record<string, unknown>;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
function date(value: unknown, field: string): string {
  if (typeof value !== 'string' || !DATE.test(value))
    invalid([{ field, message: 'Phải là ngày YYYY-MM-DD' }]);
  return value;
}
function publishBody(body: unknown): string {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    invalid([{ field: 'body', message: 'Phải là đối tượng JSON' }]);
  const extra = Object.keys(body).filter((key) => key !== 'date');
  if (extra.length) invalid(extra.map((field) => ({ field, message: 'Trường không được hỗ trợ' })));
  return date((body as { date?: unknown }).date, 'date');
}

/** Publish/list planning days, internal reads for booking/workforce, public storefront reads. */
@Controller()
export class PlanningController {
  constructor(private readonly planning: PlanningService) {}
  @Get('internal/tenants/:tenantId/usage')
  usage(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Headers('x-internal-token') token: string | undefined,
    @Query() query: Query,
  ) {
    queryKeys(query, []);
    return this.planning.internalUsage(
      token,
      req.headers.authorization,
      req.requestId,
      uuid(tenantId, 'tenantId'),
    );
  }

  @Post('branches/:branchId/planning-days')
  async publish(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('branchId') branchId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    const actor = await this.planning.authenticate(req.headers.authorization, req.requestId);
    const id = uuid(branchId, 'branchId');
    const day = publishBody(body);
    const outcome = await this.planning.publishDay(actor, id, day, {
      idempotencyKey: idempotencyKey(key),
      requestId: req.requestId,
    });
    res.status(outcome.status);
    return outcome.body;
  }

  @Get('branches/:branchId/planning-days')
  async list(@Req() req: Request, @Param('branchId') branchId: string, @Query() query: Query) {
    const actor = await this.planning.authenticate(req.headers.authorization, req.requestId);
    queryKeys(query, ['from', 'to', 'page', 'pageSize']);
    return this.planning.listDays(
      actor,
      uuid(branchId, 'branchId'),
      { from: date(query.from, 'from'), to: date(query.to, 'to') },
      pageQuery(query),
    );
  }

  @Get('internal/branches/:branchId/planning-days/:date')
  internalPlanningDay(
    @Req() req: Request,
    @Headers('x-internal-token') token: string | undefined,
    @Param('branchId') branchId: string,
    @Param('date') day: string,
    @Query() query: Query,
  ) {
    queryKeys(query, ['tenantId']);
    return this.planning.internalPlanningDay(
      token,
      {
        tenantId: uuid(query.tenantId as string | undefined, 'tenantId'),
        branchId: uuid(branchId, 'branchId'),
        date: date(day, 'date'),
      },
      { authorization: req.headers.authorization, requestId: req.requestId },
    );
  }

  @Get('internal/branches/:branchId')
  internalBranch(
    @Req() req: Request,
    @Headers('x-internal-token') token: string | undefined,
    @Param('branchId') branchId: string,
    @Query() query: Query,
  ) {
    queryKeys(query, ['tenantId']);
    return this.planning.internalBranch(token, req.headers.authorization, req.requestId, {
      tenantId: uuid(query.tenantId as string | undefined, 'tenantId'),
      branchId: uuid(branchId, 'branchId'),
    });
  }

  @Get('public/tenants/:tenantId/branches')
  publicBranches(@Req() req: Request, @Param('tenantId') tenantId: string, @Query() query: Query) {
    queryKeys(query, ['page', 'pageSize']);
    return this.planning.publicBranches(
      uuid(tenantId, 'tenantId'),
      pageQuery(query),
      req.requestId,
    );
  }

  @Get('public/tenants/:tenantId/services')
  publicServices(@Req() req: Request, @Param('tenantId') tenantId: string, @Query() query: Query) {
    queryKeys(query, ['branchId', 'q', 'page', 'pageSize']);
    const q = typeof query.q === 'string' ? query.q.trim() : '';
    if (q.length > 120) invalid([{ field: 'q', message: 'Tối đa 120 ký tự' }]);
    return this.planning.publicServices(
      uuid(tenantId, 'tenantId'),
      {
        ...pageQuery(query),
        branchId: uuid(query.branchId as string | undefined, 'branchId'),
        q: q || undefined,
      },
      req.requestId,
    );
  }

  @Get('public/tenants/:tenantId/services/:serviceId')
  publicService(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Param('serviceId') serviceId: string,
    @Query() query: Query,
  ) {
    queryKeys(query, ['branchId']);
    return this.planning.publicService(
      uuid(tenantId, 'tenantId'),
      uuid(serviceId, 'serviceId'),
      uuid(query.branchId as string | undefined, 'branchId'),
      req.requestId,
    );
  }
}
