// Dữ liệu mẫu cho test UI booking, theo ví dụ contract và ID fixture tại docs/04 mục 2.
import type { Appointment, AppointmentItem, Customer } from './api';

export const TENANT = '10000000-0000-4000-8000-000000000001';
export const BRANCH = '20000000-0000-4000-8000-000000000001';
export const MASSAGE = '40000000-0000-4000-8000-000000000001';
export const SKIN = '40000000-0000-4000-8000-000000000002';
export const STAFF_LAN = '50000000-0000-4000-8000-000000000001';
export const STAFF_DISPATCH = '50000000-0000-4000-8000-000000000002';
export const APPOINTMENT = '70000000-0000-4000-8000-000000000001';

export const customerAn: Customer = {
  id: '30000000-0000-4000-8000-000000000001',
  fullName: 'Nguyễn An',
  phone: '0901234567',
  email: null,
};
export const walkIn: Customer = {
  id: '30000000-0000-4000-8000-000000000002',
  fullName: 'Khách vãng lai',
  phone: '0901234567',
  email: null,
};

export function item(overrides: Partial<AppointmentItem> = {}): AppointmentItem {
  return {
    id: '70000000-0000-4000-8000-000000000002',
    serviceId: MASSAGE,
    serviceName: 'Massage thư giãn',
    staffId: STAFF_LAN,
    staffName: 'KTV Lan',
    resourceIds: ['60000000-0000-4000-8000-000000000001'],
    unitPrice: 500000,
    startAt: '2026-11-23T02:00:00Z',
    endAt: '2026-11-23T03:00:00Z',
    status: 'PENDING',
    ...overrides,
  };
}

export function appointment(overrides: Partial<Appointment> = {}): Appointment {
  const items = overrides.items ?? [item()];
  return {
    id: APPOINTMENT,
    code: 'APT-20261123-0001',
    tenantId: TENANT,
    branchId: BRANCH,
    customerId: customerAn.id,
    customerName: 'Nguyễn An',
    customerEmail: null,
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
