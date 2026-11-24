// Dữ liệu mẫu cho test UI booking web khách, theo ví dụ contract và ID fixture docs/04 mục 2.
import type {
  Appointment,
  AppointmentItem,
  Hold,
  PublicBranch,
  PublicService,
  PublicTenant,
} from './api';

export const TENANT = '10000000-0000-4000-8000-000000000001';
export const BRANCH = '20000000-0000-4000-8000-000000000001';
export const BRANCH_2 = '20000000-0000-4000-8000-000000000002';
export const MASSAGE = '40000000-0000-4000-8000-000000000001';
export const SKIN = '40000000-0000-4000-8000-000000000002';
export const APPOINTMENT = '70000000-0000-4000-8000-000000000001';
export const HOLD = '70000000-0000-4000-8000-000000000003';

export const tenant: PublicTenant = {
  id: TENANT,
  name: 'An Nhiên Spa',
  subdomain: 'annhien',
  status: 'ACTIVE',
  taxRate: 0.08,
  cancelWindowHours: 2,
};

export const branch = (overrides: Partial<PublicBranch> = {}): PublicBranch => ({
  id: BRANCH,
  tenantId: TENANT,
  name: 'Chi nhánh Quận 1',
  address: '12 Lê Lợi, Quận 1',
  lat: null,
  lng: null,
  openingHours: [],
  holidays: [],
  isActive: true,
  ...overrides,
});

export const service = (overrides: Partial<PublicService> = {}): PublicService => ({
  id: MASSAGE,
  tenantId: TENANT,
  categoryId: null,
  name: 'Massage thư giãn',
  description: null,
  durationMinutes: 60,
  basePrice: 500000,
  imageUrl: null,
  isActive: true,
  ...overrides,
});

export function item(overrides: Partial<AppointmentItem> = {}): AppointmentItem {
  return {
    id: '70000000-0000-4000-8000-000000000002',
    serviceId: MASSAGE,
    serviceName: 'Massage thư giãn',
    staffId: '50000000-0000-4000-8000-000000000001',
    staffName: 'KTV Lan',
    resourceIds: ['60000000-0000-4000-8000-000000000001'],
    unitPrice: 500000,
    startAt: '2026-11-23T02:00:00Z',
    endAt: '2026-11-23T03:00:00Z',
    status: 'PENDING',
    ...overrides,
  };
}

export function hold(overrides: Partial<Hold> = {}): Hold {
  const items = overrides.items ?? [item()];
  return {
    id: HOLD,
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    startAt: items[0].startAt,
    endAt: items[items.length - 1].endAt,
    ...overrides,
    items,
  };
}

export function appointment(overrides: Partial<Appointment> = {}): Appointment {
  const items = overrides.items ?? [item()];
  return {
    id: APPOINTMENT,
    code: 'APT-20261123-0001',
    tenantId: TENANT,
    branchId: BRANCH,
    customerId: '30000000-0000-4000-8000-000000000001',
    customerName: 'Nguyễn An',
    customerEmail: 'khach@example.com',
    startAt: items[0].startAt,
    endAt: items[items.length - 1].endAt,
    status: 'CONFIRMED',
    depositMode: 'NONE',
    depositAmount: 0,
    taxRate: 0.08,
    note: null,
    version: 1,
    ...overrides,
    items,
  };
}

export const page = <T>(items: T[], total = items.length, pageNumber = 1, pageSize = 20) => ({
  items,
  page: pageNumber,
  pageSize,
  total,
});
