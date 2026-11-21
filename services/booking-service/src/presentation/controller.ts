import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { BookingService, type MutationMeta } from '../application/booking-service';
import { CustomerSearchService } from '../application/customer-search';
import { BookingLifecycleService } from '../application/lifecycle-service';
import { fail, invalid } from '../domain/errors';
import {
  toAppointmentDto,
  toAssignedItemDto,
  toCancellationPreviewDto,
  toCheckoutDto,
  toCustomerDto,
  toHistoryDto,
  toHoldDto,
  toPageDto,
  toSlotDto,
} from './dtos';
import {
  CancellationBody,
  ConfirmHoldBody,
  HoldInputBody,
  ItemStatusBody,
  ReasonBody,
  RescheduleBody,
  ReservationInputBody,
  VisitRequestBody,
  WalkInBody,
} from './requests';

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

function pageNumber(
  value: unknown,
  field: string,
  fallback: number,
  max = Number.MAX_SAFE_INTEGER,
) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value))
    invalid(field, 'Phải là số nguyên dương');
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number > max) invalid(field, 'Vượt quá giới hạn cho phép');
  return number;
}

function pageQuery(query: Record<string, unknown>, extra: readonly string[] = []) {
  queryKeys(query, ['page', 'pageSize', ...extra]);
  return {
    page: pageNumber(query.page, 'page', 1),
    pageSize: pageNumber(query.pageSize, 'pageSize', 20, 100),
  };
}

function requiredQuery(query: Record<string, unknown>, field: string): string {
  const value = query[field];
  if (typeof value !== 'string' || !value) invalid(field, 'Thiếu tham số bắt buộc');
  return value;
}

function emptyBody(body: unknown): void {
  if (body === undefined) return;
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length)
    invalid('body', 'Thao tác này không nhận nội dung yêu cầu');
}

/**
 * Controller mỏng theo booking OpenAPI 1.0.1. Quyền, quy tắc và transaction nằm ở application;
 * ở đây chỉ parse transport, whitelist DTO và chọn status theo kết quả (kể cả replay).
 */
@Controller()
export class BookingController {
  constructor(
    private readonly booking: BookingService,
    private readonly lifecycle: BookingLifecycleService,
    private readonly customers: CustomerSearchService,
  ) {}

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

  @Get('me/appointments')
  async myAppointments(@Req() req: Request, @Query() query: Record<string, unknown>) {
    const paging = pageQuery(query);
    return toPageDto(
      await this.lifecycle.myAppointments(await this.actor(req), paging.page, paging.pageSize),
      toAppointmentDto,
    );
  }

  @Get('me/appointments/:appointmentId')
  async myAppointment(@Req() req: Request, @Param('appointmentId') id: string) {
    return toAppointmentDto(
      await this.lifecycle.myAppointment(await this.actor(req), uuid(id, 'appointmentId')),
    );
  }

  @Get('me/appointments/:appointmentId/cancellation-preview')
  async myCancellationPreview(@Req() req: Request, @Param('appointmentId') id: string) {
    return toCancellationPreviewDto(
      await this.lifecycle.cancellationPreview(
        await this.actor(req),
        uuid(id, 'appointmentId'),
        this.requestId(req),
      ),
    );
  }

  @Get('me/appointments/:appointmentId/available-slots')
  async myRescheduleSlots(
    @Req() req: Request,
    @Param('appointmentId') id: string,
    @Query() query: Record<string, unknown>,
  ) {
    queryKeys(query, ['date']);
    const slots = await this.lifecycle.rescheduleSlots(
      await this.actor(req),
      uuid(id, 'appointmentId'),
      requiredQuery(query, 'date'),
      this.requestId(req),
    );
    return { items: slots.map(toSlotDto) };
  }

  @Put('me/appointments/:appointmentId')
  async rescheduleMine(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('appointmentId') id: string,
    @Body() body: RescheduleBody,
    @Headers('idempotency-key') key?: string,
  ) {
    const outcome = await this.lifecycle.reschedule(
      await this.actor(req),
      uuid(id, 'appointmentId'),
      body,
      this.meta(req, key),
      toAppointmentDto,
    );
    res.status(outcome.status);
    return outcome.body;
  }

