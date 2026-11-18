import { createHash, randomUUID } from 'node:crypto';
import { appointmentCode, created } from '../domain/appointment';
import { MAX_NAME_LENGTH, normalizePhone, assertPhone } from '../domain/customer';
import { fail, invalid } from '../domain/errors';
import {
  assertHoldConsumable,
  holdExpiresAt,
  isHoldExpired,
  releaseDecision,
} from '../domain/hold';
import type { AppointmentSnapshot, HoldItem, HoldSnapshot } from '../domain/model';
import { busyFrom, occupancyDrafts } from '../domain/occupancy';
import {
  assertBookableDate,
  assertBookableStart,
  findSlots,
  isPlanStillValid,
  planVisit,
  validateVisitItems,
  type VisitItemRequest,
} from '../domain/planner';
import {
  planningDay,
  revisionsOf,
  sameRevisions,
  type PlanningDay,
  type PlanningScope,
} from '../domain/planning';
import { parseInstant, vnDayRange, type Interval, type LocalDate } from '../domain/time';
import { appointmentCreatedEvent } from './events';
import {
  OPERATIONAL_TENANT_STATUSES,
  type AccessPort,
  type Actor,
  type BookingStore,
  type BookingTransaction,
  type CallContext,
  type CatalogPlanningPort,
  type Clock,
  type CustomerSnapshot,
  type DbContext,
  type IdempotencyRequest,
  type IdentityPort,
  type OccupancyQuery,
  type Outcome,
  type TenantInfo,
  type WorkforcePlanningPort,
} from './ports';

/**
 * Use case D2 (FR-BOOK-01/02/03/07/11, FR-RES-03/04/05): tìm slot, giữ chỗ 10 phút, nhả hold,
 * xác nhận hold thành lịch và lễ tân đặt hộ. Thứ tự bắt buộc (booking AGENTS, BR09/BR10):
 * snapshot ngày bất biến + identity lấy TRƯỚC giao dịch (không HTTP khi giữ khóa) → khóa
 * tenant+ngày và nhả hold hết hạn → khóa hold → lập lịch/revalidate trên occupancy → ghi lịch,
 * items, occupancy, history, outbox, audit, idempotency trong MỘT transaction.
 */
export const OPERATIONS = {
  createHold: 'createHold',
  releaseHold: 'releaseHold',
  bookHold: 'bookHold',
  frontDeskBooking: 'frontDeskBooking',
} as const;

export interface HoldRequest {
  readonly tenantId: string;
  readonly branchId: string;
  readonly date: string;
  readonly startAt: string;
  readonly items: readonly VisitItemRequest[];
}

export interface ConfirmHoldRequest {
  readonly holdId: string;
  readonly note?: string;
}

export interface ReservationRequest {
  readonly customerId: string;
  readonly customerPhone?: string;
  readonly date: string;
  readonly startAt: string;
  readonly items: readonly VisitItemRequest[];
  readonly note?: string;
}

/** Idempotency-Key của caller + requestId của gateway (UUID, đi vào outbox/audit). */
export interface MutationMeta {
  readonly key: string;
  readonly requestId: string;
}

export interface BookingDependencies {
  readonly store: BookingStore;
  readonly catalog: CatalogPlanningPort;
  readonly workforce: WorkforcePlanningPort;
  readonly identity: IdentityPort;
  readonly access: AccessPort;
  readonly clock: Clock;
}

const MAX_NOTE_LENGTH = 1000;

function slotTaken(): never {
  return fail(409, 'SLOT_TAKEN', 'Khung giờ không còn trống');
}
function holdNotFound(): never {
  return fail(404, 'NOT_FOUND', 'Không tìm thấy giữ chỗ');
}
function holdExpired(): never {
  return fail(
    409,
    'SLOT_HOLD_EXPIRED',
    'Giữ chỗ đã hết hạn hoặc đã được sử dụng, vui lòng chọn lại giờ',
  );
}
function badDependency(): never {
  return fail(503, 'DEPENDENCY_UNAVAILABLE', 'Dữ liệu từ dịch vụ phụ thuộc không hợp lệ');
}

