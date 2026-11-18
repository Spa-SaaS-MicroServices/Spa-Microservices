import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { BookingService, type MutationMeta } from '../application/booking-service';
import { fail, invalid } from '../domain/errors';
import { toAppointmentDto, toHoldDto, toSlotDto } from './dtos';
import { ConfirmHoldBody, HoldInputBody, ReservationInputBody, VisitRequestBody } from './requests';

type Request = { headers: Record<string, string | undefined>; requestId?: string };
type Response = { status(code: number): unknown };
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function uuid(value: string, field: string): string {
  if (!UUID_V4.test(value)) invalid(field, 'Phải là UUID hợp lệ');
  return value;
}

/** Contract: chỉ tham số có trong spec; tham số lạ hoặc lặp bị từ chối, không bỏ qua ngầm. */
function queryKeys(query: Record<string, unknown>, allowed: readonly string[]): void {
  for (const [key, value] of Object.entries(query))
    if (!allowed.includes(key) || typeof value !== 'string')
      invalid(key, 'Tham số truy vấn không hợp lệ');
}

/**
 * Controller mỏng cho các endpoint D2 của booking OpenAPI 1.0.1. Quyền, quy tắc và transaction
 * nằm ở BookingService; ở đây chỉ parse transport và chọn status theo kết quả (kể cả replay).
 */
@Controller()
export class BookingController {
  constructor(private readonly booking: BookingService) {}

  private requestId(req: Request): string {
    return req.requestId ?? randomUUID();
  }

  private meta(req: Request, key: string | undefined): MutationMeta {
    if (!key || key.length < 8 || key.length > 128)
      fail(400, 'VALIDATION_ERROR', 'Idempotency-Key phải dài 8 đến 128 ký tự', [
        { field: 'Idempotency-Key', message: 'Phải dài 8 đến 128 ký tự' },
      ]);
    return { key, requestId: this.requestId(req) };
  }

  private actor(req: Request) {
    return this.booking.authenticate(req.headers.authorization, this.requestId(req));
  }

  @Get('health') health() {
    return { status: 'ok', service: 'booking-service', mode: 'business' };
  }

  /** PUBLIC, POST chỉ đọc: không tạo hold, không cần Idempotency-Key. */
  @Post('public/tenants/:tenantId/branches/:branchId/available-slots')
  @HttpCode(200)
  async availableSlots(
    @Req() req: Request,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
    @Query() query: Record<string, unknown>,
    @Body() body: VisitRequestBody,
  ) {
    queryKeys(query, ['date']);
    if (typeof query.date !== 'string') invalid('date', 'Thiếu ngày cần tìm');
    const slots = await this.booking.availableSlots(
      uuid(tenantId, 'tenantId'),
      uuid(branchId, 'branchId'),
      query.date,
      body.items,
      this.requestId(req),
    );
    return { items: slots.map(toSlotDto) };
  }

  @Post('me/slot-holds')
  async createHold(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: HoldInputBody,
    @Headers('idempotency-key') key?: string,
  ) {
    const actor = await this.actor(req);
    const outcome = await this.booking.createHold(actor, body, this.meta(req, key), toHoldDto);
    res.status(outcome.status);
    return outcome.body;
  }

  @Delete('me/slot-holds/:holdId')
  @HttpCode(204)
  async releaseHold(
    @Req() req: Request,
    @Param('holdId') holdId: string,
    @Headers('idempotency-key') key?: string,
  ): Promise<void> {
    const actor = await this.actor(req);
    await this.booking.releaseHold(actor, uuid(holdId, 'holdId'), this.meta(req, key));
  }

  @Post('me/appointments')
  async bookHold(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: ConfirmHoldBody,
    @Headers('idempotency-key') key?: string,
  ) {
    const actor = await this.actor(req);
    const outcome = await this.booking.bookHold(actor, body, this.meta(req, key), toAppointmentDto);
    res.status(outcome.status);
    return outcome.body;
  }

  @Post('branches/:branchId/appointments')
  async frontDeskBooking(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('branchId') branchId: string,
    @Body() body: ReservationInputBody,
    @Headers('idempotency-key') key?: string,
  ) {
    const actor = await this.actor(req);
    const outcome = await this.booking.frontDeskBook(
      actor,
      uuid(branchId, 'branchId'),
      body,
      this.meta(req, key),
      toAppointmentDto,
    );
    res.status(outcome.status);
    return outcome.body;
  }
}
