import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as auth from '../../lib/auth';
import { ApiError } from '../../lib/session';
import { bookingApi, bookingCatalogApi } from './api';
import { MyAppointmentDetail } from './my-appointment-detail';
import { MyAppointments } from './my-appointments';
import { routes } from './routes';
import { APPOINTMENT, appointment, branch, item, MASSAGE, page, SKIN } from './test-fixtures';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  history.replaceState(null, '', '/');
});

const preview = (canSelfCancel: boolean, hoursUntilStart = 26.5) => ({
  canSelfCancel,
  feeAmount: 0,
  refundAmount: 0,
  hoursUntilStart,
});

describe('my appointments (FR-BOOK-04)', () => {
  it('discards appointments from the previous customer when the session changes on the same route', async () => {
    const account = {
      id: '90000000-0000-4000-8000-000000000001',
      email: 'a@example.com',
      role: 'CUSTOMER' as const,
      tenantId: null,
      branchId: null,
      customerId: appointment().customerId,
      tokenVersion: 1,
    };
    const session = vi
      .spyOn(auth, 'useAuth')
      .mockReturnValue({ user: account, loading: false, error: '' });
    vi.spyOn(bookingApi, 'myAppointments')
      .mockResolvedValueOnce(page([appointment()]))
      .mockResolvedValueOnce(page([]));
    const route = routes.find(({ path }) => path === '/booking/appointments')!;
    const view = render(route.render({}));
    expect(await screen.findByText('Mã lịch APT-20261123-0001')).toBeTruthy();
    session.mockReturnValue({
      user: { ...account, id: '90000000-0000-4000-8000-000000000002' },
      loading: false,
      error: '',
    });
    view.rerender(route.render({}));
    expect(screen.queryByText('Mã lịch APT-20261123-0001')).toBeNull();
    expect(await screen.findByText('Bạn chưa có lịch hẹn nào.')).toBeTruthy();
  });
  it('lists own appointments with pagination and links to details', async () => {
    const list = vi
      .spyOn(bookingApi, 'myAppointments')
      .mockResolvedValueOnce(page([appointment()], 11, 1, 10))
      .mockResolvedValueOnce(page([appointment({ code: 'APT-20261124-0003' })], 11, 2, 10));
    render(<MyAppointments />);
    const link = await screen.findByRole('link', { name: /Thứ Hai, 23\/11\/2026/ });
    expect(link.getAttribute('href')).toBe(`/booking/appointments/${APPOINTMENT}`);
    expect(screen.getByText('Mã lịch APT-20261123-0001')).toBeTruthy();
    expect(list).toHaveBeenCalledWith({ page: 1, pageSize: 10 });
    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    expect(await screen.findByText('Mã lịch APT-20261124-0003')).toBeTruthy();
    expect(list).toHaveBeenLastCalledWith({ page: 2, pageSize: 10 });
  });

  it('shows an empty state with a booking shortcut', async () => {
    vi.spyOn(bookingApi, 'myAppointments').mockResolvedValue(page([]));
    render(<MyAppointments />);
    expect(await screen.findByText('Bạn chưa có lịch hẹn nào.')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /Đặt lịch mới/ })[0].getAttribute('href')).toBe(
      '/booking/new',
    );
  });
});

