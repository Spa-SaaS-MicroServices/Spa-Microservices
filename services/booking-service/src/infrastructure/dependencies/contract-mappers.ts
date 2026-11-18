import type { components as CatalogComponents } from '@spa/contracts/catalog';
import type { components as IdentityComponents } from '@spa/contracts/identity';
import type { components as WorkforceComponents } from '@spa/contracts/workforce';
import type {
  AccessContext,
  ActorUser,
  CustomerSnapshot,
  TenantInfo,
} from '../../application/ports';
import { fail } from '../../domain/errors';
import type { CatalogPlanningSnapshot, StaffPlanningSnapshot } from '../../domain/planning';
import { isLocalDate, toIsoUtc } from '../../domain/time';

/**
 * Map transport DTO của catalog/workforce/identity (generated từ OpenAPI 1.0.1) sang kiểu
 * domain booking. Adapter HTTP thật và fake in-memory dùng chung các hàm này, nên mock đi qua
 * đúng đường chuyển đổi của runtime. Dữ liệu sai định dạng từ phụ thuộc → 503, không đoán.
 */
export type CatalogPlanningDto = CatalogComponents['schemas']['CatalogPlanning'];
export type StaffPlanningDto = WorkforceComponents['schemas']['StaffPlanning'];
export type TenantDto = IdentityComponents['schemas']['Tenant'];
/**
 * identity OpenAPI khai `tenant: { $ref: Tenant, nullable: true }`; theo OAS 3.0 thuộc tính cạnh
 * `$ref` bị bỏ qua nên type sinh ra thiếu `null`, trong khi identity trả null cho CUSTOMER /
 * SUPER_ADMIN. Booking đọc đúng hành vi runtime + mô tả contract (ghi trong README booking).
 */
export type AccessContextDto = Omit<IdentityComponents['schemas']['AccessContext'], 'tenant'> & {
  tenant: TenantDto | null;
};
export type CustomerDto = IdentityComponents['schemas']['Customer'];
export type UserDto = IdentityComponents['schemas']['User'];

function malformed(): never {
  return fail(503, 'DEPENDENCY_UNAVAILABLE', 'Dữ liệu từ dịch vụ phụ thuộc không đúng hợp đồng');
}

function instant(value: string): Date {
  const date = new Date(value);
  if (typeof value !== 'string' || !/Z$/.test(value) || Number.isNaN(date.getTime())) malformed();
  return date;
}

function localDate(value: string): string {
  if (!isLocalDate(value)) malformed();
  return value;
}

export function catalogPlanningFromContract(dto: CatalogPlanningDto): CatalogPlanningSnapshot {
  return {
    tenantId: dto.tenantId,
    branchId: dto.branchId,
    date: localDate(dto.date),
    revision: dto.revision,
    openAt: dto.openAt === null ? null : instant(dto.openAt),
    closeAt: dto.closeAt === null ? null : instant(dto.closeAt),
    services: dto.services.map((service) => ({
      id: service.id,
      name: service.name,
      durationMinutes: service.durationMinutes,
      unitPrice: service.unitPrice,
      commissionRate: service.commissionRate ?? null,
      requirements: service.requirements.map(({ resourceTypeId, quantity }) => ({
        resourceTypeId,
        quantity,
      })),
    })),
    resources: dto.resources.map((resource) => ({
      id: resource.id,
      tenantId: resource.tenantId,
      branchId: resource.branchId,
      typeId: resource.typeId,
      name: resource.name,
      status: resource.status,
      isActive: resource.isActive,
    })),
  };
}

export function staffPlanningFromContract(dto: StaffPlanningDto): StaffPlanningSnapshot {
  return {
    tenantId: dto.tenantId,
    branchId: dto.branchId,
    date: localDate(dto.date),
    revision: dto.revision,
    staff: dto.staff.map((staff) => ({
      id: staff.id,
      userId: staff.userId,
      fullName: staff.fullName,
      serviceIds: [...staff.serviceIds],
      commissionRate: staff.commissionRate ?? null,
      shifts: staff.shifts.map((shift) => ({
        startAt: instant(shift.startAt),
        endAt: instant(shift.endAt),
      })),
    })),
  };
}

export function tenantFromContract(dto: TenantDto): TenantInfo {
  return {
    id: dto.id,
    name: dto.name,
    subdomain: dto.subdomain,
    status: dto.status,
    taxRate: dto.taxRate,
    cancelWindowHours: dto.cancelWindowHours,
  };
}

export function userFromContract(dto: UserDto): ActorUser {
  return {
    id: dto.id,
    email: dto.email,
    role: dto.role,
    tenantId: dto.tenantId ?? null,
    branchId: dto.branchId ?? null,
    customerId: dto.customerId ?? null,
    tokenVersion: dto.tokenVersion,
  };
}

export function accessContextFromContract(dto: AccessContextDto): AccessContext {
  return {
    user: userFromContract(dto.user),
    tenant: dto.tenant ? tenantFromContract(dto.tenant) : null,
    isActive: dto.isActive,
  };
}

export function customerFromContract(dto: CustomerDto): CustomerSnapshot {
  return { id: dto.id, fullName: dto.fullName, phone: dto.phone, email: dto.email ?? null };
}

/**
 * Chiều ngược lại để lưu `planning_snapshot` đúng shape contract đã nhận (chỉ dữ liệu bất biến
 * từ publish API, architecture §3); CHECK của bảng đối chiếu tenant/branch/date/revision.
 */
export function catalogPlanningToContract(snapshot: CatalogPlanningSnapshot): CatalogPlanningDto {
  return {
    tenantId: snapshot.tenantId,
    branchId: snapshot.branchId,
    date: snapshot.date,
    revision: snapshot.revision,
    openAt: snapshot.openAt ? toIsoUtc(snapshot.openAt) : null,
    closeAt: snapshot.closeAt ? toIsoUtc(snapshot.closeAt) : null,
    services: snapshot.services.map((service) => ({
      id: service.id,
      name: service.name,
      durationMinutes: service.durationMinutes,
      unitPrice: service.unitPrice,
      commissionRate: service.commissionRate,
      requirements: service.requirements.map(({ resourceTypeId, quantity }) => ({
        resourceTypeId,
        quantity,
      })),
    })),
    resources: snapshot.resources.map((resource) => ({
      id: resource.id,
      tenantId: resource.tenantId,
      branchId: resource.branchId,
      typeId: resource.typeId,
      name: resource.name,
      status: resource.status,
      isActive: resource.isActive,
    })),
  };
}

export function staffPlanningToContract(snapshot: StaffPlanningSnapshot): StaffPlanningDto {
  return {
    tenantId: snapshot.tenantId,
    branchId: snapshot.branchId,
    date: snapshot.date,
    revision: snapshot.revision,
    staff: snapshot.staff.map((staff) => ({
      id: staff.id,
      userId: staff.userId,
      fullName: staff.fullName,
      serviceIds: [...staff.serviceIds],
      commissionRate: staff.commissionRate,
      shifts: staff.shifts.map((shift) => ({
        startAt: toIsoUtc(shift.startAt),
        endAt: toIsoUtc(shift.endAt),
      })),
    })),
  };
}
