import {
  dayPublished,
  fail,
  managers,
  notFound,
  staffAccountRoles,
  validateShift,
  validation,
  type PlanningKey,
  type Role,
  type ShiftInput,
  type Staff,
  type StaffInput,
} from '../domain/scheduling';
import type {
  Actor,
  CallContext,
  CatalogPort,
  DatePage,
  IdentityPort,
  Mutation,
  PageInput,
  PlanningReader,
  SchedulingStore,
  SchedulingTransaction,
} from './scheduling-ports';

interface WriteRequest {
  key: string;
  requestId: string;
}

function scope(actor: Actor, allowed: readonly Role[]) {
  if (!allowed.includes(actor.role) || !actor.tenantId) {
    fail(403, 'FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này');
  }
  return { role: actor.role, tenantId: actor.tenantId, userId: actor.id };
}

function homeBranch(actor: Actor) {
  if (actor.role === 'TENANT_OWNER') return null;
  return actor.branchId ?? notFound();
}

function requireBranchScope(actor: Actor, branchId: string) {
  const home = homeBranch(actor);
  if (home && home !== branchId) notFound();
}

function auditStaff(staff: Staff) {
  const { branchId, userId, serviceIds, commissionRate, isActive } = staff;
  return { branchId, userId, serviceIds, commissionRate, isActive };
}

export class SchedulingService implements PlanningReader {
  constructor(
    private readonly store: SchedulingStore,
    private readonly identity: IdentityPort,
    private readonly catalog: CatalogPort,
  ) {}

  async listStaff(actor: Actor, query: PageInput & { branchId?: string }, requestId: string) {
    const context = scope(actor, [...managers, 'RECEPTIONIST']);
    if (query.branchId) requireBranchScope(actor, query.branchId);
    if (query.branchId && actor.role === 'TENANT_OWNER') {
      await this.catalog.branch(context.tenantId, query.branchId, {
        requestId,
        token: actor.token,
      });
    }
    const counter = actor.role === 'RECEPTIONIST';
    const page = await this.store.transaction(context, (tx) =>
      tx.listStaff(query.branchId ?? homeBranch(actor), counter, query),
    );
    if (!counter) return page;
    return { ...page, items: page.items.map((staff) => ({ ...staff, commissionRate: null })) };
  }

  createStaff(actor: Actor, input: StaffInput, meta: WriteRequest) {
    return this.write(actor, 'createStaff', 201, input, meta, async (tenantId, context) => {
      requireBranchScope(actor, input.branchId);
      const account = await this.identity.accessContext(input.userId, 'STAFF_LOOKUP', context);
      const { user } = account;
      if (
        user.id !== input.userId ||
        user.tenantId !== tenantId ||
        user.branchId !== input.branchId ||
        !staffAccountRoles.includes(user.role)
      )
        notFound();
      if (!account.isActive) validation('Tài khoản nhân sự chưa hoạt động');
      await this.activeBranch(tenantId, input.branchId, context);
      await this.catalog.validateServices(tenantId, input.branchId, input.serviceIds, context);
      return async (tx) => {
        const staff = await tx.createStaff(input);
        await tx.audit({
          action: 'staff.created',
          entity: 'staff_profile',
          entityId: staff.id,
          requestId: meta.requestId,
          before: null,
          after: auditStaff(staff),
        });
        return staff;
      };
    });
  }

  updateStaff(actor: Actor, id: string, input: StaffInput, meta: WriteRequest) {
    return this.write(
      actor,
      'updateStaff',
      200,
      { id, ...input },
      meta,
      async (tenantId, context) => {
        const home = homeBranch(actor);
        const existing = await this.store.transaction(
          scope(actor, managers),
          async (tx) => (await tx.staffById(id, home)) ?? notFound(),
        );
        if (input.userId !== existing.userId || input.branchId !== existing.branchId) {
          validation('Không thể đổi tài khoản hoặc chi nhánh gốc của hồ sơ');
        }
        await this.catalog.validateServices(tenantId, existing.branchId, input.serviceIds, context);
        return async (tx) => {
          const before = (await tx.staffById(id, home, true)) ?? notFound();
          const staff = await tx.updateStaff(id, input);
          await tx.audit({
            action: 'staff.updated',
            entity: 'staff_profile',
            entityId: staff.id,
            requestId: meta.requestId,
            before: auditStaff(before),
            after: auditStaff(staff),
          });
          return staff;
        };
      },
    );
  }

  setStaffActive(actor: Actor, id: string, active: boolean, meta: WriteRequest) {
    return this.write(actor, 'activateStaff', 200, { id, active }, meta, async () => async (tx) => {
      const before = (await tx.staffById(id, homeBranch(actor), true)) ?? notFound();
      const staff = await tx.setStaffActive(id, active);
      await tx.audit({
        action: active ? 'staff.activated' : 'staff.deactivated',
        entity: 'staff_profile',
        entityId: staff.id,
        requestId: meta.requestId,
        before: { isActive: before.isActive },
        after: { isActive: active },
      });
      return staff;
    });
  }

  async listShifts(actor: Actor, query: DatePage & { branchId?: string }, requestId: string) {
    const context = scope(actor, managers);
    if (query.branchId) {
      await this.catalog.branch(context.tenantId, query.branchId, {
        requestId,
        token: actor.token,
      });
    }
    return this.store.transaction(context, (tx) =>
      tx.listShifts(query, query.branchId ?? null, homeBranch(actor), null),
    );
  }