function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

const canonicalItems = (items: readonly VisitItemRequest[]) =>
  items.map((item) => ({ serviceId: item.serviceId, staffId: item.staffId ?? null }));

function normalizeNote(note: string | undefined): string | null {
  if (note === undefined) return null;
  const value = note.trim();
  if (value.length > MAX_NOTE_LENGTH) invalid('note', `Ghi chú tối đa ${MAX_NOTE_LENGTH} ký tự`);
  return value || null;
}

function requireCustomer(actor: Actor): string {
  if (actor.role !== 'CUSTOMER' || !actor.customerId)
    fail(403, 'FORBIDDEN', 'Chỉ khách hàng được giữ chỗ và xác nhận lịch trực tuyến');
  return actor.customerId;
}

/** ADR10 / baseline mục 9: P0 khách để hệ thống chọn KTV; chỉ quầy được chỉ định KTV. */
function assertAutoAssigned(items: readonly VisitItemRequest[]): void {
  items.forEach((item, index) => {
    if (item.staffId !== undefined && item.staffId !== null)
      invalid(`items[${index}].staffId`, 'Khách không chọn KTV; hệ thống tự xếp KTV phù hợp');
  });
}

/** ADR14 / FR-BILL-06: tenant SUSPENDED không nhận đặt/đổi lịch mới; kiểm live, không cache. */
function assertBookableTenant(tenant: TenantInfo, notOperational: () => never): TenantInfo {
  if (tenant.status === 'SUSPENDED')
    fail(403, 'TENANT_SUSPENDED', 'Spa đang tạm ngừng nhận lịch hẹn mới');
  if (!OPERATIONAL_TENANT_STATUSES.includes(tenant.status)) notOperational();
  return tenant;
}

/** RBAC: chỉ lễ tân đặt hộ, đúng branch trong JWT (contract x-roles RECEPTIONIST). */
function requireReceptionist(actor: Actor, branchId: string): TenantInfo {
  if (actor.role !== 'RECEPTIONIST') fail(403, 'FORBIDDEN', 'Chỉ lễ tân được đặt lịch hộ khách');
  if (!actor.tenantId || actor.branchId !== branchId)
    fail(403, 'FORBIDDEN', 'Bạn không có quyền với chi nhánh này');
  if (!actor.tenant || actor.tenant.id !== actor.tenantId) badDependency();
  return assertBookableTenant(actor.tenant, () =>
    fail(403, 'FORBIDDEN', 'Spa chưa được phép nhận lịch hẹn'),
  );
}

function customerContext(actor: Actor, tenantId: string, customerId: string): DbContext {
  return { tenantId, userId: actor.id, role: 'CUSTOMER', customerId };
}

function staffContext(actor: Actor, tenantId: string): DbContext {
  return { tenantId, userId: actor.id, role: actor.role, customerId: null };
}

/** Chỗ bận của mọi KTV/tài nguyên trong snapshot suốt ngày VN (KTV tính mọi branch của tenant). */
function dayQuery(day: PlanningDay): OccupancyQuery {
  return {
    range: vnDayRange(day.date),
    staffIds: day.workforce.staff.map((staff) => staff.id),
    resourceIds: day.catalog.resources.map((resource) => resource.id),
  };
}

function planQuery(plan: Interval & { readonly items: readonly HoldItem[] }): OccupancyQuery {
  return {
    range: { startAt: plan.startAt, endAt: plan.endAt },
    staffIds: [...new Set(plan.items.map((item) => item.staffId))],
    resourceIds: [...new Set(plan.items.flatMap((item) => item.resourceIds))],
  };
}

