import { fail, invalid } from './errors';
import type { Busy, OccupancyKind } from './occupancy';
import type {
  PlanningDay,
  PlanningResource,
  PlanningRevisions,
  PlanningService,
  PlanningStaff,
} from './planning';
import {
  addMinutes,
  assertLocalDate,
  ceilToSlot,
  covers,
  isOnSlotGrid,
  MINUTE_MS,
  overlaps,
  roundUpToSlot,
  SLOT_MS,
  vnDateOf,
  type Interval,
  type LocalDate,
} from './time';

/**
 * Quy tắc chọn chỗ (BR08, FR-RES-03/05, FR-BOOK-02/11) trên snapshot ngày đã publish:
 * - 1..5 dịch vụ khác nhau, nối tiếp nhau, mỗi dịch vụ làm tròn lên 15 phút;
 * - cả lượt nằm trọn giờ mở cửa; start theo lưới 15 phút;
 * - mỗi item có KTV đúng chuyên môn, một ca phủ trọn item, không bận ở bất kỳ branch nào;
 * - mỗi item đủ MỌI loại/số lượng tài nguyên AVAILABLE + active, không bận;
 * - có thể đổi KTV/phòng giữa các item. Chọn ứng viên theo ID tăng dần để kết quả xác định.
 */
export const MIN_VISIT_ITEMS = 1;
export const MAX_VISIT_ITEMS = 5;

export interface VisitItemRequest {
  readonly serviceId: string;
  /** Quầy chỉ định KTV; null/undefined = hệ thống tự chọn (ADR10). */
  readonly staffId?: string | null;
}

export interface PlannedItem extends Interval {
  readonly serviceId: string;
  readonly serviceName: string;
  readonly staffId: string;
  readonly staffName: string;
  readonly resourceIds: readonly string[];
  /** Snapshot giá/rate tại ngày publish; HTTP DTO không trả hai rate này ra ngoài. */
  readonly unitPrice: number;
  readonly serviceCommissionRate: number | null;
  readonly staffCommissionRate: number | null;
}

export interface VisitPlan extends Interval, PlanningRevisions {
  readonly tenantId: string;
  readonly branchId: string;
  readonly date: LocalDate;
  readonly items: readonly PlannedItem[];
}

interface ResolvedItem {
  readonly service: PlanningService;
  readonly candidates: readonly PlanningStaff[];
  readonly minutes: number;
}

const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function validateVisitItems(items: readonly VisitItemRequest[]): void {
  if (!Array.isArray(items) || items.length < MIN_VISIT_ITEMS || items.length > MAX_VISIT_ITEMS)
    invalid('items', `Chọn từ ${MIN_VISIT_ITEMS} đến ${MAX_VISIT_ITEMS} dịch vụ`);
  const seen = new Set<string>();
  items.forEach((item, index) => {
    if (seen.has(item.serviceId))
      invalid(`items[${index}].serviceId`, 'Mỗi dịch vụ chỉ được chọn một lần trong một lượt hẹn');
    seen.add(item.serviceId);
  });
}

/** Kiểm tra tĩnh (không phụ thuộc giờ): dịch vụ có trong snapshot, KTV chỉ định hợp lệ. */
function resolveItems(day: PlanningDay, items: readonly VisitItemRequest[]): ResolvedItem[] {
  validateVisitItems(items);
  return items.map((item, index) => {
    const service =
      day.catalog.services.find((candidate) => candidate.id === item.serviceId) ??
      fail(404, 'NOT_FOUND', 'Dịch vụ không có trong ngày đã công bố của chi nhánh');
    if (item.staffId) {
      const chosen =
        day.workforce.staff.find((staff) => staff.id === item.staffId) ??
        fail(404, 'NOT_FOUND', 'Không tìm thấy KTV trong lịch làm việc đã công bố');
      if (!chosen.serviceIds.includes(service.id))
        invalid(`items[${index}].staffId`, 'KTV không đảm nhận dịch vụ đã chọn');
      return { service, candidates: [chosen], minutes: roundUpToSlot(service.durationMinutes) };
    }
    const candidates = day.workforce.staff
      .filter((staff) => staff.serviceIds.includes(service.id))
      .sort(byId);
    return { service, candidates, minutes: roundUpToSlot(service.durationMinutes) };
  });
}

function free(busy: readonly Busy[], kind: OccupancyKind, subjectId: string, slot: Interval) {
  return !busy.some((b) => b.kind === kind && b.subjectId === subjectId && overlaps(b, slot));
}

