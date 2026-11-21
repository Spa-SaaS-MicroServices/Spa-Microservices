import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { CatalogService, type MutationMeta } from '../application/catalog-service';
import type { Actor, NamedKind, Outcome } from '../application/ports';
import {
  activeInput,
  branchInput,
  idempotencyKey,
  listFilter,
  namedInput,
  queryKeys,
  requirementsInput,
  resourceInput,
  serviceInput,
  statusInput,
  uuid,
} from './requests';

export type Request = { headers: Record<string, string | undefined>; requestId: string };
export type Response = { status(code: number): unknown };
type Query = Record<string, unknown>;

/** Thin HTTP layer: parse transport → use case → map Outcome status. Paths = OpenAPI catalog. */
@Controller()
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  private actor(req: Request): Promise<Actor> {
    return this.catalog.authenticate(req.headers.authorization, req.requestId);
  }
  private meta(req: Request, key: string | undefined): MutationMeta {
    return { idempotencyKey: idempotencyKey(key), requestId: req.requestId };
  }
  private reply<T>(res: Response, outcome: Outcome<T>): T {
    res.status(outcome.status);
    return outcome.body;
  }

  @Get('health')
  health() {
    return { status: 'ok', service: 'catalog-service', mode: 'business' };
  }

  // ---------- branches ----------
  @Get('branches')
  async listBranches(@Req() req: Request, @Query() query: Query) {
    const filter = listFilter(query);
    return this.catalog.listBranches(await this.actor(req), filter);
  }
  @Post('branches')
  async createBranch(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    const actor = await this.actor(req);
    const input = branchInput(body);
    return this.reply(res, await this.catalog.createBranch(actor, input, this.meta(req, key)));
  }
  @Put('branches/:branchId')
  async updateBranch(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('branchId') branchId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    const actor = await this.actor(req);
    const id = uuid(branchId, 'branchId');
    const input = branchInput(body);
    return this.reply(res, await this.catalog.updateBranch(actor, id, input, this.meta(req, key)));
  }
  @Patch('branches/:branchId/active')
  async setBranchActive(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('branchId') branchId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    const actor = await this.actor(req);
    const id = uuid(branchId, 'branchId');
    const isActive = activeInput(body);
    return this.reply(
      res,
      await this.catalog.setBranchActive(actor, id, isActive, this.meta(req, key)),
    );
  }

  // ---------- service-categories / resource-types ----------
  private async listNamed(kind: NamedKind, req: Request, query: Query) {
    const filter = listFilter(query);
    return this.catalog.listNamed(await this.actor(req), kind, filter);
  }
  private async createNamed(
    kind: NamedKind,
    req: Request,
    res: Response,
    key?: string,
    body?: unknown,
  ) {
    const actor = await this.actor(req);
    const name = namedInput(body);
    return this.reply(res, await this.catalog.createNamed(actor, kind, name, this.meta(req, key)));
  }
  private async updateNamed(
    kind: NamedKind,
    field: string,
    req: Request,
    res: Response,
    rawId: string,
    key?: string,
    body?: unknown,
  ) {
    const actor = await this.actor(req);
    const id = uuid(rawId, field);
    const name = namedInput(body);
    return this.reply(
      res,
      await this.catalog.updateNamed(actor, kind, id, name, this.meta(req, key)),
    );
  }
  private async activateNamed(
    kind: NamedKind,
    field: string,
    req: Request,
    res: Response,
    rawId: string,
    key?: string,
    body?: unknown,
  ) {
    const actor = await this.actor(req);
    const id = uuid(rawId, field);
    const isActive = activeInput(body);
    return this.reply(
      res,
      await this.catalog.setNamedActive(actor, kind, id, isActive, this.meta(req, key)),
    );
  }

  @Get('service-categories')
  listCategories(@Req() req: Request, @Query() query: Query) {
    return this.listNamed('category', req, query);
  }
  @Post('service-categories')
  createCategory(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    return this.createNamed('category', req, res, key, body);
  }
  @Put('service-categories/:categoryId')
  updateCategory(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('categoryId') id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    return this.updateNamed('category', 'categoryId', req, res, id, key, body);
  }
  @Patch('service-categories/:categoryId/active')
  activateCategory(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('categoryId') id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    return this.activateNamed('category', 'categoryId', req, res, id, key, body);
  }

  @Get('resource-types')
  listResourceTypes(@Req() req: Request, @Query() query: Query) {
    return this.listNamed('resourceType', req, query);
  }
  @Post('resource-types')
  createResourceType(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    return this.createNamed('resourceType', req, res, key, body);
  }
  @Put('resource-types/:typeId')
  updateResourceType(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('typeId') id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    return this.updateNamed('resourceType', 'typeId', req, res, id, key, body);
  }
  @Patch('resource-types/:typeId/active')
  activateResourceType(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('typeId') id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    return this.activateNamed('resourceType', 'typeId', req, res, id, key, body);
  }

  // ---------- services ----------
  @Get('services')
  async listServices(@Req() req: Request, @Query() query: Query) {
    const filter = listFilter(query);
    return this.catalog.listServices(await this.actor(req), filter);
  }
  @Post('services')
  async createService(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    const actor = await this.actor(req);
    const input = serviceInput(body);
    return this.reply(res, await this.catalog.createService(actor, input, this.meta(req, key)));
  }
  @Put('services/:serviceId')
  async updateService(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('serviceId') serviceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    const actor = await this.actor(req);
    const id = uuid(serviceId, 'serviceId');
    const input = serviceInput(body);
    return this.reply(res, await this.catalog.updateService(actor, id, input, this.meta(req, key)));
  }
  @Patch('services/:serviceId/active')
  async setServiceActive(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('serviceId') serviceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    const actor = await this.actor(req);
    const id = uuid(serviceId, 'serviceId');
    const isActive = activeInput(body);
    return this.reply(
      res,
      await this.catalog.setServiceActive(actor, id, isActive, this.meta(req, key)),
    );
  }
  @Get('services/:serviceId/resource-requirements')
  async getRequirements(
    @Req() req: Request,
    @Param('serviceId') serviceId: string,
    @Query() query: Query,
  ) {
    const actor = await this.actor(req);
    queryKeys(query, []);
    return this.catalog.getRequirements(actor, uuid(serviceId, 'serviceId'));
  }
  @Put('services/:serviceId/resource-requirements')
  async setRequirements(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('serviceId') serviceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    const actor = await this.actor(req);
    const id = uuid(serviceId, 'serviceId');
    const items = requirementsInput(body);
    return this.reply(
      res,
      await this.catalog.setRequirements(actor, id, items, this.meta(req, key)),
    );
  }

  // ---------- resources ----------
  @Get('resources')
  async listResources(@Req() req: Request, @Query() query: Query) {
    const filter = listFilter(query);
    return this.catalog.listResources(await this.actor(req), filter);
  }
  @Post('resources')
  async createResource(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    const actor = await this.actor(req);
    const input = resourceInput(body);
    return this.reply(res, await this.catalog.createResource(actor, input, this.meta(req, key)));
  }
  @Put('resources/:resourceId')
  async updateResource(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('resourceId') resourceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    const actor = await this.actor(req);
    const id = uuid(resourceId, 'resourceId');
    const input = resourceInput(body);
    return this.reply(
      res,
      await this.catalog.updateResource(actor, id, input, this.meta(req, key)),
    );
  }
  @Patch('resources/:resourceId/active')
  async setResourceActive(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('resourceId') resourceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    const actor = await this.actor(req);
    const id = uuid(resourceId, 'resourceId');
    const isActive = activeInput(body);
    return this.reply(
      res,
      await this.catalog.setResourceActive(actor, id, isActive, this.meta(req, key)),
    );
  }
  @Patch('resources/:resourceId/status')
  async setResourceStatus(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('resourceId') resourceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    const actor = await this.actor(req);
    const id = uuid(resourceId, 'resourceId');
    const status = statusInput(body);
    return this.reply(
      res,
      await this.catalog.setResourceStatus(actor, id, status, this.meta(req, key)),
    );
  }
}
