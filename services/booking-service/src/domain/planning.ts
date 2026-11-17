import { fail } from './errors';
import { covers, isLocalDate, vnDayRange, type Interval, type LocalDate } from './time';

/**
 * Snapshot planning ngày đã publish (BR06/ADR04). Booking chỉ nhận dữ liệu bất biến từ
 * catalog `CatalogPlanning` và workforce `StaffPlanning`; không đọc master đang thay đổi.
 * Kiểu domain độc lập với transport: adapter infrastructure map JSON contract sang đây.
 */
export interface PlanningScope {
  readonly tenantId: string;
  readonly branchId: string;
  readonly date: LocalDate;
}

export interface ResourceRequirement {
  readonly resourceTypeId: string;
  readonly quantity: number;
}

export interface PlanningService {
  readonly id: string;
  readonly name: string;
  readonly durationMinutes: number;
  /** Số nguyên VNĐ, snapshot giá tại ngày publish (BR05). */
  readonly unitPrice: number;
  readonly commissionRate: number | null;
  readonly requirements: readonly ResourceRequirement[];
}

export interface PlanningResource {
  readonly id: string;
  readonly tenantId: string;
  readonly branchId: string;
  readonly typeId: string;
  readonly name: string;
  readonly status: 'AVAILABLE' | 'MAINTENANCE';
  readonly isActive: boolean;
}

export interface CatalogPlanningSnapshot extends PlanningScope {
  readonly revision: number;
  /** null/null = ngày nghỉ vẫn được publish, không có slot. */
  readonly openAt: Date | null;
  readonly closeAt: Date | null;
  readonly services: readonly PlanningService[];
  readonly resources: readonly PlanningResource[];
}

export interface PlanningStaff {
  /** Staff profile ID (khác user ID tài khoản). */
  readonly id: string;
  readonly userId: string;
  readonly fullName: string;
  readonly serviceIds: readonly string[];
  readonly commissionRate: number | null;
  /** Ca tại branch của snapshot. Chiếm dụng KTV vẫn kiểm toàn tenant qua occupancy. */
  readonly shifts: readonly Interval[];
}

export interface StaffPlanningSnapshot extends PlanningScope {
  readonly revision: number;
  readonly staff: readonly PlanningStaff[];
}

export interface PlanningDay extends PlanningScope {
  readonly catalog: CatalogPlanningSnapshot;
  readonly workforce: StaffPlanningSnapshot;
}

export interface PlanningRevisions {
  readonly catalogRevision: number;
  readonly workforceRevision: number;
}

function invalidSnapshot(): never {
  return fail(503, 'DEPENDENCY_UNAVAILABLE', 'Dữ liệu lập lịch từ dịch vụ phụ thuộc không hợp lệ');
}

const isRevision = (value: number) => Number.isInteger(value) && value >= 1;
const isRate = (value: number | null) =>
  value === null || (Number.isFinite(value) && value >= 0 && value <= 1);

/**
 * Ghép hai snapshot của cùng tenant/branch/ngày và kiểm tính toàn vẹn trước khi lập lịch.
 * Snapshot sai scope hoặc sai cấu trúc là lỗi phụ thuộc (503), không tự sửa/đoán dữ liệu.
 */
export function planningDay(
  scope: PlanningScope,
  catalog: CatalogPlanningSnapshot,
  workforce: StaffPlanningSnapshot,
): PlanningDay {
  if (!isLocalDate(scope.date)) invalidSnapshot();
  const day = vnDayRange(scope.date);
  for (const snapshot of [catalog, workforce]) {
    if (
      snapshot.tenantId !== scope.tenantId ||
      snapshot.branchId !== scope.branchId ||
      snapshot.date !== scope.date ||
      !isRevision(snapshot.revision)
    )
      invalidSnapshot();
  }
  if ((catalog.openAt === null) !== (catalog.closeAt === null)) invalidSnapshot();
  if (catalog.openAt && catalog.closeAt) {
    const hours = { startAt: catalog.openAt, endAt: catalog.closeAt };
    if (catalog.openAt >= catalog.closeAt || !covers(day, hours)) invalidSnapshot();
  }
  const serviceIds = new Set<string>();
  for (const service of catalog.services) {
    if (
      serviceIds.has(service.id) ||
      !Number.isInteger(service.durationMinutes) ||
      service.durationMinutes < 1 ||
      service.durationMinutes > 600 ||
      !Number.isInteger(service.unitPrice) ||
      service.unitPrice < 0 ||
      service.unitPrice > 999_999_999 ||
      !isRate(service.commissionRate) ||
      service.requirements.some((r) => !Number.isInteger(r.quantity) || r.quantity < 1)
    )
      invalidSnapshot();
    serviceIds.add(service.id);
  }
  for (const resource of catalog.resources)
    if (resource.tenantId !== scope.tenantId || resource.branchId !== scope.branchId)
      invalidSnapshot();
  for (const staff of workforce.staff) {
    if (!isRate(staff.commissionRate)) invalidSnapshot();
    for (const shift of staff.shifts)
      if (shift.startAt >= shift.endAt || !covers(day, shift)) invalidSnapshot();
  }
  return { ...scope, catalog, workforce };
}

export function revisionsOf(day: PlanningDay): PlanningRevisions {
  return { catalogRevision: day.catalog.revision, workforceRevision: day.workforce.revision };
}

/** Snapshot đã publish là bất biến: revision dùng khi giữ chỗ phải khớp khi xác nhận. */
export function sameRevisions(a: PlanningRevisions, b: PlanningRevisions): boolean {
  return a.catalogRevision === b.catalogRevision && a.workforceRevision === b.workforceRevision;
}