  @Post('me/appointments/:appointmentId/cancel')
  async cancelMine(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('appointmentId') id: string,
    @Body() body: ReasonBody,
    @Headers('idempotency-key') key?: string,
  ) {
    const outcome = await this.lifecycle.cancel(
      await this.actor(req),
      uuid(id, 'appointmentId'),
      { cause: 'CUSTOMER', reason: body.reason },
      this.meta(req, key),
      toAppointmentDto,
    );
    res.status(outcome.status);
    return outcome.body;
  }

  @Get('branches/:branchId/customers')
  async branchCustomers(
    @Req() req: Request,
    @Param('branchId') branchId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const paging = pageQuery(query, ['q']);
    return toPageDto(
      await this.customers.search(
        await this.actor(req),
        uuid(branchId, 'branchId'),
        { q: requiredQuery(query, 'q'), ...paging },
        this.requestId(req),
      ),
      (customer) => toCustomerDto(customer, 'COUNTER'),
    );
  }

  @Post('branches/:branchId/walk-in-customers')
  async walkInCustomer(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('branchId') branchId: string,
    @Body() body: WalkInBody,
    @Headers('idempotency-key') key?: string,
  ) {
    const outcome = await this.customers.createWalkIn(
      await this.actor(req),
      uuid(branchId, 'branchId'),
      body,
      this.meta(req, key),
      (customer) => toCustomerDto(customer, 'COUNTER'),
    );
    res.status(outcome.status);
    return outcome.body;
  }

  @Get('branches/:branchId/appointments')
  async branchAppointments(
    @Req() req: Request,
    @Param('branchId') branchId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const paging = pageQuery(query, ['from', 'to']);
    return toPageDto(
      await this.lifecycle.branchAppointments(await this.actor(req), uuid(branchId, 'branchId'), {
        from: requiredQuery(query, 'from'),
        to: requiredQuery(query, 'to'),
        ...paging,
      }),
      toAppointmentDto,
    );
  }

  @Get('branches/:branchId/appointments/:appointmentId')
  async branchAppointment(
    @Req() req: Request,
    @Param('branchId') branchId: string,
    @Param('appointmentId') id: string,
  ) {
    return toAppointmentDto(
      await this.lifecycle.branchAppointment(
        await this.actor(req),
        uuid(branchId, 'branchId'),
        uuid(id, 'appointmentId'),
      ),
    );
  }

  @Get('branches/:branchId/appointments/:appointmentId/available-slots')
  async frontDeskRescheduleSlots(
    @Req() req: Request,
    @Param('branchId') branchId: string,
    @Param('appointmentId') id: string,
    @Query() query: Record<string, unknown>,
  ) {
    queryKeys(query, ['date']);
    const slots = await this.lifecycle.rescheduleSlots(
      await this.actor(req),
      uuid(id, 'appointmentId'),
      requiredQuery(query, 'date'),
      this.requestId(req),
      uuid(branchId, 'branchId'),
    );
    return { items: slots.map(toSlotDto) };
  }

  @Put('branches/:branchId/appointments/:appointmentId')
  async frontDeskReschedule(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('branchId') branchId: string,
    @Param('appointmentId') id: string,
    @Body() body: RescheduleBody,
    @Headers('idempotency-key') key?: string,
  ) {
    const outcome = await this.lifecycle.reschedule(
      await this.actor(req),
      uuid(id, 'appointmentId'),
      body,
      this.meta(req, key),
      toAppointmentDto,
      uuid(branchId, 'branchId'),
    );
    res.status(outcome.status);
    return outcome.body;
  }