  myShifts(actor: Actor, query: DatePage) {
    const context = scope(actor, ['STAFF']);
    return this.store.transaction(context, (tx) => tx.listShifts(query, null, null, actor.id));
  }

  saveShift(actor: Actor, input: ShiftInput, meta: WriteRequest, id?: string) {
    return this.write(
      actor,
      id ? 'updateShift' : 'createShift',
      id ? 200 : 201,
      { id, ...input },
      meta,
      async (tenantId, context) => {
        const home = homeBranch(actor);
        validateShift(input);
        if (id) {
          await this.store.transaction(
            scope(actor, managers),
            async (tx) => (await tx.shiftById(id, home)) ?? notFound(),
          );
        }
        await this.activeBranch(tenantId, input.branchId, context);
        return async (tx) => {
          // A shift lock stabilizes its old date. Day locks always follow in sorted order.
          if (id) await tx.lockShift(id);
          const before = id ? ((await tx.shiftById(id, home)) ?? notFound()) : null;
          await tx.lockDays(before ? [before.date, input.date] : [input.date]);
          const staff = (await tx.staffById(input.staffId, home, true)) ?? notFound();
          if (!staff.isActive) validation('Không thể xếp ca cho hồ sơ đã ngừng hoạt động');
          if ((before && (await tx.shiftDayFrozen(before))) || (await tx.shiftDayFrozen(input))) {
            dayPublished();
          }
          const shift = await tx.saveShift(input, id);
          await tx.audit({
            action: id ? 'shift.updated' : 'shift.created',
            entity: 'work_shift',
            entityId: shift.id,
            requestId: meta.requestId,
            before,
            after: shift,
          });
          return shift;
        };
      },
    );
  }

  publish(actor: Actor, branchId: string, date: string, meta: WriteRequest) {
    return this.write(
      actor,
      'publishWorkforceDay',
      201,
      { branchId, date },
      meta,
      async (tenantId, context) => {
        requireBranchScope(actor, branchId);
        await this.activeBranch(tenantId, branchId, context);
        return async (tx) => {
          await tx.lockDays([date]);
          if (await tx.planning(date, branchId)) dayPublished();
          const staff = await tx.planningStaff(date, branchId);
          const { id, ...published } = await tx.publish({
            tenantId,
            branchId,
            date,
            revision: 1,
            staff,
          });
          await tx.audit({
            action: 'planning.published',
            entity: 'workforce_planning_day',
            entityId: id,
            requestId: meta.requestId,
            before: null,
            after: { ...published, staffCount: staff.length },
          });
          return published;
        };
      },
    );
  }

  async listPlanning(actor: Actor, branchId: string, query: DatePage, requestId: string) {
    const context = scope(actor, managers);
    requireBranchScope(actor, branchId);
    await this.catalog.branch(context.tenantId, branchId, { requestId, token: actor.token });
    return this.store.transaction(context, (tx) => tx.listPlanning(branchId, query));
  }

  async readPlanning(key: PlanningKey, actor: Actor | null, requestId: string) {
    const context = { requestId, token: actor?.token };
    const publicScope = !actor || actor.role === 'CUSTOMER' || actor.role === 'RECEPTIONIST';
    if (actor && actor.role !== 'CUSTOMER') {
      scope(actor, [...managers, 'RECEPTIONIST']);
      if (actor.tenantId !== key.tenantId) notFound();
      requireBranchScope(actor, key.branchId);
    }
    if (
      publicScope &&
      !(await this.catalog.publicBranchExists(key.tenantId, key.branchId, context))
    ) {
      notFound();
    }
    const published = await this.store.transaction(
      { role: 'PLANNING_READER', tenantId: key.tenantId },
      (tx) => tx.planning(key.date, key.branchId),
    );
    if (published) return published;
    if (!publicScope) await this.catalog.branch(key.tenantId, key.branchId, context);
    return fail(409, 'PLANNING_DAY_NOT_PUBLISHED', 'Ngày làm việc chưa được công bố');
  }

  private async activeBranch(tenantId: string, branchId: string, context: CallContext) {
    if (!(await this.catalog.branch(tenantId, branchId, context)).isActive) {
      validation('Chi nhánh đã ngừng hoạt động');
    }
  }

  private async write<T>(
    actor: Actor,
    operation: string,
    status: Mutation['status'],
    input: unknown,
    meta: WriteRequest,
    prepare: (
      tenantId: string,
      context: CallContext,
    ) => Promise<(tx: SchedulingTransaction) => Promise<T>>,
  ): Promise<T> {
    const context = scope(actor, managers);
    if (actor.tenantStatus === 'SUSPENDED') {
      fail(403, 'TENANT_SUSPENDED', 'Spa đang tạm ngừng hoạt động');
    }
    const request: Mutation = {
      actorId: actor.id,
      operation,
      status,
      key: meta.key,
      input: { tenantId: context.tenantId, branchId: actor.branchId, input },
    };
    const previous = await this.store.transaction(context, (tx) => tx.replay<T>(request));
    if (previous) return previous.body;
    // Resolve remote context before taking local locks; the transaction checks replay again.
    const action = await prepare(context.tenantId, {
      requestId: meta.requestId,
      token: actor.token,
    });
    return this.store.transaction(context, (tx) => tx.once(request, () => action(tx)));
  }
}
