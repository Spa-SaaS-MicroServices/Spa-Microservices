import type { components, operations } from '@spa/contracts/booking';
import type { operations as CatalogOperations } from '@spa/contracts/catalog';
import type { operations as WorkforceOperations } from '@spa/contracts/workforce';
import { http } from '../../lib/http';

// Typed booking adapter cho web admin: BM/RC vận hành quầy theo branch trong JWT, KTV cập nhật
// item được gán. Path tương đối gateway /api; service vẫn tự kiểm quyền, UI chỉ ẩn/hiện.
type Schemas = components['schemas'];
type Json<R> = R extends { content: { 'application/json': infer T } } ? T : never;
type Success<Op extends keyof operations> = operations[Op]['responses'] extends infer R
  ? R extends { 200: infer S }
    ? Json<S>
    : R extends { 201: infer S }
      ? Json<S>
      : R extends { 202: infer S }
        ? Json<S>
        : never
  : never;

export type VisitItemInput = Schemas['VisitItemInput'];
export type Slot = Schemas['Slot'];
export type Appointment = Schemas['Appointment'];
export type AppointmentItem = Schemas['AppointmentItem'];
export type AssignedAppointmentItem = Schemas['AssignedAppointmentItem'];
export type Customer = Schemas['Customer'];
export type WalkIn = Schemas['WalkIn'];
export type ReservationInput = Schemas['ReservationInput'];
export type Reschedule = Schemas['Reschedule'];
export type Cancellation = Schemas['Cancellation'];
export type ItemStatus = Schemas['ItemStatusInput']['status'];
export type History = Schemas['History'];
export type CheckoutResult = Success<'checkout'>;
export type SlotList = Success<'availableSlots'>;
export type CustomerPage = Success<'branchCustomers'>;
export type AppointmentPage = Success<'branchAppointments'>;
export type HistoryPage = Success<'appointmentHistory'>;
export type AssignedItemPage = Success<'myAppointmentItems'>;
type Ok<Op> = Op extends { responses: { 200: infer S } } ? Json<S> : never;
/** catalog GET /services (TO/BM/RC): RC đọc dịch vụ để đặt hộ. */
export type ServicePage = Ok<CatalogOperations['listServices']>;
export type CatalogService = ServicePage['items'][number];
/** workforce GET /staff: RC nhận staff tối thiểu phục vụ đặt hộ (commissionRate=null). */
export type StaffPage = Ok<WorkforceOperations['listStaff']>;
export type Staff = StaffPage['items'][number];
interface PageQuery {
  page?: number;
  pageSize?: number;
}

export function withQuery(path: string, query: object = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query))
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}
const id = (value: string) => encodeURIComponent(value);
/** Mutation gửi JSON + Idempotency-Key của caller; bấm lặp/retry cùng nội dung dùng lại key. */
const json = (method: 'POST' | 'PUT' | 'PATCH', body: unknown, key?: string) => ({
  method,
  headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
  body: JSON.stringify(body),
});
/** Lệnh lifecycle không có body theo contract (check-in/no-show/check-out). */
const command = (key: string) => ({ method: 'POST', headers: { 'Idempotency-Key': key } });
const branch = (branchId: string) => `/booking/branches/${id(branchId)}`;
const appointment = (branchId: string, appointmentId: string) =>
  `${branch(branchId)}/appointments/${id(appointmentId)}`;

/**
 * Chuẩn hóa SĐT trước khi gửi (baseline mục 9): bỏ khoảng trắng/dấu chấm/gạch ngang, phải
 * khớp ^0\d{9,10}$. Trả null để form báo lỗi tại chỗ; không đổi +84, không cắt bớt chữ số.
 */
export function normalizePhone(raw: string): string | null {
  const value = raw.replace(/[\s.-]/g, '');
  return /^0\d{9,10}$/.test(value) ? value : null;
}

