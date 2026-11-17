import type { components, operations } from '@spa/contracts/booking';
import { http } from '../../lib/http';

// Typed booking adapter cho web khách (CUSTOMER; guest chỉ tìm slot). Path tương đối gateway /api.
// Server là authority về slot/giữ chỗ/giá/cửa sổ 2 giờ; adapter không tự tính lại quy tắc.
type Schemas = components['schemas'];
type Json<R> = R extends { content: { 'application/json': infer T } } ? T : never;
type Success<Op extends keyof operations> = operations[Op]['responses'] extends infer R
  ? R extends { 200: infer S }
    ? Json<S>
    : R extends { 201: infer S }
      ? Json<S>
      : never
  : never;

export type VisitItemInput = Schemas['VisitItemInput'];
export type Slot = Schemas['Slot'];
export type HoldInput = Schemas['HoldInput'];
export type Hold = Schemas['Hold'];
export type Appointment = Schemas['Appointment'];
export type AppointmentItem = Schemas['AppointmentItem'];
export type Reschedule = Schemas['Reschedule'];
export type CancellationPreview = Schemas['CancellationPreview'];
export type SlotList = Success<'availableSlots'>;
export type AppointmentPage = Success<'myAppointments'>;

export function withQuery(path: string, query: object = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query))
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}
const id = (value: string) => encodeURIComponent(value);
/** Mutation gửi JSON + Idempotency-Key của caller; retry cùng nội dung phải dùng lại đúng key. */
const json = (method: 'POST' | 'PUT' | 'PATCH', body: unknown, key?: string) => ({
  method,
  headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
  body: JSON.stringify(body),
});
const mine = (appointmentId: string) => `/booking/me/appointments/${id(appointmentId)}`;

export const bookingApi = {
  /** POST chỉ đọc (không tạo hold, không Idempotency-Key): slot theo ngày đã publish. */
  availableSlots: (tenantId: string, branchId: string, date: string, items: VisitItemInput[]) =>
    http<SlotList>(
      withQuery(
        `/booking/public/tenants/${id(tenantId)}/branches/${id(branchId)}/available-slots`,
        { date },
      ),
      json('POST', { items }),
    ),
  /** Giữ KTV + tài nguyên 10 phút; đếm ngược theo `expiresAt` của server. */
  createHold: (input: HoldInput, key: string) =>
    http<Hold>('/booking/me/slot-holds', json('POST', input, key)),
  /** Quay lại bước trước thì nhả hold; đóng tab không đảm bảo nhả, TTL server xử lý. */
  releaseHold: (holdId: string, key: string) =>
    http<void>(`/booking/me/slot-holds/${id(holdId)}`, {
      method: 'DELETE',
      headers: { 'Idempotency-Key': key },
    }),
  bookHold: (input: { holdId: string; note?: string }, key: string) =>
    http<Appointment>(
      '/booking/me/appointments',
      json(
        'POST',
        input.note ? { holdId: input.holdId, note: input.note } : { holdId: input.holdId },
        key,
      ),
    ),
  myAppointments: (query: { page?: number; pageSize?: number } = {}) =>
    http<AppointmentPage>(withQuery('/booking/me/appointments', query)),
  myAppointment: (appointmentId: string) => http<Appointment>(mine(appointmentId)),
  /** <2 giờ: canSelfCancel=false → hướng dẫn liên hệ spa; P0 phí/hoàn đều 0. */
  cancellationPreview: (appointmentId: string) =>
    http<CancellationPreview>(`${mine(appointmentId)}/cancellation-preview`),
  rescheduleSlots: (appointmentId: string, date: string) =>
    http<SlotList>(withQuery(`${mine(appointmentId)}/available-slots`, { date })),
  /** Giữ nguyên danh sách dịch vụ và giá đã đặt (BR13); 409 thì lịch cũ còn nguyên. */
  reschedule: (appointmentId: string, input: Reschedule, key: string) =>
    http<Appointment>(mine(appointmentId), json('PUT', input, key)),
  cancel: (appointmentId: string, reason: string, key: string) =>
    http<Appointment>(`${mine(appointmentId)}/cancel`, json('POST', { reason }, key)),
};