/** Hồ sơ khách từ identity phải đúng hồ sơ được hỏi và đúng định dạng lưu snapshot. */
function verifiedCustomer(
  raw: CustomerSnapshot,
  customerId: string,
  withEmail: boolean,
): CustomerSnapshot {
  const fullName = typeof raw.fullName === 'string' ? raw.fullName.trim() : '';
  const phone = typeof raw.phone === 'string' ? normalizePhone(raw.phone) : null;
  if (raw.id !== customerId || !fullName || fullName.length > MAX_NAME_LENGTH || !phone)
    badDependency();
  return { id: customerId, fullName, phone, email: withEmail ? (raw.email ?? null) : null };
}

export class BookingService {
  constructor(private readonly deps: BookingDependencies) {}

  authenticate(authorization: string | undefined, requestId: string): Promise<Actor> {
    return this.deps.access.authenticate(authorization, requestId);
  }

  /**
   * FR-BOOK-02/11, FR-RES-03: slot mà CẢ KTV lẫn mọi tài nguyên đều trống trên ngày đã publish.
   * Chỉ đọc, không khóa, không tạo hold; guest chỉ thấy tenant trong public directory.
   */
  async availableSlots(
    tenantId: string,
    branchId: string,
    date: string,
    items: readonly VisitItemRequest[],
    requestId: string,
  ): Promise<Interval[]> {
    const local = assertBookableDate(date, this.deps.clock.now());
    validateVisitItems(items);
    const context: CallContext = { requestId, bearerToken: null };
    const tenant = await this.deps.identity.tenant(tenantId, context);
    if (tenant.id !== tenantId) badDependency();
    if (tenant.status === 'PENDING' || tenant.status === 'REJECTED')
      fail(404, 'NOT_FOUND', 'Không tìm thấy spa');
    const day = await this.planningDay({ tenantId, branchId, date: local }, context);
    return this.deps.store.transaction({ tenantId }, async (tx) => {
      const now = await tx.now();
      assertBookableDate(local, now);
      const busy = busyFrom(await tx.blocking(dayQuery(day)), now);
      return findSlots({ day, items, busy, now });
    });
  }

  /** FR-RES-04 / BR09: giữ KTV + tài nguyên 10 phút bằng occupancy có hạn. */
  async createHold<R>(
    actor: Actor,
    input: HoldRequest,
    meta: MutationMeta,
    present: (hold: HoldSnapshot) => R,
  ): Promise<Outcome<R>> {
    const customerId = requireCustomer(actor);
    const date = assertBookableDate(input.date, this.deps.clock.now());
    const startAt = parseInstant(input.startAt, 'startAt');
    validateVisitItems(input.items);
    assertAutoAssigned(input.items);
    const request = this.request(actor, OPERATIONS.createHold, meta.key, {
      tenantId: input.tenantId,
      branchId: input.branchId,
      date,
      startAt: input.startAt,
      items: canonicalItems(input.items),
    });
    return this.once(request, async () => {
      const context = { requestId: meta.requestId, bearerToken: actor.bearerToken };
      const tenant = await this.bookableTenant(input.tenantId, context);
      const day = await this.planningDay(
        { tenantId: input.tenantId, branchId: input.branchId, date },
        context,
      );
      return this.deps.store.transaction(customerContext(actor, input.tenantId, customerId), (tx) =>
        tx.idempotent(request, async () => {
          await tx.prepareDays([date]);
          await tx.savePlanningSnapshot(day);
          const now = await tx.now();
          assertBookableDate(date, now);
          assertBookableStart(day, startAt, now);
          const busy = busyFrom(await tx.blocking(dayQuery(day)), now);
          const plan = planVisit({ day, items: input.items, startAt, busy }) ?? slotTaken();
          const hold: HoldSnapshot = {
            id: randomUUID(),
            tenantId: input.tenantId,
            customerId,
            branchId: input.branchId,
            date,
            startAt: plan.startAt,
            endAt: plan.endAt,
            expiresAt: holdExpiresAt(now),
            consumedAt: null,
            catalogRevision: plan.catalogRevision,
            workforceRevision: plan.workforceRevision,
            taxRate: tenant.taxRate,
            // ID item cấp sẵn, trở thành appointment_item.id khi xác nhận (README booking B7).
            items: plan.items.map((item) => ({ ...item, id: randomUUID() })),
          };
          await tx.insertHold(hold);
          await tx.insert(
            occupancyDrafts(
              hold.branchId,
              hold.items,
              hold.items.map(() => ({
                holdId: hold.id,
                itemId: null,
                expiresAt: hold.expiresAt,
              })),
            ),
          );
          return { status: 201, body: present(hold) };
        }),
      );
    });
  }