export const bookingAdminApi = {
  /** ADR14: tên chỉ tìm trong lịch của branch; SĐT chính xác mới tra identity; email luôn null. */
  searchCustomers: (branchId: string, query: { q: string } & PageQuery) =>
    http<CustomerPage>(withQuery(`${branch(branchId)}/customers`, query)),
  /** Luôn tạo hồ sơ vãng lai mới, không gộp theo SĐT. */
  createWalkIn: (branchId: string, input: WalkIn, key: string) =>
    http<Customer>(`${branch(branchId)}/walk-in-customers`, json('POST', input, key)),
  /** Quầy dùng chung endpoint slot công khai với tenant/branch của phiên. */
  availableSlots: (tenantId: string, branchId: string, date: string, items: VisitItemInput[]) =>
    http<SlotList>(
      withQuery(
        `/booking/public/tenants/${id(tenantId)}/branches/${id(branchId)}/available-slots`,
        { date },
      ),
      json('POST', { items }),
    ),
  /** Calendar ngày/tuần: from/to là ngày VN YYYY-MM-DD. */
  calendar: (branchId: string, query: { from: string; to: string } & PageQuery) =>
    http<AppointmentPage>(withQuery(`${branch(branchId)}/appointments`, query)),
  /** Lễ tân đặt hộ: CONFIRMED ngay (BR10). */
  book: (branchId: string, input: ReservationInput, key: string) =>
    http<Appointment>(`${branch(branchId)}/appointments`, json('POST', input, key)),
  appointment: (branchId: string, appointmentId: string) =>
    http<Appointment>(appointment(branchId, appointmentId)),
  rescheduleSlots: (branchId: string, appointmentId: string, date: string) =>
    http<SlotList>(withQuery(`${appointment(branchId, appointmentId)}/available-slots`, { date })),
  reschedule: (branchId: string, appointmentId: string, input: Reschedule, key: string) =>
    http<Appointment>(appointment(branchId, appointmentId), json('PUT', input, key)),
  /** Hủy tại quầy ghi nguyên nhân CUSTOMER/BRANCH + lý do (FR-BOOK-12). */
  cancel: (branchId: string, appointmentId: string, input: Cancellation, key: string) =>
    http<Appointment>(`${appointment(branchId, appointmentId)}/cancel`, json('POST', input, key)),
  checkIn: (branchId: string, appointmentId: string, key: string) =>
    http<Appointment>(`${appointment(branchId, appointmentId)}/check-in`, command(key)),
  noShow: (branchId: string, appointmentId: string, key: string) =>
    http<Appointment>(`${appointment(branchId, appointmentId)}/no-show`, command(key)),
  /** 202: hóa đơn tạo eventual; màn checkout poll theo pollUrl, không tự tạo hóa đơn. */
  checkOut: (branchId: string, appointmentId: string, key: string) =>
    http<CheckoutResult>(`${appointment(branchId, appointmentId)}/check-out`, command(key)),
  setItemStatus: (
    branchId: string,
    appointmentId: string,
    itemId: string,
    status: ItemStatus,
    key: string,
  ) =>
    http<Appointment>(
      `${appointment(branchId, appointmentId)}/items/${id(itemId)}/status`,
      json('PATCH', { status }, key),
    ),
  history: (branchId: string, appointmentId: string, query: PageQuery = {}) =>
    http<HistoryPage>(withQuery(`${appointment(branchId, appointmentId)}/history`, query)),
  /** KTV: item được gán (màn my-schedule của feature workforce dùng chung transport này). */
  myItems: (query: { from: string; to: string } & PageQuery) =>
    http<AssignedItemPage>(withQuery('/booking/me/appointment-items', query)),
  setMyItemStatus: (itemId: string, status: ItemStatus, key: string) =>
    http<Appointment>(
      `/booking/me/appointment-items/${id(itemId)}/status`,
      json('PATCH', { status }, key),
    ),
};

/**
 * Dữ liệu tham chiếu cho form đặt hộ, đọc qua contract của service sở hữu (catalog/workforce)
 * bằng phiên BM/RC; chỉ đọc, không suy diễn quy tắc slot ở client.
 */
export const counterReferenceApi = {
  services: (branchId: string, page = 1) =>
    http<ServicePage>(withQuery('/catalog/services', { branchId, page, pageSize: 100 })),
  staff: (branchId: string, page = 1) =>
    http<StaffPage>(withQuery('/workforce/staff', { branchId, page, pageSize: 100 })),
};
