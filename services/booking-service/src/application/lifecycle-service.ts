import { createHash, randomUUID } from 'node:crypto';
import {
  assertSelfService,
  cancellationPreview,
  cancel,
  changeItemStatus,
  checkIn,
  checkOut,
  markNoShow,
  normalizeReason,
  reschedule,
  type Cancellation,
  type StatusChange,
} from '../domain/appointment';
import { fail, invalid } from '../domain/errors';
import type { AppointmentSnapshot } from '../domain/model';
import { busyFrom, occupancyDrafts } from '../domain/occupancy';
import {
  assertBookableDate,
  assertBookableStart,
  assertSameServices,
  findSlots,
  keepBookedPrices,
  planVisit,
  type VisitItemRequest,
} from '../domain/planner';
import { planningDay, type PlanningDay } from '../domain/planning';
import { assertLocalDate, parseInstant, vnDateOf, vnDayRange, type Interval } from '../domain/time';
import type { BookingDependencies, MutationMeta } from './booking-service';
import { appointmentChangedEvent, itemCompletedEvent } from './events';
import {
  OPERATIONAL_TENANT_STATUSES,
  type Actor,
  type AppointmentLookup,
  type BookingTransaction,
  type DbContext,
  type IdempotencyRequest,
  type Outcome,
  type OutboxEvent,
  type Pagination,
} from './ports';

export interface RescheduleRequest {
  readonly date: string;
  readonly startAt: string;
  readonly items: readonly VisitItemRequest[];
  readonly reason: string;
}
export interface CalendarQuery extends Pagination {
  readonly from: string;
  readonly to: string;
}

const missing = (): never => fail(404, 'NOT_FOUND', 'Không tìm thấy lịch hẹn hoặc dịch vụ');
const forbidden = (): never => fail(403, 'FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này');
const contextOf = (actor: Actor, tenantId = actor.tenantId ?? ''): DbContext => ({
  tenantId,
  userId: actor.id,
  role: actor.role,
  customerId: actor.customerId,
});
function customer(actor: Actor): void {
  if (actor.role !== 'CUSTOMER' || !actor.customerId) forbidden();
}
function counter(actor: Actor, branchId: string): void {
  if (
    !['BRANCH_MANAGER', 'RECEPTIONIST'].includes(actor.role) ||
    !actor.tenantId ||
    actor.branchId !== branchId
  )
    forbidden();
}
function staff(actor: Actor): void {
  if (actor.role !== 'STAFF' || !actor.tenantId) forbidden();
}
function writable(actor: Actor): void {
  if (
    actor.role !== 'CUSTOMER' &&
    (!actor.tenant ||
      actor.tenant.id !== actor.tenantId ||
      !OPERATIONAL_TENANT_STATUSES.includes(actor.tenant.status))
  )
    fail(
      403,
      actor.tenant?.status === 'SUSPENDED' ? 'TENANT_SUSPENDED' : 'FORBIDDEN',
      'Spa chưa được phép vận hành lịch hẹn',
    );
}
function pagination(page: number, pageSize: number): Pagination {
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 100 ||
    !Number.isSafeInteger((page - 1) * pageSize)
  )
    invalid('page', 'Phân trang không hợp lệ');
  return { page, pageSize };
}
function dateRange(query: CalendarQuery): Interval {
  const from = assertLocalDate(query.from, 'from');
  const to = assertLocalDate(query.to, 'to');
  if (from > to) invalid('to', 'Ngày kết thúc phải từ ngày bắt đầu trở đi');
  return { startAt: vnDayRange(from).startAt, endAt: vnDayRange(to).endAt };
}
function dayQuery(day: PlanningDay) {
  return {
    range: vnDayRange(day.date),
    staffIds: day.workforce.staff.map((s) => s.id),
    resourceIds: day.catalog.resources.map((r) => r.id),
  };
}
function auditSnapshot(a: AppointmentSnapshot) {
  return {
    status: a.status,
    version: a.version,
    startAt: a.startAt.toISOString(),
    endAt: a.endAt.toISOString(),
    items: a.items.map((i) => ({ id: i.id, status: i.status, staffId: i.staffId })),
  };
}
/** A concurrent reschedule changed the day before we acquired its row lock; release and re-lock sorted days. */
class DayChanged extends Error {}
interface Change {
  readonly appointment: AppointmentSnapshot;
  readonly history?: StatusChange;
  readonly event?: OutboxEvent;
  readonly reason?: string | null;
  readonly status?: number;
}

