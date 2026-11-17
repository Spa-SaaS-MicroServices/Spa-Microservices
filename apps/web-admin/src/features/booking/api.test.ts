import { afterEach, describe, expect, it, vi } from 'vitest';

const http = vi.fn();
vi.mock('../../lib/http', () => ({ http: (...args: unknown[]) => http(...args) }));
const { bookingAdminApi, normalizePhone, withQuery } = await import('./api');
type CustomerPage = Awaited<ReturnType<typeof bookingAdminApi.searchCustomers>>;
type CheckoutResult = Awaited<ReturnType<typeof bookingAdminApi.checkOut>>;
type AssignedItemPage = Awaited<ReturnType<typeof bookingAdminApi.myItems>>;

const tenantId = '10000000-0000-4000-8000-000000000001';
const branchId = '20000000-0000-4000-8000-000000000001';
const appointmentId = '70000000-0000-4000-8000-000000000001';
const itemId = '70000000-0000-4000-8000-000000000002';
const serviceId = '40000000-0000-4000-8000-000000000001';
const base = `/booking/branches/${branchId}/appointments/${appointmentId}`;
// Ví dụ contract; compile-time đảm bảo kiểu trả về không phải `never`.
const customers: CustomerPage = {
  items: [
    {
      id: '30000000-0000-4000-8000-000000000001',
      fullName: 'Nguyễn An',
      phone: '0901234567',
      email: null,
    },
    {
      id: '30000000-0000-4000-8000-000000000002',
      fullName: 'Khách vãng lai',
      phone: '0901234567',
      email: null,
    },
  ],
  page: 1,
  pageSize: 20,
  total: 2,
};
const item = {
  id: itemId,
  serviceId,
  serviceName: 'Massage thư giãn',
  staffId: '50000000-0000-4000-8000-000000000001',
  staffName: 'KTV Lan',
  resourceIds: ['60000000-0000-4000-8000-000000000001'],
  unitPrice: 500000,
  startAt: '2026-11-16T02:00:00Z',
  endAt: '2026-11-16T03:00:00Z',
  status: 'DONE' as const,
};
const appointment = {
  id: appointmentId,
  code: 'APT-20261116-0001',
  tenantId,
  branchId,
  customerId: customers.items[0].id,
  customerName: 'Nguyễn An',
  customerEmail: null,
  startAt: item.startAt,
  endAt: item.endAt,
  status: 'COMPLETED' as const,
  items: [item],
  depositMode: 'NONE' as const,
  depositAmount: 0 as const,
  taxRate: 0.08,
  note: null,
  version: 4,
};
const checkout: CheckoutResult = {
  appointment,
  invoiceStatus: 'PROCESSING',
  pollUrl: `/api/payment/branches/${branchId}/invoices?appointmentId=${appointmentId}`,
};
const assigned: AssignedItemPage = {
  items: [
    {
      ...item,
      appointmentId,
      appointmentCode: appointment.code,
      branchId,
      customerName: 'Nguyễn An',
      appointmentStatus: 'IN_PROGRESS',
    },
  ],
  page: 1,
  pageSize: 20,
  total: 1,
};

afterEach(() => http.mockReset());

