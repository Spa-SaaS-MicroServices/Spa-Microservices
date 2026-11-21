import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { CommissionService } from '../application/commission-service';
import { SchedulingService } from '../application/scheduling-service';
import { WorkforceAccess } from '../infrastructure/access';
import {
  activeInput,
  adjustInput,
  commissionQuery,
  date,
  dateQuery,
  mutation,
  planningTenant,
  publishInput,
  reversalInput,
  shiftInput,
  staffInput,
  staffQuery,
  uuid,
  type RequestContext,
} from './requests';

@Controller()
export class WorkforceController {
  constructor(
    private readonly scheduling: SchedulingService,
    private readonly access: WorkforceAccess,
    private readonly commissions: CommissionService,
  ) {}

  @Get('health')
  health() {
    return { status: 'ok', service: 'workforce-service', mode: 'scaffold' };
  }

  @Get('staff')
  async staff(@Req() request: RequestContext, @Query() query: unknown) {
    return this.scheduling.listStaff(
      await this.actor(request),
      staffQuery(query),
      request.requestId,
    );
  }

  @Post('staff')
  async createStaff(@Req() request: RequestContext, @Body() body: unknown) {
    return this.scheduling.createStaff(
      await this.actor(request),
      staffInput(body),
      mutation(request),
    );
  }

  @Put('staff/:staffId')
  async updateStaff(
    @Req() request: RequestContext,
    @Param('staffId') id: string,
    @Body() body: unknown,
  ) {
    return this.scheduling.updateStaff(
      await this.actor(request),
      uuid(id, 'staffId'),
      staffInput(body),
      mutation(request),
    );
  }

  @Patch('staff/:staffId/active')
  async activateStaff(
    @Req() request: RequestContext,
    @Param('staffId') id: string,
    @Body() body: unknown,
  ) {
    return this.scheduling.setStaffActive(
      await this.actor(request),
      uuid(id, 'staffId'),
      activeInput(body),
      mutation(request),
    );
  }

  @Get('work-shifts')
  async shifts(@Req() request: RequestContext, @Query() query: unknown) {
    return this.scheduling.listShifts(
      await this.actor(request),
      dateQuery(query, true),
      request.requestId,
    );
  }

  @Post('work-shifts')
  async createShift(@Req() request: RequestContext, @Body() body: unknown) {
    return this.scheduling.saveShift(
      await this.actor(request),
      shiftInput(body),
      mutation(request),
    );
  }

  @Put('work-shifts/:shiftId')
  @HttpCode(200)
  async updateShift(
    @Req() request: RequestContext,
    @Param('shiftId') id: string,
    @Body() body: unknown,
  ) {
    return this.scheduling.saveShift(
      await this.actor(request),
      shiftInput(body),
      mutation(request),
      uuid(id, 'shiftId'),
    );
  }

  @Get('me/work-shifts')
  async myShifts(@Req() request: RequestContext, @Query() query: unknown) {
    return this.scheduling.myShifts(await this.actor(request), dateQuery(query));
  }

  @Post('branches/:branchId/planning-days')
  async publish(
    @Req() request: RequestContext,
    @Param('branchId') id: string,
    @Body() body: unknown,
  ) {
    return this.scheduling.publish(
      await this.actor(request),
      uuid(id, 'branchId'),
      publishInput(body),
      mutation(request),
    );
  }

  @Get('branches/:branchId/planning-days')
  async planning(
    @Req() request: RequestContext,
    @Param('branchId') id: string,
    @Query() query: unknown,
  ) {
    return this.scheduling.listPlanning(
      await this.actor(request),
      uuid(id, 'branchId'),
      dateQuery(query),
      request.requestId,
    );
  }

  @Get('internal/branches/:branchId/planning-days/:date')
  async internalPlanning(
    @Req() request: RequestContext,
    @Param('branchId') branchId: string,
    @Param('date') day: string,
    @Query() query: unknown,
  ) {
    this.access.requireInternal(request.headers['x-internal-token']);
    const actor = request.headers.authorization === undefined ? null : await this.actor(request);
    return this.scheduling.readPlanning(
      { tenantId: planningTenant(query), branchId: uuid(branchId, 'branchId'), date: date(day) },
      actor,
      request.requestId,
    );
  }

  @Get('branches/:branchId/commissions')
  async branchCommissions(
    @Req() request: RequestContext,
    @Param('branchId') id: string,
    @Query() query: unknown,
  ) {
    return this.commissions.listBranch(
      await this.actor(request),
      uuid(id, 'branchId'),
      commissionQuery(query),
      request.requestId,
    );
  }

  @Get('me/commissions')
  async myCommissions(@Req() request: RequestContext, @Query() query: unknown) {
    return this.commissions.listMine(await this.actor(request), commissionQuery(query));
  }

  @Post('branches/:branchId/commissions/:recordId/adjustments')
  async adjustCommission(
    @Req() request: RequestContext,
    @Param('branchId') branchId: string,
    @Param('recordId') recordId: string,
    @Body() body: unknown,
  ) {
    return this.commissions.adjust(
      await this.actor(request),
      uuid(branchId, 'branchId'),
      uuid(recordId, 'recordId'),
      adjustInput(body),
      mutation(request),
    );
  }

  @Post('branches/:branchId/commissions/:recordId/reversal')
  async reverseAdjustment(
    @Req() request: RequestContext,
    @Param('branchId') branchId: string,
    @Param('recordId') recordId: string,
    @Body() body: unknown,
  ) {
    return this.commissions.reverse(
      await this.actor(request),
      uuid(branchId, 'branchId'),
      uuid(recordId, 'recordId'),
      reversalInput(body),
      mutation(request),
    );
  }

  private actor(request: RequestContext) {
    return this.access.authenticate(request.headers.authorization, request.requestId);
  }
}