/** P0 lifecycle: remote reads precede locks; local state/history/audit/outbox/replay commit atomically. */
export class BookingLifecycleService {
  constructor(private readonly deps: BookingDependencies) {}

  async myAppointments(actor: Actor, page: number, pageSize: number) {
    customer(actor);
    return this.deps.store.appointments(contextOf(actor), pagination(page, pageSize));
  }
  async myAppointment(actor: Actor, id: string) {
    customer(actor);
    return this.read(actor, { appointmentId: id });
  }
  async branchAppointment(actor: Actor, branchId: string, id: string) {
    counter(actor, branchId);
    return this.read(actor, { appointmentId: id, branchId });
  }
  async branchAppointments(actor: Actor, branchId: string, query: CalendarQuery) {
    counter(actor, branchId);
    return this.deps.store.appointments(contextOf(actor), {
      ...pagination(query.page, query.pageSize),
      branchId,
      range: dateRange(query),
    });
  }
  async history(actor: Actor, branchId: string, id: string, page: number, pageSize: number) {
    const appointment = await this.branchAppointment(actor, branchId, id);
    return this.deps.store.history(
      contextOf(actor, appointment.tenantId),
      id,
      pagination(page, pageSize),
    );
  }
  async myAppointmentItems(actor: Actor, query: CalendarQuery) {
    staff(actor);
    return this.deps.store.assignedItems(contextOf(actor), actor.id, {
      ...pagination(query.page, query.pageSize),
      range: dateRange(query),
    });
  }
  async cancellationPreview(actor: Actor, id: string, requestId: string) {
    const appointment = await this.myAppointment(actor, id);
    const tenant = await this.tenant(actor, appointment.tenantId, requestId);
    return cancellationPreview(appointment, this.deps.clock.now(), tenant.cancelWindowHours);
  }

  async rescheduleSlots(
    actor: Actor,
    id: string,
    dateInput: string,
    requestId: string,
    branchId?: string,
  ): Promise<Interval[]> {
    this.scope(actor, branchId);
    const appointment = await this.read(actor, { appointmentId: id, branchId });
    const date = assertBookableDate(dateInput, this.deps.clock.now());
    const tenant = await this.tenant(actor, appointment.tenantId, requestId, true);
    this.canReschedule(
      actor,
      appointment,
      this.deps.clock.now(),
      tenant.cancelWindowHours,
      'Tra cứu giờ đổi lịch',
    );
    const day = await this.day(actor, appointment, date, requestId);
    return this.deps.store.transaction(contextOf(actor, appointment.tenantId), async (tx) => {
      const now = await tx.now();
      return findSlots({
        day,
        items: appointment.items.map((i) => ({ serviceId: i.serviceId })),
        now,
        busy: busyFrom(await tx.blocking(dayQuery(day)), now, {
          itemIds: appointment.items.map((i) => i.id),
        }),
      });
    });
  }

