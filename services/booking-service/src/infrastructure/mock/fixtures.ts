import {
  addDays,
  addMinutes,
  toIsoUtc,
  vnDateOf,
  vnDayRange,
  type LocalDate,
} from '../../domain/time';
import type {
  CatalogPlanningDto,
  CustomerDto,
  StaffPlanningDto,
  TenantDto,
  UserDto,
} from '../dependencies/contract-mappers';

/**
 * Dữ liệu mock cho catalog/workforce/identity, viết đúng shape OpenAPI 1.0.1 của từng service
 * (kiểm bằng test contract). ID theo docs/04 "Fixture đích bắt buộc" và seed catalog/identity
 * để tích hợp ngày 6 không lệch: tenant A/B/C, branch A1/A2/B1, dịch vụ 40…01 60' 500.000đ /
 * 40…02 45' 300.000đ, phòng 60…01 dùng chung cho cả hai dịch vụ (test tranh chấp tài nguyên).
 * Đây là fixture test/dev, không phải route mock trong runtime nghiệp vụ.
 */
export const fixtureId = (prefix: string, n: number) =>
  `${prefix}000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const MOCK = {
  tenants: { a: fixtureId('10', 1), b: fixtureId('10', 2), suspended: fixtureId('10', 3) },
  branches: { a1: fixtureId('20', 1), a2: fixtureId('20', 2), b1: fixtureId('20', 3) },
  customers: { registered: fixtureId('30', 1), walkIn: fixtureId('30', 2) },
  services: {
    massage: fixtureId('40', 1),
    skinCare: fixtureId('40', 2),
    hotStone: fixtureId('40', 3),
  },
  staff: { lan: fixtureId('50', 1), dispatch: fixtureId('50', 2) },
  resources: {
    roomA1: fixtureId('60', 1),
    deviceA1: fixtureId('60', 2),
    roomA2: fixtureId('60', 3),
    roomB1: fixtureId('60', 4),
  },
  resourceTypes: {
    room: fixtureId('61', 1),
    device: fixtureId('61', 2),
    roomB: fixtureId('61', 3),
  },
  users: {
    superAdmin: fixtureId('90', 1),
    ownerA: fixtureId('90', 2),
    managerA1: fixtureId('90', 3),
    receptionistA1: fixtureId('90', 4),
    staffLan: fixtureId('90', 5),
    customer: fixtureId('90', 6),
    ownerB: fixtureId('90', 7),
    staffDispatch: fixtureId('90', 8),
  },
} as const;

/** Ngày tương đối như seed (docs/04): D=hôm nay(VN)+1, D+1 mở 09:00–18:00, D+2 nghỉ, D+3 chưa publish. */
export interface MockCalendar {
  readonly today: LocalDate;
  readonly d: LocalDate;
  readonly d1: LocalDate;
  readonly holiday: LocalDate;
  readonly unpublished: LocalDate;
}

export function mockCalendar(now: Date): MockCalendar {
  const today = vnDateOf(now);
  const d = addDays(today, 1);
  return { today, d, d1: addDays(d, 1), holiday: addDays(d, 2), unpublished: addDays(d, 3) };
}

/** Giờ địa phương VN "HH:MM" của một ngày → ISO UTC. */
export function vnTime(date: LocalDate, time: string): string {
  const [hours, minutes] = time.split(':').map(Number);
  return toIsoUtc(addMinutes(vnDayRange(date).startAt, hours * 60 + minutes));
}

const { tenants, branches, services, staff, resources, resourceTypes, users } = MOCK;

const servicesA: CatalogPlanningDto['services'] = [
  {
    id: services.massage,
    name: 'Massage thư giãn 60 phút',
    durationMinutes: 60,
    unitPrice: 500000,
    commissionRate: 0.05,
    requirements: [{ resourceTypeId: resourceTypes.room, quantity: 1 }],
  },
  {
    id: services.skinCare,
    name: 'Chăm sóc da cơ bản',
    durationMinutes: 45,
    unitPrice: 300000,
    commissionRate: null,
    requirements: [
      { resourceTypeId: resourceTypes.room, quantity: 1 },
      { resourceTypeId: resourceTypes.device, quantity: 1 },
    ],
  },
];
const servicesB: CatalogPlanningDto['services'] = [
  {
    id: services.hotStone,
    name: 'Massage đá nóng',
    durationMinutes: 60,
    unitPrice: 450000,
    commissionRate: 0.05,
    requirements: [{ resourceTypeId: resourceTypes.roomB, quantity: 1 }],
  },
];

const resource = (
  id: string,
  tenantId: string,
  branchId: string,
  typeId: string,
  name: string,
): CatalogPlanningDto['resources'][number] => ({
  id,
  tenantId,
  branchId,
  typeId,
  name,
  status: 'AVAILABLE',
  isActive: true,
});

const branchCatalog = [
  {
    tenantId: tenants.a,
    branchId: branches.a1,
    services: servicesA,
    resources: [
      resource(resources.roomA1, tenants.a, branches.a1, resourceTypes.room, 'Phòng 101'),
      resource(
        resources.deviceA1,
        tenants.a,
        branches.a1,
        resourceTypes.device,
        'Máy chăm sóc da 1',
      ),
    ],
  },
  {
    tenantId: tenants.a,
    branchId: branches.a2,
    services: servicesA,
    resources: [
      resource(resources.roomA2, tenants.a, branches.a2, resourceTypes.room, 'Phòng 201'),
    ],
  },
  {
    tenantId: tenants.b,
    branchId: branches.b1,
    services: servicesB,
    resources: [
      resource(resources.roomB1, tenants.b, branches.b1, resourceTypes.roomB, 'Phòng Sen'),
    ],
  },
];

/** Branch → tenant sở hữu (để fake trả 404 khi branch không thuộc tenant). */
export const MOCK_BRANCH_TENANT: ReadonlyMap<string, string> = new Map(
  branchCatalog.map((branch) => [branch.branchId, branch.tenantId]),
);

export function mockCatalogDays(calendar: MockCalendar): CatalogPlanningDto[] {
  return branchCatalog.flatMap((branch) =>
    [calendar.d, calendar.d1, calendar.holiday].map((date) => {
      const closed = date === calendar.holiday;
      return {
        tenantId: branch.tenantId,
        branchId: branch.branchId,
        date,
        revision: 1,
        openAt: closed ? null : vnTime(date, '09:00'),
        closeAt: closed ? null : vnTime(date, '18:00'),
        services: branch.services,
        resources: branch.resources,
      };
    }),
  );
}

type StaffDto = StaffPlanningDto['staff'][number];
const lan = (date: LocalDate): StaffDto => ({
  id: staff.lan,
  userId: users.staffLan,
  fullName: 'KTV Lan',
  serviceIds: [services.massage, services.skinCare],
  commissionRate: 0.1,
  shifts: [{ startAt: vnTime(date, '09:00'), endAt: vnTime(date, '18:00') }],
});
/** KTV điều động: chi nhánh gốc A1, ca A1 buổi sáng và ca A2 buổi chiều không chồng nhau (F5). */
const dispatch = (date: LocalDate, start: string, end: string): StaffDto => ({
  id: staff.dispatch,
  userId: users.staffDispatch,
  fullName: 'KTV điều động',
  serviceIds: [services.massage, services.skinCare],
  commissionRate: null,
  shifts: [{ startAt: vnTime(date, start), endAt: vnTime(date, end) }],
});

export function mockStaffDays(calendar: MockCalendar): StaffPlanningDto[] {
  const day = (tenantId: string, branchId: string, date: LocalDate, list: StaffDto[]) => ({
    tenantId,
    branchId,
    date,
    revision: 1,
    staff: list,
  });
  return [calendar.d, calendar.d1]
    .flatMap((date) => [
      day(tenants.a, branches.a1, date, [lan(date), dispatch(date, '09:00', '13:00')]),
      day(tenants.a, branches.a2, date, [dispatch(date, '13:30', '18:00')]),
      day(tenants.b, branches.b1, date, []),
    ])
    .concat(
      [branches.a1, branches.a2, branches.b1].map((branchId) =>
        day(MOCK_BRANCH_TENANT.get(branchId)!, branchId, calendar.holiday, []),
      ),
    );
}

export const MOCK_TENANTS: readonly TenantDto[] = [
  {
    id: tenants.a,
    name: 'An Nhiên',
    subdomain: 'an-nhien',
    status: 'ACTIVE',
    taxRate: 0.08,
    cancelWindowHours: 2,
  },
  {
    id: tenants.b,
    name: 'Lotus',
    subdomain: 'lotus',
    status: 'ACTIVE',
    taxRate: 0.08,
    cancelWindowHours: 2,
  },
  {
    id: tenants.suspended,
    name: 'Spa tạm đình chỉ',
    subdomain: 'suspended',
    status: 'SUSPENDED',
    taxRate: 0.08,
    cancelWindowHours: 2,
  },
];

const user = (
  id: string,
  email: string,
  role: UserDto['role'],
  tenantId: string | null,
  branchId: string | null,
  customerId: string | null = null,
): UserDto => ({ id, email, role, tenantId, branchId, customerId, tokenVersion: 1 });

export const MOCK_USERS: readonly UserDto[] = [
  user(users.superAdmin, 'superadmin@spasaas.vn', 'SUPER_ADMIN', null, null),
  user(users.ownerA, 'owner@annhien.vn', 'TENANT_OWNER', tenants.a, null),
  user(users.managerA1, 'manager.q1@annhien.vn', 'BRANCH_MANAGER', tenants.a, branches.a1),
  user(users.receptionistA1, 'letan.q1@annhien.vn', 'RECEPTIONIST', tenants.a, branches.a1),
  user(users.staffLan, 'ktv.lan@annhien.vn', 'STAFF', tenants.a, branches.a1),
  user(users.customer, 'khach@example.com', 'CUSTOMER', null, null, MOCK.customers.registered),
  user(users.ownerB, 'owner@lotus.vn', 'TENANT_OWNER', tenants.b, null),
  user(users.staffDispatch, 'ktv.dispatch@annhien.vn', 'STAFF', tenants.a, branches.a1),
];

/** Hai hồ sơ cùng SĐT (đăng ký + vãng lai): ADR14 không tự chọn/gộp. */
export const MOCK_CUSTOMERS: readonly CustomerDto[] = [
  {
    id: MOCK.customers.registered,
    fullName: 'Nguyễn An',
    phone: '0901234567',
    email: 'khach@example.com',
  },
  { id: MOCK.customers.walkIn, fullName: 'Khách vãng lai', phone: '0901234567', email: null },
];
