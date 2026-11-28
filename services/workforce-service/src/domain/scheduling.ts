export const roles = [
  'SUPER_ADMIN',
  'TENANT_OWNER',
  'BRANCH_MANAGER',
  'RECEPTIONIST',
  'STAFF',
  'CUSTOMER',
] as const;

export type Role = (typeof roles)[number];
export const managers = ['TENANT_OWNER', 'BRANCH_MANAGER'] as const;
export const staffAccountRoles: readonly Role[] = ['BRANCH_MANAGER', 'RECEPTIONIST', 'STAFF'];
export const tenantStatuses = [
  'PENDING',
  'REJECTED',
  'TRIAL',
  'ACTIVE',
  'PAST_DUE',
  'SUSPENDED',
] as const;
export type TenantStatus = (typeof tenantStatuses)[number];

export class WorkforceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function fail(status: number, code: string, message: string): never {
  throw new WorkforceError(status, code, message);
}

export function validation(message: string): never {
  return fail(400, 'VALIDATION_ERROR', message);
}

export function notFound(): never {
  return fail(404, 'NOT_FOUND', 'Không tìm thấy dữ liệu trong phạm vi được phép');
}

export function dayPublished(): never {
  return fail(
    409,
    'PLANNING_DAY_PUBLISHED',
    'Ngày làm việc đã công bố, không thể sửa ca hoặc công bố lại',
  );
}

export const uuidPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
export const uuidV4Pattern = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

export function isLocalDate(value: string): boolean {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const vietnamDay = new Intl.DateTimeFormat('en', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function isOnDay(instant: Date, date: string) {
  const [year, month, day] = date.split('-');
  const expected: Record<string, string> = { year, month, day };
  return vietnamDay
    .formatToParts(instant)
    .every(
      ({ type, value }) =>
        type === 'literal' || expected[type] === value.padStart(type === 'year' ? 4 : 2, '0'),
    );
}

export interface ShiftInput {
  staffId: string;
  branchId: string;
  date: string;
  startAt: string;
  endAt: string;
}

export function validateShift(input: ShiftInput): void {
  const start = new Date(input.startAt);
  const end = new Date(input.endAt);
  if (
    !Number.isFinite(start.getTime()) ||
    !Number.isFinite(end.getTime()) ||
    start >= end ||
    !isOnDay(start, input.date) ||
    !isOnDay(end, input.date)
  ) {
    validation('Giờ bắt đầu phải trước giờ kết thúc và cùng ngày làm việc tại Việt Nam');
  }
}

export interface StaffInput {
  userId: string;
  branchId: string;
  fullName: string;
  phone: string;
  serviceIds: string[];
  commissionRate: number | null;
}

export interface Staff extends StaffInput {
  id: string;
  tenantId: string;
  isActive: boolean;
}

export interface Shift extends ShiftInput {
  id: string;
}

export interface PlanningKey {
  tenantId: string;
  branchId: string;
  date: string;
}

export interface PublishedDay {
  branchId: string;
  date: string;
  revision: number;
  publishedAt: string;
}

export interface Planning extends PlanningKey {
  revision: number;
  staff: PlanningStaff[];
}

export interface PlanningStaff {
  id: string;
  userId: string;
  fullName: string;
  serviceIds: string[];
  commissionRate: number | null;
  shifts: Pick<Shift, 'startAt' | 'endAt'>[];
}
