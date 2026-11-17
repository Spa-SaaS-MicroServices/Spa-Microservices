import { Controller, Get, Query, Req } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { LogService } from '../application/log-service';
import { fail } from '../domain/errors';

type Request = { headers: Record<string, string | undefined>; requestId?: string };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const POSITIVE_INT = /^[1-9]\d{0,9}$/; // rejects "0x10", "1e1", " 5", "01"
const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 20;
const MAX_OFFSET = 2_147_483_647;

function optionalUuid(value: string | undefined): string | undefined {
  if (value !== undefined && !uuidPattern.test(value))
    fail(400, 'VALIDATION_ERROR', 'Mã định danh không hợp lệ');
  return value;
}
function positiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  if (!POSITIVE_INT.test(raw)) fail(400, 'VALIDATION_ERROR', 'Phân trang không hợp lệ');
  return Number(raw);
}
function queryKeys(query: Record<string, string>, allowed: string[]): void {
  if (
    Object.keys(query).some((k) => !allowed.includes(k)) ||
    Object.values(query).some((v) => typeof v !== 'string')
  )
    fail(400, 'VALIDATION_ERROR', 'Tham số truy vấn không hợp lệ');
}

@Controller()
export class NotificationController {
  constructor(private readonly logs: LogService) {}

  @Get('health') health() {
    return { status: 'ok', service: 'notification-service', mode: 'business' };
  }

  @Get('logs') async list(@Req() req: Request, @Query() query: Record<string, string>) {
    const actor = await this.logs.authenticate(
      req.headers.authorization,
      req.requestId ?? randomUUID(),
    );
    queryKeys(query, ['branchId', 'appointmentId', 'page', 'pageSize']);
    const page = positiveInt(query.page, 1);
    const pageSize = positiveInt(query.pageSize, DEFAULT_PAGE_SIZE);
    if (pageSize > MAX_PAGE_SIZE || (page - 1) * pageSize > MAX_OFFSET)
      fail(400, 'VALIDATION_ERROR', 'Phân trang không hợp lệ');
    const filter = {
      branchId: optionalUuid(query.branchId),
      appointmentId: optionalUuid(query.appointmentId),
    };
    return this.logs.logs(actor, filter, { page, pageSize });
  }
}
