import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PaymentService } from '../application/payment-service';
import type { PageRequest } from '../application/ports';
import { fail } from '../domain/errors';
import { SettleDto } from './dtos';

type Request = { headers: Record<string, string | undefined>; requestId?: string };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 20;
const MAX_OFFSET = 2_147_483_647;

function uuid(value: string): string {
  if (!uuidPattern.test(value)) fail(400, 'VALIDATION_ERROR', 'Mã định danh không hợp lệ');
  return value;
}
function key(value: string | undefined): string {
  if (!value || value.length < 8 || value.length > 128)
    fail(400, 'VALIDATION_ERROR', 'Idempotency-Key phải dài 8 đến 128 ký tự');
  return value;
}
const POSITIVE_INT = /^[1-9]\d{0,9}$/; // rejects "0x10", "1e1", " 5", "01"
function positiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  if (!POSITIVE_INT.test(raw)) fail(400, 'VALIDATION_ERROR', 'Phân trang không hợp lệ');
  return Number(raw);
}
function pagination(query: Record<string, string>): PageRequest {
  const page = positiveInt(query.page, 1);
  const pageSize = positiveInt(query.pageSize, DEFAULT_PAGE_SIZE);
  if (pageSize > MAX_PAGE_SIZE || (page - 1) * pageSize > MAX_OFFSET)
    fail(400, 'VALIDATION_ERROR', 'Phân trang không hợp lệ');
  return { page, pageSize };
}
/** Contract: filters not listed in the spec are rejected, never silently ignored. */
function queryKeys(query: Record<string, string>, allowed: string[]): void {
  if (
    Object.keys(query).some((k) => !allowed.includes(k)) ||
    Object.values(query).some((v) => typeof v !== 'string')
  )
    fail(400, 'VALIDATION_ERROR', 'Tham số truy vấn không hợp lệ');
}

@Controller()
export class PaymentController {
  constructor(private readonly payments: PaymentService) {}

  private requestId(req: Request): string {
    return req.requestId ?? randomUUID();
  }
  private actor(req: Request) {
    return this.payments.authenticate(req.headers.authorization, this.requestId(req));
  }

  @Get('health') health() {
    return { status: 'ok', service: 'payment-service', mode: 'business' };
  }

  @Get('branches/:branchId/invoices') async branchInvoices(
    @Req() req: Request,
    @Param('branchId') branchId: string,
    @Query() query: Record<string, string>,
  ) {
    const actor = await this.actor(req);
    queryKeys(query, ['appointmentId', 'page', 'pageSize']);
    const appointmentId = query.appointmentId === undefined ? undefined : uuid(query.appointmentId);
    return this.payments.branchInvoices(actor, uuid(branchId), appointmentId, pagination(query));
  }

  @Get('branches/:branchId/invoices/:invoiceId') async invoiceDetail(
    @Req() req: Request,
    @Param('branchId') branchId: string,
    @Param('invoiceId') invoiceId: string,
  ) {
    const actor = await this.actor(req);
    return this.payments.invoiceDetail(actor, uuid(branchId), uuid(invoiceId));
  }

  @Post('branches/:branchId/invoices/:invoiceId/payments') @HttpCode(201) async settle(
    @Req() req: Request,
    @Param('branchId') branchId: string,
    @Param('invoiceId') invoiceId: string,
    @Body() body: SettleDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const actor = await this.actor(req);
    return this.payments.settle(
      actor,
      uuid(branchId),
      uuid(invoiceId),
      body.method,
      key(idempotencyKey),
      this.requestId(req),
    );
  }

  @Get('me/invoices') async myInvoices(
    @Req() req: Request,
    @Query() query: Record<string, string>,
  ) {
    const actor = await this.actor(req);
    queryKeys(query, ['page', 'pageSize']);
    return this.payments.myInvoices(actor, pagination(query));
  }

  @Get('branches/:branchId/transactions') async transactions(
    @Req() req: Request,
    @Param('branchId') branchId: string,
    @Query() query: Record<string, string>,
  ) {
    const actor = await this.actor(req);
    queryKeys(query, ['from', 'to', 'page', 'pageSize']);
    return this.payments.transactions(
      actor,
      uuid(branchId),
      query.from,
      query.to,
      pagination(query),
    );
  }
}