  async reschedule<R>(
    actor: Actor,
    id: string,
    input: RescheduleRequest,
    meta: MutationMeta,
    present: (a: AppointmentSnapshot) => R,
    branchId?: string,
  ): Promise<Outcome<R>> {
    this.scope(actor, branchId);
    writable(actor);
    const date = assertLocalDate(input.date, 'date');
    const startAt = parseInstant(input.startAt, 'startAt');
    const reason = normalizeReason(input.reason);
    if (actor.role === 'CUSTOMER')
      input.items.forEach((i, n) => {
        if (i.staffId != null)
          invalid(`items[${n}].staffId`, 'Khách không chọn KTV; hệ thống tự xếp KTV phù hợp');
      });
    const request = this.request(
      actor,
      branchId ? 'frontDeskReschedule' : 'rescheduleMine',
      meta.key,
      { id, branchId, ...input, reason },
    );
    const stored = await this.deps.store.storedOutcome(request);
    if (stored) return stored as Outcome<R>;
    assertBookableDate(date, this.deps.clock.now());
    const original = await this.read(actor, { appointmentId: id, branchId });
    assertSameServices(
      original.items.map((i) => i.serviceId),
      input.items,
    );
    const tenant = await this.tenant(actor, original.tenantId, meta.requestId, true);
    this.canReschedule(actor, original, this.deps.clock.now(), tenant.cancelWindowHours, reason);
    const day = await this.day(actor, original, date, meta.requestId);
    return this.mutate(
      actor,
      { appointmentId: id, branchId },
      request,
      meta,
      present,
      async (tx, current, now) => {
        const history = this.canReschedule(actor, current, now, tenant.cancelWindowHours, reason);
        assertSameServices(
          current.items.map((i) => i.serviceId),
          input.items,
        );
        await tx.savePlanningSnapshot(day);
        assertBookableDate(date, now);
        assertBookableStart(day, startAt, now);
        // Release and insert share one transaction, so any conflict restores every old row.
        await tx.release({ itemIds: current.items.map((i) => i.id) });
        const plan =
          planVisit({
            day,
            items: input.items,
            startAt,
            busy: busyFrom(await tx.blocking(dayQuery(day)), now),
          }) ?? fail(409, 'SLOT_TAKEN', 'Khung giờ không còn trống');
        const priced = keepBookedPrices(plan, current.items);
        const appointment: AppointmentSnapshot = {
          ...current,
          startAt: plan.startAt,
          endAt: plan.endAt,
          version: current.version + 1,
          items: priced.items.map((item) => {
            const old = current.items.find((i) => i.serviceId === item.serviceId)!;
            return {
              ...item,
              serviceName: old.serviceName,
              id: old.id,
              status: old.status,
              version: old.version + 1,
            };
          }),
        };
        await tx.insert(
          occupancyDrafts(
            appointment.branchId,
            appointment.items,
            appointment.items.map((i) => ({ holdId: null, itemId: i.id, expiresAt: null })),
          ),
        );
        return {
          appointment,
          history,
          event: appointmentChangedEvent(
            appointment,
            'appointment.rescheduled.v1',
            this.eventMeta(meta, now),
            actor.id,
          ),
        };
      },
      date,
    );
  }

  async cancel<R>(
    actor: Actor,
    id: string,
    input: Cancellation,
    meta: MutationMeta,
    present: (a: AppointmentSnapshot) => R,
    branchId?: string,
  ): Promise<Outcome<R>> {
    this.scope(actor, branchId);
    writable(actor);
    const cancellation: Cancellation = {
      cause: branchId ? input.cause : 'CUSTOMER',
      reason: normalizeReason(input.reason),
    };
    const request = this.request(actor, branchId ? 'frontDeskCancel' : 'cancelMine', meta.key, {
      id,
      branchId,
      ...cancellation,
    });
    const stored = await this.deps.store.storedOutcome(request);
    if (stored) return stored as Outcome<R>;
    const original = await this.read(actor, { appointmentId: id, branchId });
    const window =
      actor.role === 'CUSTOMER'
        ? (await this.tenant(actor, original.tenantId, meta.requestId)).cancelWindowHours
        : 2;
    return this.mutate(
      actor,
      { appointmentId: id, branchId },
      request,
      meta,
      present,
      async (tx, current, now) => {
        if (actor.role === 'CUSTOMER') assertSelfService(current, now, window);
        const history = cancel(current, cancellation);
        const appointment = this.terminal(current, history.toStatus, history.cancellation, actor);
        await tx.release({ itemIds: current.items.map((i) => i.id) });
        return {
          appointment,
          history,
          event: appointmentChangedEvent(
            appointment,
            'appointment.cancelled.v1',
            this.eventMeta(meta, now),
            actor.id,
          ),
        };
      },
    );
  }