function usable(resource: PlanningResource, typeId: string, branchId: string) {
  return (
    resource.typeId === typeId &&
    resource.branchId === branchId &&
    resource.status === 'AVAILABLE' &&
    resource.isActive
  );
}

function pickResources(
  day: PlanningDay,
  service: PlanningService,
  slot: Interval,
  busy: readonly Busy[],
): string[] | null {
  const chosen: string[] = [];
  const requirements = [...service.requirements].sort((a, b) =>
    a.resourceTypeId < b.resourceTypeId ? -1 : a.resourceTypeId > b.resourceTypeId ? 1 : 0,
  );
  for (const requirement of requirements) {
    const available = day.catalog.resources
      .filter((resource) => usable(resource, requirement.resourceTypeId, day.branchId))
      .filter((resource) => !chosen.includes(resource.id))
      .filter((resource) => free(busy, 'RESOURCE', resource.id, slot))
      .sort(byId);
    if (available.length < requirement.quantity) return null;
    chosen.push(...available.slice(0, requirement.quantity).map((resource) => resource.id));
  }
  return chosen;
}

function place(
  day: PlanningDay,
  resolved: readonly ResolvedItem[],
  startAt: Date,
  busy: readonly Busy[],
): VisitPlan | null {
  const { openAt, closeAt } = day.catalog;
  if (!openAt || !closeAt) return null;
  const total = resolved.reduce((sum, item) => sum + item.minutes, 0);
  const visit = { startAt, endAt: addMinutes(startAt, total) };
  if (!covers({ startAt: openAt, endAt: closeAt }, visit)) return null;
  const items: PlannedItem[] = [];
  let cursor = startAt;
  for (const { service, candidates, minutes } of resolved) {
    const slot = { startAt: cursor, endAt: addMinutes(cursor, minutes) };
    const staff = candidates.find(
      (candidate) =>
        candidate.shifts.some((shift) => covers(shift, slot)) &&
        free(busy, 'STAFF', candidate.id, slot),
    );
    if (!staff) return null;
    const resourceIds = pickResources(day, service, slot, busy);
    if (!resourceIds) return null;
    items.push({
      ...slot,
      serviceId: service.id,
      serviceName: service.name,
      staffId: staff.id,
      staffName: staff.fullName,
      resourceIds,
      unitPrice: service.unitPrice,
      serviceCommissionRate: service.commissionRate,
      staffCommissionRate: staff.commissionRate,
    });
    cursor = slot.endAt;
  }
  return {
    tenantId: day.tenantId,
    branchId: day.branchId,
    date: day.date,
    catalogRevision: day.catalog.revision,
    workforceRevision: day.workforce.revision,
    ...visit,
    items,
  };
}

/** Ngày đặt phải có thật và >= hôm nay theo giờ Việt Nam (baseline mục 9). */
export function assertBookableDate(date: string, now: Date): LocalDate {
  const local = assertLocalDate(date);
  if (local < vnDateOf(now)) invalid('date', 'Không thể đặt lịch cho ngày đã qua');
  return local;
}

/** Giờ bắt đầu do client gửi: đúng lưới, thuộc ngày đã chọn (VN) và chưa qua. */
export function assertBookableStart(day: PlanningDay, startAt: Date, now: Date): void {
  if (!isOnSlotGrid(startAt)) invalid('startAt', 'Giờ bắt đầu phải theo lưới 15 phút');
  if (vnDateOf(startAt) !== day.date)
    invalid('startAt', 'Giờ bắt đầu phải thuộc ngày đã chọn (giờ Việt Nam)');
  if (startAt.getTime() < now.getTime()) invalid('startAt', 'Giờ bắt đầu đã qua');
}

/**
 * Lập phương án tại đúng `startAt`. `busy` phải lấy dưới khóa tenant-ngày và đã loại chỗ
 * của chính hold/appointment đang xác nhận/đổi. Trả null khi không xếp được (→ SLOT_TAKEN).
 */
export function planVisit(input: {
  readonly day: PlanningDay;
  readonly items: readonly VisitItemRequest[];
  readonly startAt: Date;
  readonly busy: readonly Busy[];
}): VisitPlan | null {
  return place(input.day, resolveItems(input.day, input.items), input.startAt, input.busy);
}

/**
 * BR10: xác nhận hold phải revalidate ĐÚNG phương án đã giữ (cùng KTV, tài nguyên, giờ và giá đã
 * báo) trên snapshot ngày bất biến và chỗ bận hiện tại — `busy` đã loại chính hold đó nhưng vẫn
 * giữ hold của khách khác. Không chọn lại KTV/phòng khác để khách không nhận lịch khác báo giá.
 */