describe('booking admin adapter', () => {
  it('normalizes counter phone input before lookup (baseline mục 9)', () => {
    expect(normalizePhone(' 090 123.45-67 ')).toBe('0901234567');
    expect(normalizePhone('09012345678')).toBe('09012345678');
    for (const bad of ['+84901234567', '090123456', '1901234567', 'Nguyễn An'])
      expect(normalizePhone(bad)).toBeNull();
  });

  it('looks up customers and creates walk-ins within the branch scope', async () => {
    http.mockResolvedValueOnce(customers).mockResolvedValueOnce(customers.items[1]);
    await expect(
      bookingAdminApi.searchCustomers(branchId, { q: '0901234567', page: 1 }),
    ).resolves.toBe(customers);
    expect(http).toHaveBeenNthCalledWith(
      1,
      `/booking/branches/${branchId}/customers?q=0901234567&page=1`,
    );
    await bookingAdminApi.createWalkIn(
      branchId,
      { fullName: 'Khách vãng lai', phone: '0901234567' },
      'walkin-key-1',
    );
    expect(http).toHaveBeenNthCalledWith(2, `/booking/branches/${branchId}/walk-in-customers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'walkin-key-1' },
      body: JSON.stringify({ fullName: 'Khách vãng lai', phone: '0901234567' }),
    });
  });

  it('reads the calendar, slots and books on behalf of a customer', async () => {
    http.mockResolvedValue({ items: [], page: 1, pageSize: 20, total: 0 });
    await bookingAdminApi.calendar(branchId, { from: '2026-11-16', to: '2026-11-22' });
    expect(http).toHaveBeenLastCalledWith(
      `/booking/branches/${branchId}/appointments?from=2026-11-16&to=2026-11-22`,
    );
    await bookingAdminApi.availableSlots(tenantId, branchId, '2026-11-16', [
      { serviceId, staffId: item.staffId },
    ]);
    expect(http).toHaveBeenLastCalledWith(
      `/booking/public/tenants/${tenantId}/branches/${branchId}/available-slots?date=2026-11-16`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ items: [{ serviceId, staffId: item.staffId }] }),
      }),
    );
    const reservation = {
      customerId: customers.items[1].id,
      date: '2026-11-16',
      startAt: item.startAt,
      items: [{ serviceId }],
    };
    await bookingAdminApi.book(branchId, reservation, 'book-key-001');
    expect(http).toHaveBeenLastCalledWith(`/booking/branches/${branchId}/appointments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'book-key-001' },
      body: JSON.stringify(reservation),
    });
  });

  it('sends lifecycle commands without a body and keeps the Idempotency-Key', async () => {
    http.mockResolvedValue(appointment);
    for (const [call, path] of [
      [() => bookingAdminApi.checkIn(branchId, appointmentId, 'life-key-01'), `${base}/check-in`],
      [() => bookingAdminApi.noShow(branchId, appointmentId, 'life-key-01'), `${base}/no-show`],
      [() => bookingAdminApi.checkOut(branchId, appointmentId, 'life-key-01'), `${base}/check-out`],
    ] as const) {
      await call();
      expect(http).toHaveBeenLastCalledWith(path, {
        method: 'POST',
        headers: { 'Idempotency-Key': 'life-key-01' },
      });
    }
    http.mockResolvedValueOnce(checkout);
    await expect(bookingAdminApi.checkOut(branchId, appointmentId, 'life-key-02')).resolves.toBe(
      checkout,
    );
  });

  it('cancels with cause, reschedules, changes item status and reads history', async () => {
    http.mockResolvedValue(appointment);
    await bookingAdminApi.cancel(
      branchId,
      appointmentId,
      { cause: 'BRANCH', reason: 'KTV nghỉ đột xuất' },
      'cancel-key-1',
    );
    expect(http).toHaveBeenLastCalledWith(`${base}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'cancel-key-1' },
      body: JSON.stringify({ cause: 'BRANCH', reason: 'KTV nghỉ đột xuất' }),
    });
    await bookingAdminApi.rescheduleSlots(branchId, appointmentId, '2026-11-17');
    expect(http).toHaveBeenLastCalledWith(`${base}/available-slots?date=2026-11-17`);
    const reschedule = {
      date: '2026-11-17',
      startAt: '2026-11-17T03:00:00Z',
      items: [{ serviceId }],
      reason: 'Khách đổi giờ',
    };
    await bookingAdminApi.reschedule(branchId, appointmentId, reschedule, 'resched-key1');
    expect(http).toHaveBeenLastCalledWith(
      base,
      expect.objectContaining({ method: 'PUT', body: JSON.stringify(reschedule) }),
    );
    await bookingAdminApi.setItemStatus(
      branchId,
      appointmentId,
      itemId,
      'IN_PROGRESS',
      'item-key-001',
    );
    expect(http).toHaveBeenLastCalledWith(`${base}/items/${itemId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'item-key-001' },
      body: JSON.stringify({ status: 'IN_PROGRESS' }),
    });
    await bookingAdminApi.history(branchId, appointmentId, { pageSize: 50 });
    expect(http).toHaveBeenLastCalledWith(`${base}/history?pageSize=50`);
  });

  it('lets staff list and update only their assigned items through the booking contract', async () => {
    http.mockResolvedValueOnce(assigned).mockResolvedValueOnce(appointment);
    await expect(bookingAdminApi.myItems({ from: '2026-11-16', to: '2026-11-16' })).resolves.toBe(
      assigned,
    );
    expect(http).toHaveBeenNthCalledWith(
      1,
      '/booking/me/appointment-items?from=2026-11-16&to=2026-11-16',
    );
    await bookingAdminApi.setMyItemStatus(itemId, 'DONE', 'my-item-key1');
    expect(http).toHaveBeenNthCalledWith(2, `/booking/me/appointment-items/${itemId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'my-item-key1' },
      body: JSON.stringify({ status: 'DONE' }),
    });
    expect(withQuery('/x', { q: 'Nguyễn An' })).toBe('/x?q=Nguy%E1%BB%85n+An');
  });

  it('propagates 409 ITEMS_NOT_DONE / APPOINTMENT_INVALID_TRANSITION unchanged', async () => {
    const error = Object.assign(new Error('Còn dịch vụ chưa hoàn tất'), {
      status: 409,
      code: 'ITEMS_NOT_DONE',
    });
    http.mockRejectedValue(error);
    await expect(bookingAdminApi.checkOut(branchId, appointmentId, 'life-key-03')).rejects.toBe(
      error,
    );
  });
});