  async checkIn<R>(
    actor: Actor,
    branchId: string,
    id: string,
    meta: MutationMeta,
    present: (a: AppointmentSnapshot) => R,
  ) {
    counter(actor, branchId);
    writable(actor);
    const request = this.request(actor, 'Checkin', meta.key, { branchId, id });
    return this.mutate(
      actor,
      { appointmentId: id, branchId },
      request,
      meta,
      present,
      async (_tx, current) => {
        const history = checkIn(current);
        return {
          appointment: { ...current, status: history.toStatus, version: current.version + 1 },
          history,
        };
      },
    );
  }
  async noShow<R>(
    actor: Actor,
    branchId: string,
    id: string,
    meta: MutationMeta,
    present: (a: AppointmentSnapshot) => R,
  ) {
    counter(actor, branchId);
    writable(actor);
    const request = this.request(actor, 'Noshow', meta.key, { branchId, id });
    return this.mutate(
      actor,
      { appointmentId: id, branchId },
      request,
      meta,
      present,
      async (tx, current, now) => {
        const history = markNoShow(current, now);
        const appointment = this.terminal(current, history.toStatus, history.cancellation, actor);
        await tx.release({ itemIds: current.items.map((i) => i.id) });
        return {
          appointment,
          history,
          event: appointmentChangedEvent(
            appointment,
            'appointment.cancelled.v1',
            this.eventMeta(meta, now),
            actor.id,
          ),
        };
      },
    );
  }
  async checkOut<R>(
    actor: Actor,
    branchId: string,
    id: string,
    meta: MutationMeta,
    present: (a: AppointmentSnapshot) => R,
  ) {
    counter(actor, branchId);
    writable(actor);
    const request = this.request(actor, 'checkout', meta.key, { branchId, id });
    return this.mutate(
      actor,
      { appointmentId: id, branchId },
      request,
      meta,
      present,
      async (_tx, current, now) => {
        const history = checkOut(current);
        const appointment = { ...current, status: history.toStatus, version: current.version + 1 };
        return {
          appointment,
          history,
          status: 202,
          event: appointmentChangedEvent(
            appointment,
            'appointment.completed.v1',
            this.eventMeta(meta, now),
            actor.id,
          ),
        };
      },
    );
  }
  async itemStatus<R>(
    actor: Actor,
    itemId: string,
    status: 'IN_PROGRESS' | 'DONE',
    meta: MutationMeta,
    present: (a: AppointmentSnapshot) => R,
    scope?: { branchId: string; appointmentId: string },
  ) {
    if (scope) counter(actor, scope.branchId);
    else staff(actor);
    writable(actor);
    const lookup: AppointmentLookup = {
      ...scope,
      itemId,
      ...(scope ? {} : { staffUserId: actor.id }),
    };
    const request = this.request(actor, scope ? 'frontDeskItemStatus' : 'myItemStatus', meta.key, {
      itemId,
      status,
      ...scope,
    });
    return this.mutate(actor, lookup, request, meta, present, async (tx, current, now) => {
      if (!scope && !(await tx.staffOwnsItem(itemId, actor.id))) missing();
      const item = current.items.find((i) => i.id === itemId) ?? missing();
      const change = changeItemStatus(
        current,
        itemId,
        status,
        scope
          ? { role: actor.role as 'BRANCH_MANAGER' | 'RECEPTIONIST' }
          : { role: 'STAFF', staffId: item.staffId },
      );
      const changed = { ...item, status: change.toStatus, version: item.version + 1 };
      const appointment = {
        ...current,
        version: current.version + 1,
        items: current.items.map((i) => (i.id === itemId ? changed : i)),
      };
      return {
        appointment,
        ...(change.completed
          ? { event: itemCompletedEvent(appointment, changed, this.eventMeta(meta, now), actor.id) }
          : {}),
      };
    });
  }