export function isPlanStillValid(
  day: PlanningDay,
  plan: Interval & { readonly items: readonly PlannedItem[] },
  busy: readonly Busy[],
): boolean {
  const { openAt, closeAt } = day.catalog;
  if (!openAt || !closeAt || plan.items.length < MIN_VISIT_ITEMS) return false;
  if (plan.items.length > MAX_VISIT_ITEMS || !isOnSlotGrid(plan.startAt)) return false;
  if (!covers({ startAt: openAt, endAt: closeAt }, plan)) return false;
  const seen = new Set<string>();
  let cursor = plan.startAt;
  for (const item of plan.items) {
    const service = day.catalog.services.find((candidate) => candidate.id === item.serviceId);
    if (!service || seen.has(service.id) || item.startAt.getTime() !== cursor.getTime())
      return false;
    seen.add(service.id);
    const end = addMinutes(item.startAt, roundUpToSlot(service.durationMinutes));
    if (item.endAt.getTime() !== end.getTime()) return false;
    const staff = day.workforce.staff.find((candidate) => candidate.id === item.staffId);
    if (
      !staff ||
      !staff.serviceIds.includes(service.id) ||
      !staff.shifts.some((shift) => covers(shift, item)) ||
      !free(busy, 'STAFF', staff.id, item)
    )
      return false;
    if (new Set(item.resourceIds).size !== item.resourceIds.length) return false;
    const resources = item.resourceIds.map((id) =>
      day.catalog.resources.find((resource) => resource.id === id),
    );
    if (resources.some((resource) => !resource)) return false;
    const required = service.requirements.reduce((sum, r) => sum + r.quantity, 0);
    if (required !== resources.length) return false;
    for (const requirement of service.requirements) {
      const matching = resources.filter((resource) =>
        usable(resource!, requirement.resourceTypeId, day.branchId),
      );
      if (matching.length !== requirement.quantity) return false;
    }
    if (item.resourceIds.some((id) => !free(busy, 'RESOURCE', id, item))) return false;
    cursor = item.endAt;
  }
  return cursor.getTime() === plan.endAt.getTime();
}

/** Mọi giờ bắt đầu trên lưới 15 phút còn xếp được, từ max(mở cửa, now) tới hết giờ. */
export function findSlots(input: {
  readonly day: PlanningDay;
  readonly items: readonly VisitItemRequest[];
  readonly busy: readonly Busy[];
  readonly now: Date;
}): Interval[] {
  const resolved = resolveItems(input.day, input.items);
  const { openAt, closeAt } = input.day.catalog;
  if (!openAt || !closeAt) return [];
  const total = resolved.reduce((sum, item) => sum + item.minutes, 0) * MINUTE_MS;
  const first = ceilToSlot(new Date(Math.max(openAt.getTime(), input.now.getTime())));
  const slots: Interval[] = [];
  for (let at = first.getTime(); at + total <= closeAt.getTime(); at += SLOT_MS) {
    const plan = place(input.day, resolved, new Date(at), input.busy);
    if (plan) slots.push({ startAt: plan.startAt, endAt: plan.endAt });
  }
  return slots;
}

/** BR13: đổi lịch không thêm/bớt dịch vụ (so sánh tập dịch vụ, cho phép đổi thứ tự). */
export function assertSameServices(
  bookedServiceIds: readonly string[],
  requested: readonly VisitItemRequest[],
): void {
  validateVisitItems(requested);
  const booked = new Set(bookedServiceIds);
  if (booked.size !== requested.length || requested.some((item) => !booked.has(item.serviceId)))
    invalid('items', 'Đổi lịch không được thêm hoặc bớt dịch vụ');
}

/**
 * BR13: giữ unitPrice/serviceCommissionRate đã đặt; staffCommissionRate lấy theo snapshot
 * ngày mới của KTV mới (đã có sẵn trong phương án mới).
 */
export function keepBookedPrices(
  plan: VisitPlan,
  booked: readonly Pick<PlannedItem, 'serviceId' | 'unitPrice' | 'serviceCommissionRate'>[],
): VisitPlan {
  return {
    ...plan,
    items: plan.items.map((item) => {
      const original =
        booked.find((candidate) => candidate.serviceId === item.serviceId) ??
        invalid('items', 'Đổi lịch không được thêm hoặc bớt dịch vụ');
      return {
        ...item,
        unitPrice: original.unitPrice,
        serviceCommissionRate: original.serviceCommissionRate,
      };
    }),
  };
}