  /** Khách nhả hold của mình; hold người khác 404, hold đã thành lịch 409. */
  async releaseHold(actor: Actor, holdId: string, meta: MutationMeta): Promise<Outcome<null>> {
    const customerId = requireCustomer(actor);
    const request = this.request(actor, OPERATIONS.releaseHold, meta.key, { holdId });
    return this.once(request, async () => {
      const held = (await this.deps.store.customerHold(customerId, holdId)) ?? holdNotFound();
      return this.deps.store.transaction(customerContext(actor, held.tenantId, customerId), (tx) =>
        tx.idempotent(request, async () => {
          await tx.prepareDays([held.date]);
          const hold = await tx.lockHold(holdId);
          if (releaseDecision(hold, customerId, await tx.now()) === 'RELEASE')
            await tx.release({ holdId });
          return { status: 204, body: null };
        }),
      );
    });
  }

  /**
   * FR-BOOK-01 / BR10: consume hold atomically, NONE → CONFIRMED. Revalidate snapshot (revision
   * phải trùng hold) và occupancy dưới khóa; giá/thuế giữ theo hold; chỉ chủ hold được consume.
   */
  async bookHold<R>(
    actor: Actor,
    input: ConfirmHoldRequest,
    meta: MutationMeta,
    present: (appointment: AppointmentSnapshot) => R,
  ): Promise<Outcome<R>> {
    const customerId = requireCustomer(actor);
    const note = normalizeNote(input.note);
    const request = this.request(actor, OPERATIONS.bookHold, meta.key, {
      holdId: input.holdId,
      note,
    });
    return this.once(request, async () => {
      const held = (await this.deps.store.customerHold(customerId, input.holdId)) ?? holdNotFound();
      // Báo sớm, không gọi phụ thuộc cho hold chắc chắn không dùng được; kiểm lại dưới khóa.
      if (held.consumedAt !== null || isHoldExpired(held, this.deps.clock.now())) holdExpired();
      const context = { requestId: meta.requestId, bearerToken: actor.bearerToken };
      await this.bookableTenant(held.tenantId, context);
      const customer = verifiedCustomer(
        await this.deps.identity.customer(customerId, null, context),
        customerId,
        true,
      );
      const day = await this.planningDay(
        { tenantId: held.tenantId, branchId: held.branchId, date: held.date },
        context,
      );
      // Snapshot đã publish là bất biến (ADR04): revision lệch nghĩa là phụ thuộc vi phạm hợp đồng.
      if (!sameRevisions(revisionsOf(day), held))
        fail(503, 'DEPENDENCY_UNAVAILABLE', 'Snapshot lập lịch đã công bố không còn khớp giữ chỗ');
      return this.deps.store.transaction(customerContext(actor, held.tenantId, customerId), (tx) =>
        tx.idempotent(request, async () => {
          await tx.prepareDays([held.date]);
          const hold = await tx.lockHold(held.id);
          const now = await tx.now();
          assertHoldConsumable(hold, customerId, now);
          // Baseline mục 9: lịch mới phải bắt đầu >= now; hold không còn dùng được.
          if (hold.startAt.getTime() < now.getTime()) holdExpired();
          const busy = busyFrom(await tx.blocking(planQuery(hold)), now, { holdId: hold.id });
          if (!isPlanStillValid(day, hold, busy)) slotTaken();
          const appointment = await this.newAppointment(tx, {
            plan: hold,
            items: hold.items,
            customer,
            note,
            taxRate: hold.taxRate,
            bookedBy: actor.id,
          });
          // Nhả chỗ của hold rồi ghi chỗ của item trong cùng giao dịch (EXCLUDE vẫn là lớp cuối).
          await tx.release({ holdId: hold.id });
          await tx.consumeHold(hold.id);
          await this.persistCreated(tx, appointment, actor, meta.requestId, now, 'CUSTOMER');
          return { status: 201, body: present(appointment) };
        }),
      );
    });
  }