  private scope(actor: Actor, branchId?: string) {
    if (branchId) counter(actor, branchId);
    else customer(actor);
  }
  private async read(actor: Actor, lookup: AppointmentLookup): Promise<AppointmentSnapshot> {
    return (await this.deps.store.appointment(contextOf(actor), lookup)) ?? missing();
  }
  private request(actor: Actor, operation: string, key: string, body: unknown): IdempotencyRequest {
    return {
      actorId: actor.id,
      operation,
      key,
      hash: createHash('sha256').update(JSON.stringify({ operation, body })).digest('hex'),
    };
  }
  private eventMeta(meta: MutationMeta, now: Date) {
    return { eventId: randomUUID(), requestId: meta.requestId, occurredAt: now };
  }
  private async tenant(actor: Actor, tenantId: string, requestId: string, bookable = false) {
    const tenant = await this.deps.identity.tenant(tenantId, {
      requestId,
      bearerToken: actor.bearerToken,
    });
    if (tenant.id !== tenantId) fail(503, 'DEPENDENCY_UNAVAILABLE', 'Dữ liệu spa không hợp lệ');
    if (bookable && !OPERATIONAL_TENANT_STATUSES.includes(tenant.status))
      fail(
        403,
        tenant.status === 'SUSPENDED' ? 'TENANT_SUSPENDED' : 'FORBIDDEN',
        'Spa đang tạm ngừng nhận lịch hẹn mới',
      );
    return tenant;
  }
  private async day(
    actor: Actor,
    appointment: AppointmentSnapshot,
    date: string,
    requestId: string,
  ) {
    const scope = { tenantId: appointment.tenantId, branchId: appointment.branchId, date };
    const context = { requestId, bearerToken: actor.bearerToken };
    const [catalog, workforce] = await Promise.all([
      this.deps.catalog.publishedDay(scope, context),
      this.deps.workforce.publishedDay(scope, context),
    ]);
    return planningDay(scope, catalog, workforce);
  }
  private canReschedule(
    actor: Actor,
    appointment: AppointmentSnapshot,
    now: Date,
    window: number,
    reason: string,
  ) {
    if (actor.role === 'CUSTOMER') assertSelfService(appointment, now, window);
    return reschedule(appointment, reason);
  }
  private terminal(
    current: AppointmentSnapshot,
    status: AppointmentSnapshot['status'],
    cancellation: Cancellation,
    actor: Actor,
  ): AppointmentSnapshot {
    return {
      ...current,
      status,
      version: current.version + 1,
      cancellation: { ...cancellation, cancelledBy: actor.id },
      items: current.items.map((i) =>
        i.status === 'DONE' || i.status === 'CANCELLED'
          ? i
          : { ...i, status: 'CANCELLED', version: i.version + 1 },
      ),
    };
  }
  private async mutate<R>(
    actor: Actor,
    lookup: AppointmentLookup,
    request: IdempotencyRequest,
    meta: MutationMeta,
    present: (a: AppointmentSnapshot) => R,
    change: (tx: BookingTransaction, current: AppointmentSnapshot, now: Date) => Promise<Change>,
    newDate?: string,
  ): Promise<Outcome<R>> {
    const stored = await this.deps.store.storedOutcome(request);
    if (stored) return stored as Outcome<R>;
    // Each retry releases all locks first. Never add an earlier day lock while holding a row lock.
    for (let attempt = 0; attempt < 5; attempt++) {
      const before = await this.read(actor, lookup);
      const oldDate = vnDateOf(before.startAt);
      try {
        return await this.deps.store.transaction(contextOf(actor, before.tenantId), (tx) =>
          tx.idempotent(request, async () => {
            await tx.prepareDays(newDate ? [oldDate, newDate] : [oldDate]);
            const current = (await tx.lockAppointment(before.id)) ?? missing();
            if (
              current.tenantId !== before.tenantId ||
              (lookup.branchId && current.branchId !== lookup.branchId) ||
              (actor.role === 'CUSTOMER' && current.customerId !== actor.customerId)
            )
              missing();
            if (vnDateOf(current.startAt) !== oldDate) throw new DayChanged();
            const now = await tx.now();
            const result = await change(tx, current, now);
            await tx.updateAppointment(result.appointment, current.version);
            if (result.history)
              await tx.appendHistory({
                appointmentId: current.id,
                ...result.history,
                actorId: actor.id,
              });
            if (result.event) await tx.appendOutbox(result.event);
            await tx.appendAudit({
              actorId: actor.id,
              action: `appointment.${request.operation}`,
              entityType: 'appointment',
              entityId: current.id,
              before: auditSnapshot(current),
              after: auditSnapshot(result.appointment),
              reason: result.history?.reason ?? result.reason ?? null,
              requestId: meta.requestId,
            });
            return { status: result.status ?? 200, body: present(result.appointment) };
          }),
        );
      } catch (error) {
        if (!(error instanceof DayChanged)) throw error;
      }
    }
    return fail(409, 'REQUEST_IN_PROGRESS', 'Lịch hẹn đang được thay đổi, vui lòng thử lại');
  }
}