  @Post('branches/:branchId/appointments/:appointmentId/cancel')
  async frontDeskCancel(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('branchId') branchId: string,
    @Param('appointmentId') id: string,
    @Body() body: CancellationBody,
    @Headers('idempotency-key') key?: string,
  ) {
    const outcome = await this.lifecycle.cancel(
      await this.actor(req),
      uuid(id, 'appointmentId'),
      body,
      this.meta(req, key),
      toAppointmentDto,
      uuid(branchId, 'branchId'),
    );
    res.status(outcome.status);
    return outcome.body;
  }

  @Post('branches/:branchId/appointments/:appointmentId/check-in')
  async checkIn(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('branchId') branchId: string,
    @Param('appointmentId') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    emptyBody(body);
    const outcome = await this.lifecycle.checkIn(
      await this.actor(req),
      uuid(branchId, 'branchId'),
      uuid(id, 'appointmentId'),
      this.meta(req, key),
      toAppointmentDto,
    );
    res.status(outcome.status);
    return outcome.body;
  }

  @Post('branches/:branchId/appointments/:appointmentId/no-show')
  async noShow(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('branchId') branchId: string,
    @Param('appointmentId') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    emptyBody(body);
    const outcome = await this.lifecycle.noShow(
      await this.actor(req),
      uuid(branchId, 'branchId'),
      uuid(id, 'appointmentId'),
      this.meta(req, key),
      toAppointmentDto,
    );
    res.status(outcome.status);
    return outcome.body;
  }

  @Post('branches/:branchId/appointments/:appointmentId/check-out')
  async checkOut(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('branchId') branchId: string,
    @Param('appointmentId') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    emptyBody(body);
    const outcome = await this.lifecycle.checkOut(
      await this.actor(req),
      uuid(branchId, 'branchId'),
      uuid(id, 'appointmentId'),
      this.meta(req, key),
      toCheckoutDto,
    );
    res.status(outcome.status);
    return outcome.body;
  }

  @Patch('branches/:branchId/appointments/:appointmentId/items/:itemId/status')
  async frontDeskItemStatus(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('branchId') branchId: string,
    @Param('appointmentId') id: string,
    @Param('itemId') itemId: string,
    @Body() body: ItemStatusBody,
    @Headers('idempotency-key') key?: string,
  ) {
    const outcome = await this.lifecycle.itemStatus(
      await this.actor(req),
      uuid(itemId, 'itemId'),
      body.status,
      this.meta(req, key),
      toAppointmentDto,
      { branchId: uuid(branchId, 'branchId'), appointmentId: uuid(id, 'appointmentId') },
    );
    res.status(outcome.status);
    return outcome.body;
  }

  @Get('branches/:branchId/appointments/:appointmentId/history')
  async appointmentHistory(
    @Req() req: Request,
    @Param('branchId') branchId: string,
    @Param('appointmentId') id: string,
    @Query() query: Record<string, unknown>,
  ) {
    const paging = pageQuery(query);
    return toPageDto(
      await this.lifecycle.history(
        await this.actor(req),
        uuid(branchId, 'branchId'),
        uuid(id, 'appointmentId'),
        paging.page,
        paging.pageSize,
      ),
      toHistoryDto,
    );
  }

  @Get('me/appointment-items')
  async myAppointmentItems(@Req() req: Request, @Query() query: Record<string, unknown>) {
    const paging = pageQuery(query, ['from', 'to']);
    return toPageDto(
      await this.lifecycle.myAppointmentItems(await this.actor(req), {
        from: requiredQuery(query, 'from'),
        to: requiredQuery(query, 'to'),
        ...paging,
      }),
      ({ item, appointment }) => toAssignedItemDto(item, appointment),
    );
  }

  @Patch('me/appointment-items/:itemId/status')
  async myItemStatus(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('itemId') itemId: string,
    @Body() body: ItemStatusBody,
    @Headers('idempotency-key') key?: string,
  ) {
    const outcome = await this.lifecycle.itemStatus(
      await this.actor(req),
      uuid(itemId, 'itemId'),
      body.status,
      this.meta(req, key),
      toAppointmentDto,
    );
    res.status(outcome.status);
    return outcome.body;
  }
}