  /**
   * FR-BOOK-03 / BR10: lễ tân đặt hộ, CONFIRMED ngay, tranh cùng occupancy với hold của khách.
   * Khách: có customerPhone thì identity xác minh (ADR14), không có thì chỉ snapshot lịch cũ
   * của khách tại branch; email chỉ lấy từ snapshot local cùng branch.
   */
  async frontDeskBook<R>(
    actor: Actor,
    branchId: string,
    input: ReservationRequest,
    meta: MutationMeta,
    present: (appointment: AppointmentSnapshot) => R,
  ): Promise<Outcome<R>> {
    const tenant = requireReceptionist(actor, branchId);
    const date = assertBookableDate(input.date, this.deps.clock.now());
    const startAt = parseInstant(input.startAt, 'startAt');
    validateVisitItems(input.items);
    const phone =
      input.customerPhone === undefined ? null : assertPhone(input.customerPhone, 'customerPhone');
    const note = normalizeNote(input.note);
    const request = this.request(actor, OPERATIONS.frontDeskBooking, meta.key, {
      branchId,
      customerId: input.customerId,
      customerPhone: phone,
      date,
      startAt: input.startAt,
      items: canonicalItems(input.items),
      note,
    });
    return this.once(request, async () => {
      const context = { requestId: meta.requestId, bearerToken: actor.bearerToken };
      const verified = phone
        ? verifiedCustomer(
            await this.deps.identity.customer(
              input.customerId,
              { tenantId: tenant.id, branchId, phone },
              context,
            ),
            input.customerId,
            false,
          )
        : null;
      const day = await this.planningDay({ tenantId: tenant.id, branchId, date }, context);
      return this.deps.store.transaction(staffContext(actor, tenant.id), (tx) =>
        tx.idempotent(request, async () => {
          const local = await tx.branchCustomer(branchId, input.customerId);
          const customer = verified
            ? { ...verified, email: local?.email ?? null }
            : (local ??
              fail(
                404,
                'NOT_FOUND',
                'Không tìm thấy khách trong phạm vi chi nhánh; hãy tra cứu lại bằng số điện thoại',
              ));
          await tx.prepareDays([date]);
          await tx.savePlanningSnapshot(day);
          const now = await tx.now();
          assertBookableDate(date, now);
          assertBookableStart(day, startAt, now);
          const busy = busyFrom(await tx.blocking(dayQuery(day)), now);
          const plan = planVisit({ day, items: input.items, startAt, busy }) ?? slotTaken();
          const appointment = await this.newAppointment(tx, {
            plan,
            items: plan.items.map((item) => ({ ...item, id: randomUUID() })),
            customer,
            note,
            taxRate: tenant.taxRate,
            bookedBy: actor.id,
          });
          await this.persistCreated(tx, appointment, actor, meta.requestId, now, 'FRONT_DESK');
          return { status: 201, body: present(appointment) };
        }),
      );
    });
  }

  private request(actor: Actor, operation: string, key: string, body: unknown): IdempotencyRequest {
    return { actorId: actor.id, operation, key, hash: sha256({ operation, body }) };
  }