describe('my appointment detail', () => {
  function mockDetail(canSelfCancel: boolean, hours?: number) {
    vi.spyOn(bookingApi, 'myAppointment').mockResolvedValue(appointment());
    vi.spyOn(bookingCatalogApi, 'branches').mockResolvedValue(page([branch()]));
    return vi
      .spyOn(bookingApi, 'cancellationPreview')
      .mockResolvedValue(preview(canSelfCancel, hours));
  }

  it('links completed appointments to the customer’s own invoices', async () => {
    vi.spyOn(bookingApi, 'myAppointment').mockResolvedValue(appointment({ status: 'COMPLETED' }));
    vi.spyOn(bookingCatalogApi, 'branches').mockResolvedValue(page([branch()]));
    render(<MyAppointmentDetail appointmentId={APPOINTMENT} />);
    const invoice = await screen.findByRole('link', { name: 'Xem hóa đơn của tôi' });
    expect(invoice.getAttribute('href')).toBe(`/checkout/invoices?appointmentId=${APPOINTMENT}`);
  });

  it('lets the customer retry a cancellation in progress with the same reason and key', async () => {
    mockDetail(true);
    const cancel = vi
      .spyOn(bookingApi, 'cancel')
      .mockRejectedValueOnce(new ApiError(409, 'REQUEST_IN_PROGRESS', ''))
      .mockResolvedValue(appointment({ status: 'CANCELLED', version: 2 }));
    render(<MyAppointmentDetail appointmentId={APPOINTMENT} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Hủy lịch' }));
    fireEvent.change(screen.getByLabelText('Lý do hủy'), { target: { value: 'Có việc bận' } });
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận hủy lịch' }));
    expect(await screen.findByText(/Yêu cầu trước đó đang được xử lý/)).toBeTruthy();
    expect(screen.getByDisplayValue('Có việc bận')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận hủy lịch' }));
    expect(await screen.findByText('Đã hủy lịch hẹn.')).toBeTruthy();
    expect(cancel.mock.calls[1]).toEqual(cancel.mock.calls[0]);
  });

  it('blocks self-service under the cancellation window and points to the branch', async () => {
    mockDetail(false, 1.98);
    render(<MyAppointmentDetail appointmentId={APPOINTMENT} />);
    expect(await screen.findByText(/đã quá thời hạn tự đổi hoặc hủy trực tuyến/)).toBeTruthy();
    expect(await screen.findByText(/Chi nhánh Quận 1 \(12 Lê Lợi, Quận 1\)/)).toBeTruthy();
    expect(screen.getByText(/còn khoảng 1,98 giờ/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Hủy lịch/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Đổi giờ/ })).toBeNull();
  });

  it('cancels with a required reason (cause fixed by server) and shows zero fee/refund', async () => {
    mockDetail(true);
    const cancel = vi
      .spyOn(bookingApi, 'cancel')
      .mockResolvedValue(
        appointment({ status: 'CANCELLED', version: 2, items: [item({ status: 'CANCELLED' })] }),
      );
    render(<MyAppointmentDetail appointmentId={APPOINTMENT} />);
    expect(await screen.findByText(/Phí hủy 0 đ · Hoàn 0 đ/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Hủy lịch/ }));
    const form = within(screen.getByRole('form', { name: 'Hủy lịch hẹn' }));
    fireEvent.click(form.getByRole('button', { name: 'Xác nhận hủy lịch' }));
    expect(form.getByText('Nhập lý do hủy (1–500 ký tự).')).toBeTruthy();
    fireEvent.change(form.getByLabelText('Lý do hủy'), { target: { value: 'Bận việc đột xuất' } });
    fireEvent.click(form.getByRole('button', { name: 'Xác nhận hủy lịch' }));
    expect(await screen.findByText('Đã hủy lịch hẹn.')).toBeTruthy();
    expect(cancel).toHaveBeenCalledWith(APPOINTMENT, 'Bận việc đột xuất', expect.any(String));
    expect(screen.getAllByText('Đã hủy').length).toBeGreaterThan(0);
    expect(screen.getByText('Lịch hẹn đã kết thúc, không còn thao tác.')).toBeTruthy();
  });

  it('reloads the window check when the server answers 403 CANCELLATION_WINDOW_CLOSED', async () => {
    const check = mockDetail(true);
    check.mockResolvedValueOnce(preview(true)).mockResolvedValueOnce(preview(false, 1.5));
    vi.spyOn(bookingApi, 'cancel').mockRejectedValue(
      new ApiError(403, 'CANCELLATION_WINDOW_CLOSED', 'Yêu cầu không thể thực hiện'),
    );
    render(<MyAppointmentDetail appointmentId={APPOINTMENT} />);
    fireEvent.click(await screen.findByRole('button', { name: /Hủy lịch/ }));
    fireEvent.change(screen.getByLabelText('Lý do hủy'), { target: { value: 'Bận' } });
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận hủy lịch' }));
    expect(await screen.findByText(/Đã quá thời hạn tự đổi hoặc hủy lịch trực tuyến/)).toBeTruthy();
    await waitFor(() => expect(check).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/còn khoảng 1,5 giờ/)).toBeTruthy();
  });

  it('reschedules keeping the booked services, without choosing staff', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-21T03:00:00Z'));
    const two = [
      item(),
      item({
        id: '70000000-0000-4000-8000-000000000004',
        serviceId: SKIN,
        serviceName: 'Chăm sóc da',
        startAt: '2026-11-23T03:00:00Z',
        endAt: '2026-11-23T03:45:00Z',
      }),
    ];
    vi.spyOn(bookingApi, 'myAppointment').mockResolvedValue(appointment({ items: two }));
    vi.spyOn(bookingCatalogApi, 'branches').mockResolvedValue(page([branch()]));
    vi.spyOn(bookingApi, 'cancellationPreview').mockResolvedValue(preview(true));
    const slots = vi.spyOn(bookingApi, 'rescheduleSlots').mockResolvedValue({
      items: [{ startAt: '2026-11-24T08:00:00Z', endAt: '2026-11-24T09:45:00Z' }],
    });
    const reschedule = vi
      .spyOn(bookingApi, 'reschedule')
      .mockResolvedValue(appointment({ version: 2, items: two }));
    render(<MyAppointmentDetail appointmentId={APPOINTMENT} />);
    fireEvent.click(await screen.findByRole('button', { name: /Đổi giờ/ }));
    const form = within(screen.getByRole('form', { name: 'Đổi lịch hẹn' }));
    fireEvent.click(form.getByRole('button', { name: /T3\s*24\/11/ }));
    await waitFor(() => expect(slots).toHaveBeenLastCalledWith(APPOINTMENT, '2026-11-24'));
    fireEvent.click(await form.findByRole('button', { name: '15:00' }));
    fireEvent.change(form.getByLabelText('Lý do đổi lịch'), { target: { value: 'Bận buổi sáng' } });
    fireEvent.click(form.getByRole('button', { name: 'Đổi sang 15:00' }));
    expect(await screen.findByText('Đã đổi giờ hẹn.')).toBeTruthy();
    expect(reschedule).toHaveBeenCalledWith(
      APPOINTMENT,
      {
        date: '2026-11-24',
        startAt: '2026-11-24T08:00:00Z',
        items: [{ serviceId: MASSAGE }, { serviceId: SKIN }],
        reason: 'Bận buổi sáng',
      },
      expect.any(String),
    );
  });

  it('hides another customer’s appointment behind the server 404', async () => {
    vi.spyOn(bookingApi, 'myAppointment').mockRejectedValue(
      new ApiError(404, 'NOT_FOUND', 'Yêu cầu không thể thực hiện'),
    );
    render(<MyAppointmentDetail appointmentId={APPOINTMENT} />);
    expect(await screen.findByText('Không tìm thấy dữ liệu trong phạm vi của bạn.')).toBeTruthy();
  });
});
