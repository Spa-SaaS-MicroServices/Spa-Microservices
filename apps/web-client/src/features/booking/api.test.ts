import { afterEach, describe, expect, it, vi } from 'vitest';

const http = vi.fn();
vi.mock('../../lib/http', () => ({ http: (...args: unknown[]) => http(...args) }));
const { bookingApi, withQuery } = await import('./api');
type Hold = Awaited<ReturnType<typeof bookingApi.createHold>>;
type AppointmentPage = Awaited<ReturnType<typeof bookingApi.myAppointments>>;
type SlotList = Awaited<ReturnType<typeof bookingApi.availableSlots>>;

const tenantId = '10000000-0000-4000-8000-000000000001';
const branchId = '20000000-0000-4000-8000-000000000001';
const serviceId = '40000000-0000-4000-8000-000000000001';
const appointmentId = '70000000-0000-4000-8000-000000000001';
const item = {
  id: '70000000-0000-4000-8000-000000000002',
  serviceId,
  serviceName: 'Massage thư giãn',
  staffId: '50000000-0000-4000-8000-000000000001',
  staffName: 'KTV Lan',
  resourceIds: ['60000000-0000-4000-8000-000000000001'],
  unitPrice: 500000,
  startAt: '2026-11-16T02:00:00Z',
  endAt: '2026-11-16T03:00:00Z',
  status: 'PENDING' as const,
};
// Ví dụ contract; compile-time đảm bảo kiểu trả về không phải `never`.
const hold: Hold = {
  id: '70000000-0000-4000-8000-000000000003',
  expiresAt: '2026-11-15T03:10:00Z',
  startAt: item.startAt,
  endAt: item.endAt,
  items: [item],
};
const slots: SlotList = { items: [{ startAt: item.startAt, endAt: item.endAt }] };
const page: AppointmentPage = {
  items: [
    {
      id: appointmentId,
      code: 'APT-20261116-0001',
      tenantId,
      branchId,
      customerId: '30000000-0000-4000-8000-000000000001',
      customerName: 'Nguyễn An',
      customerEmail: 'khach@example.com',
      startAt: item.startAt,
      endAt: item.endAt,
      status: 'CONFIRMED',
      items: [item],
      depositMode: 'NONE',
      depositAmount: 0,
      taxRate: 0.08,
      note: null,
      version: 1,
    },
  ],
  page: 1,
  pageSize: 20,
  total: 1,
};

afterEach(() => http.mockReset());

describe('booking client adapter', () => {
  it('searches slots with a read-only POST: no Idempotency-Key, date in query', async () => {
    http.mockResolvedValue(slots);
    await expect(
      bookingApi.availableSlots(tenantId, branchId, '2026-11-16', [{ serviceId }]),
    ).resolves.toBe(slots);
    expect(http).toHaveBeenCalledWith(
      `/booking/public/tenants/${tenantId}/branches/${branchId}/available-slots?date=2026-11-16`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: [{ serviceId }] }),
      },
    );
  });

  it('holds, releases and confirms with the caller Idempotency-Key', async () => {
    http
      .mockResolvedValueOnce(hold)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(page.items[0]);
    const input = {
      tenantId,
      branchId,
      date: '2026-11-16',
      startAt: item.startAt,
      items: [{ serviceId }],
    };
    await expect(bookingApi.createHold(input, 'hold-key-0001')).resolves.toBe(hold);
    expect(http).toHaveBeenNthCalledWith(1, '/booking/me/slot-holds', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'hold-key-0001' },
      body: JSON.stringify(input),
    });
    await bookingApi.releaseHold(hold.id, 'release-key-01');
    expect(http).toHaveBeenNthCalledWith(2, `/booking/me/slot-holds/${hold.id}`, {
      method: 'DELETE',
      headers: { 'Idempotency-Key': 'release-key-01' },
    });
    await bookingApi.bookHold({ holdId: hold.id }, 'confirm-key-1');
    expect(http).toHaveBeenNthCalledWith(3, '/booking/me/appointments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'confirm-key-1' },
      body: JSON.stringify({ holdId: hold.id }),
    });
  });

  it('reads own appointments and the cancellation preview, reschedules and cancels', async () => {
    http.mockResolvedValue(page);
    await expect(bookingApi.myAppointments({ page: 2 })).resolves.toBe(page);
    expect(http).toHaveBeenLastCalledWith('/booking/me/appointments?page=2');
    await bookingApi.cancellationPreview(appointmentId);
    expect(http).toHaveBeenLastCalledWith(
      `/booking/me/appointments/${appointmentId}/cancellation-preview`,
    );
    await bookingApi.rescheduleSlots(appointmentId, '2026-11-17');
    expect(http).toHaveBeenLastCalledWith(
      `/booking/me/appointments/${appointmentId}/available-slots?date=2026-11-17`,
    );
    const reschedule = {
      date: '2026-11-17',
      startAt: '2026-11-17T03:00:00Z',
      items: [{ serviceId }],
      reason: 'Bận việc',
    };
    await bookingApi.reschedule(appointmentId, reschedule, 'resched-key-1');
    expect(http).toHaveBeenLastCalledWith(`/booking/me/appointments/${appointmentId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'resched-key-1' },
      body: JSON.stringify(reschedule),
    });
    await bookingApi.cancel(appointmentId, 'Đổi kế hoạch', 'cancel-key-01');
    expect(http).toHaveBeenLastCalledWith(`/booking/me/appointments/${appointmentId}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'cancel-key-01' },
      body: JSON.stringify({ reason: 'Đổi kế hoạch' }),
    });
    expect(withQuery('/x', { page: undefined, date: '' })).toBe('/x');
  });

  it('propagates contract errors (409 SLOT_TAKEN, 403 CANCELLATION_WINDOW_CLOSED) unchanged', async () => {
    const taken = Object.assign(new Error('Khung giờ không còn trống'), {
      status: 409,
      code: 'SLOT_TAKEN',
    });
    http.mockRejectedValueOnce(taken);
    await expect(bookingApi.bookHold({ holdId: hold.id }, 'confirm-key-2')).rejects.toBe(taken);
    const closed = Object.assign(new Error('Còn dưới 2 giờ trước giờ hẹn'), {
      status: 403,
      code: 'CANCELLATION_WINDOW_CLOSED',
    });
    http.mockRejectedValueOnce(closed);
    await expect(bookingApi.cancel(appointmentId, 'Bận', 'cancel-key-02')).rejects.toBe(closed);
  });
});