  /** Replay DONE trả nguyên kết quả mà không gọi lại phụ thuộc; bước trong TX kiểm lại. */
  private async once<T>(
    request: IdempotencyRequest,
    run: () => Promise<Outcome<T>>,
  ): Promise<Outcome<T>> {
    const stored = await this.deps.store.storedOutcome(request);
    return stored ? (stored as Outcome<T>) : run();
  }

  private async bookableTenant(tenantId: string, context: CallContext): Promise<TenantInfo> {
    const tenant = await this.deps.identity.tenant(tenantId, context);
    if (tenant.id !== tenantId) badDependency();
    return assertBookableTenant(tenant, () => fail(404, 'NOT_FOUND', 'Không tìm thấy spa'));
  }

  /** Hai snapshot đã publish, lấy song song và TRƯỚC khi mở giao dịch DB. */
  private async planningDay(scope: PlanningScope, context: CallContext): Promise<PlanningDay> {
    const [catalog, workforce] = await Promise.all([
      this.deps.catalog.publishedDay(scope, context),
      this.deps.workforce.publishedDay(scope, context),
    ]);
    return planningDay(scope, catalog, workforce);
  }

  private async newAppointment(
    tx: BookingTransaction,
    input: {
      readonly plan: Interval & {
        readonly tenantId: string;
        readonly branchId: string;
        readonly date: LocalDate;
      };
      readonly items: readonly HoldItem[];
      readonly customer: CustomerSnapshot;
      readonly note: string | null;
      readonly taxRate: number;
      readonly bookedBy: string;
    },
  ): Promise<AppointmentSnapshot> {
    const { plan, customer } = input;
    const sequence = await tx.nextAppointmentSequence(plan.date);
    return {
      id: randomUUID(),
      code: appointmentCode(plan.date, sequence),
      tenantId: plan.tenantId,
      branchId: plan.branchId,
      customerId: customer.id,
      customerName: customer.fullName,
      customerPhone: customer.phone,
      customerEmail: customer.email,
      startAt: plan.startAt,
      endAt: plan.endAt,
      status: 'CONFIRMED',
      items: input.items.map((item) => ({ ...item, status: 'PENDING' as const, version: 1 })),
      depositMode: 'NONE',
      depositAmount: 0,
      taxRate: input.taxRate,
      note: input.note,
      bookedBy: input.bookedBy,
      cancellation: null,
      version: 1,
    };
  }

  /** Lịch + items + occupancy của item + history CREATED + outbox created + audit, cùng TX. */
  private async persistCreated(
    tx: BookingTransaction,
    appointment: AppointmentSnapshot,
    actor: Actor,
    requestId: string,
    now: Date,
    channel: 'CUSTOMER' | 'FRONT_DESK',
  ): Promise<void> {
    await tx.insertAppointment(appointment);
    await tx.insert(
      occupancyDrafts(
        appointment.branchId,
        appointment.items,
        appointment.items.map((item) => ({ holdId: null, itemId: item.id, expiresAt: null })),
      ),
    );
    const change = created();
    await tx.appendHistory({
      appointmentId: appointment.id,
      kind: change.kind,
      fromStatus: change.fromStatus,
      toStatus: change.toStatus,
      actorId: actor.id,
      reason: change.reason,
    });
    await tx.appendOutbox(
      appointmentCreatedEvent(appointment, { eventId: randomUUID(), requestId, occurredAt: now }),
    );
    await tx.appendAudit({
      actorId: actor.id,
      action: 'appointment.created',
      entityType: 'appointment',
      entityId: appointment.id,
      before: null,
      after: {
        channel,
        status: appointment.status,
        branchId: appointment.branchId,
        customerId: appointment.customerId,
        code: appointment.code,
        itemIds: appointment.items.map((item) => item.id),
      },
      reason: null,
      requestId,
    });
  }
}
