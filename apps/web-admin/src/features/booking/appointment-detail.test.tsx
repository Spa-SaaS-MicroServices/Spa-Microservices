import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/session';
import { bookingAdminApi } from './api';
import { AppointmentDetail, canCheckOut } from './appointment-detail';
import { APPOINTMENT, appointment, BRANCH, item, MASSAGE, page, SKIN } from './test-fixtures';

const historyPage = (count = 1) =>
  page(
    Array.from({ length: count }, (_, n) => ({
      id: `80000000-0000-4000-8000-00000000000${n}`,
      fromStatus: n === 0 ? null : 'CONFIRMED',
      toStatus: n === 0 ? 'CONFIRMED' : 'IN_PROGRESS',
      changedBy: '90000000-0000-4000-8000-000000000004',
      changedAt: '2026-11-20T03:00:00Z',
      reason: null,
    })),
  );

beforeEach(() => window.history.replaceState(null, '', `/booking/appointments/${APPOINTMENT}`));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

describe('front-desk appointment detail', () => {
  it('rejects a malformed id without calling the API', () => {
    const load = vi.spyOn(bookingAdminApi, 'appointment');
    render(<AppointmentDetail branchId={BRANCH} appointmentId="APT-1" />);
    expect(screen.getByText(/Mã lịch hẹn không hợp lệ/)).toBeTruthy();
    expect(load).not.toHaveBeenCalled();
  });

  it('checks in a confirmed appointment once and refreshes history', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-22T01:00:00Z'));
    vi.spyOn(bookingAdminApi, 'appointment').mockResolvedValue(appointment());
    const loadHistory = vi.spyOn(bookingAdminApi, 'history').mockResolvedValue(historyPage());
    const checkIn = vi
      .spyOn(bookingAdminApi, 'checkIn')
      .mockResolvedValue(appointment({ status: 'IN_PROGRESS', version: 2 }));
    render(<AppointmentDetail branchId={BRANCH} appointmentId={APPOINTMENT} />);

    expect(await screen.findByRole('heading', { name: 'Nguyễn An' })).toBeTruthy();
    expect(screen.getByText('Đã xác nhận')).toBeTruthy();
    expect(screen.getByText('500.000 đ')).toBeTruthy();
    expect(await screen.findByText('Tạo mới → Đã xác nhận')).toBeTruthy();
    expect(loadHistory).toHaveBeenCalledWith(BRANCH, APPOINTMENT, { page: 1, pageSize: 50 });
    // Chưa tới giờ hẹn: không cho đánh dấu no-show.
    expect(screen.getByRole('button', { name: /Khách không đến/ }).hasAttribute('disabled')).toBe(
      true,
    );

    const button = screen.getByRole('button', { name: /Check-in/ });
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(checkIn).toHaveBeenCalledTimes(1);
    expect(checkIn).toHaveBeenCalledWith(BRANCH, APPOINTMENT, expect.any(String));
    expect(await screen.findByText(/Đã check-in/)).toBeTruthy();
    expect(screen.getByText('Đang phục vụ')).toBeTruthy();
    await waitFor(() => expect(loadHistory).toHaveBeenCalledTimes(2));
  });

  it('reloads the appointment after a 409 transition conflict', async () => {
    const load = vi
      .spyOn(bookingAdminApi, 'appointment')
      .mockResolvedValueOnce(appointment())
      .mockResolvedValueOnce(appointment({ status: 'CANCELLED', version: 2 }));
    vi.spyOn(bookingAdminApi, 'history').mockResolvedValue(historyPage());
    vi.spyOn(bookingAdminApi, 'checkIn').mockRejectedValue(
      new ApiError(409, 'APPOINTMENT_INVALID_TRANSITION', 'Yêu cầu không thể thực hiện'),
    );
    render(<AppointmentDetail branchId={BRANCH} appointmentId={APPOINTMENT} />);
    fireEvent.click(await screen.findByRole('button', { name: /Check-in/ }));
    expect(await screen.findByText(/Trạng thái lịch hẹn vừa thay đổi/)).toBeTruthy();
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/không còn\s+thao tác/)).toBeTruthy();
  });

  it('requires a cause and a reason to cancel at the counter (FR-BOOK-12)', async () => {
    vi.spyOn(bookingAdminApi, 'appointment').mockResolvedValue(appointment());
    vi.spyOn(bookingAdminApi, 'history').mockResolvedValue(historyPage());
    const cancel = vi
      .spyOn(bookingAdminApi, 'cancel')
      .mockResolvedValue(appointment({ status: 'CANCELLED', version: 2 }));
    render(<AppointmentDetail branchId={BRANCH} appointmentId={APPOINTMENT} />);
    fireEvent.click(await screen.findByRole('button', { name: /Hủy lịch/ }));
    const form = within(screen.getByRole('form', { name: 'Hủy lịch hẹn' }));
    fireEvent.click(form.getByRole('button', { name: 'Xác nhận hủy lịch' }));
    expect(form.getByText('Chọn nguyên nhân hủy.')).toBeTruthy();
    expect(form.getByText('Nhập lý do hủy (1–500 ký tự).')).toBeTruthy();
    expect(cancel).not.toHaveBeenCalled();

    fireEvent.click(form.getByLabelText('Do chi nhánh'));
    expect(form.getByText(/không tính phí cho khách/)).toBeTruthy();
    fireEvent.change(form.getByLabelText('Lý do'), { target: { value: ' KTV nghỉ đột xuất ' } });
    fireEvent.click(form.getByRole('button', { name: 'Xác nhận hủy lịch' }));
    await waitFor(() =>
      expect(cancel).toHaveBeenCalledWith(
        BRANCH,
        APPOINTMENT,
        { cause: 'BRANCH', reason: 'KTV nghỉ đột xuất' },
        expect.any(String),
      ),
    );
    expect(await screen.findByText('Đã hủy lịch hẹn và nhả chỗ.')).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Hủy lịch hẹn' })).toBeNull();
  });

  it('marks no-show only after the start time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-23T02:30:00Z'));
    vi.spyOn(bookingAdminApi, 'appointment').mockResolvedValue(appointment());
    vi.spyOn(bookingAdminApi, 'history').mockResolvedValue(historyPage());
    const noShow = vi
      .spyOn(bookingAdminApi, 'noShow')
      .mockResolvedValue(appointment({ status: 'NO_SHOW', version: 2 }));
    render(<AppointmentDetail branchId={BRANCH} appointmentId={APPOINTMENT} />);
    fireEvent.click(await screen.findByRole('button', { name: /Khách không đến/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận khách không đến' }));
    await waitFor(() =>
      expect(noShow).toHaveBeenCalledWith(BRANCH, APPOINTMENT, expect.any(String)),
    );
    expect(await screen.findByText('Đã ghi nhận khách không đến.')).toBeTruthy();
  });

  it('enables no-show when the open detail reaches the appointment start', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2026-11-23T01:59:59Z'));
    vi.spyOn(bookingAdminApi, 'appointment').mockResolvedValue(appointment());
    vi.spyOn(bookingAdminApi, 'history').mockResolvedValue(historyPage());
    await act(async () => {
      render(<AppointmentDetail branchId={BRANCH} appointmentId={APPOINTMENT} />);
    });
    const button = screen.getByRole('button', { name: 'Khách không đến' });
    expect(button.hasAttribute('disabled')).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(button.hasAttribute('disabled')).toBe(false);
  });

  it('preserves the cancellation draft when a 409 reloads a newer confirmed appointment', async () => {
    vi.spyOn(bookingAdminApi, 'appointment')
      .mockResolvedValueOnce(appointment())
      .mockResolvedValue(appointment({ version: 2 }));
    vi.spyOn(bookingAdminApi, 'history').mockResolvedValue(historyPage());
    vi.spyOn(bookingAdminApi, 'cancel').mockRejectedValue(
      new ApiError(409, 'CONFLICT', 'Lịch vừa được đổi giờ.'),
    );
    render(<AppointmentDetail branchId={BRANCH} appointmentId={APPOINTMENT} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Hủy lịch' }));
    fireEvent.click(screen.getByLabelText('Do chi nhánh'));
    fireEvent.change(screen.getByLabelText('Lý do'), { target: { value: 'KTV nghỉ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận hủy lịch' }));
    expect(await screen.findByText('Lịch vừa được đổi giờ.')).toBeTruthy();
    await waitFor(() => expect(bookingAdminApi.history).toHaveBeenCalledTimes(2));
    expect((screen.getByLabelText('Lý do') as HTMLTextAreaElement).value).toBe('KTV nghỉ');
    expect((screen.getByLabelText('Do chi nhánh') as HTMLInputElement).checked).toBe(true);
  });

  it('keeps the latest item revision when a refresh returns after the item mutation', async () => {
    const working = appointment({
      status: 'IN_PROGRESS',
      version: 2,
      items: [item({ status: 'IN_PROGRESS' })],
    });
    const done = appointment({
      status: 'IN_PROGRESS',
      version: 3,
      items: [item({ status: 'DONE' })],
    });
    let finishRefresh!: (value: typeof working) => void;
    vi.spyOn(bookingAdminApi, 'appointment')
      .mockResolvedValueOnce(working)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishRefresh = resolve;
          }),
      );
    vi.spyOn(bookingAdminApi, 'history').mockResolvedValue(historyPage());
    vi.spyOn(bookingAdminApi, 'setItemStatus').mockResolvedValue(done);
    render(<AppointmentDetail branchId={BRANCH} appointmentId={APPOINTMENT} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Tải lại chi tiết lịch hẹn' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hoàn tất Massage thư giãn' }));
    expect(await screen.findByText('Đã xong')).toBeTruthy();
    await act(async () => finishRefresh(working));
    expect(screen.getByText('Đã xong')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Hoàn tất và chuyển thu ngân' }).hasAttribute('disabled'),
    ).toBe(false);
  });

  it('can read history beyond its first page', async () => {
    vi.spyOn(bookingAdminApi, 'appointment').mockResolvedValue(appointment());
    const history = vi
      .spyOn(bookingAdminApi, 'history')
      .mockResolvedValueOnce(page(historyPage(50).items, 51, 1, 50))
      .mockResolvedValueOnce(
        page([{ ...historyPage().items[0], reason: 'Đổi lịch lần cuối' }], 51, 2, 50),
      );
    render(<AppointmentDetail branchId={BRANCH} appointmentId={APPOINTMENT} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Trang sau' }));
    expect(await screen.findByText('Lý do: Đổi lịch lần cuối')).toBeTruthy();
    expect(history).toHaveBeenLastCalledWith(BRANCH, APPOINTMENT, { page: 2, pageSize: 50 });
  });

  it('moves items through PENDING → IN_PROGRESS → DONE, then checks out to the cashier deep link', async () => {
    const two = [
      item(),
      item({
        id: '70000000-0000-4000-8000-000000000005',
        serviceId: SKIN,
        serviceName: 'Chăm sóc da',
        startAt: '2026-11-23T03:00:00Z',
        endAt: '2026-11-23T03:45:00Z',
        status: 'DONE',
      }),
    ];
    const inProgress = appointment({ status: 'IN_PROGRESS', version: 2, items: two });
    vi.spyOn(bookingAdminApi, 'appointment').mockResolvedValue(inProgress);
    vi.spyOn(bookingAdminApi, 'history').mockResolvedValue(historyPage(2));
    const setStatus = vi
      .spyOn(bookingAdminApi, 'setItemStatus')
      .mockResolvedValueOnce({
        ...inProgress,
        version: 3,
        items: [{ ...two[0], status: 'IN_PROGRESS' }, two[1]],
      })
      .mockResolvedValueOnce({
        ...inProgress,
        version: 4,
        items: [{ ...two[0], status: 'DONE' }, two[1]],
      });
    const checkOut = vi.spyOn(bookingAdminApi, 'checkOut').mockResolvedValue({
      appointment: { ...inProgress, status: 'COMPLETED', version: 5 },
      invoiceStatus: 'PROCESSING',
      pollUrl: `/api/payment/branches/${BRANCH}/invoices?appointmentId=${APPOINTMENT}`,
    });
    render(<AppointmentDetail branchId={BRANCH} appointmentId={APPOINTMENT} />);

    const finish = await screen.findByRole('button', { name: /Hoàn tất và chuyển thu ngân/ });
    expect(finish.hasAttribute('disabled')).toBe(true);
    expect(screen.getByText(/Cần chuyển mọi dịch vụ sang “Đã xong”/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu Massage thư giãn' }));
    await waitFor(() =>
      expect(setStatus).toHaveBeenCalledWith(
        BRANCH,
        APPOINTMENT,
        two[0].id,
        'IN_PROGRESS',
        expect.any(String),
      ),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Hoàn tất Massage thư giãn' }));
    await waitFor(() =>
      expect(setStatus).toHaveBeenLastCalledWith(
        BRANCH,
        APPOINTMENT,
        two[0].id,
        'DONE',
        expect.any(String),
      ),
    );
    // Hai lệnh khác nhau không được dùng chung Idempotency-Key.
    expect(setStatus.mock.calls[0][4]).not.toBe(setStatus.mock.calls[1][4]);

    await waitFor(() =>
      expect(
        screen
          .getByRole('button', { name: /Hoàn tất và chuyển thu ngân/ })
          .hasAttribute('disabled'),
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: /Hoàn tất và chuyển thu ngân/ }));
    await waitFor(() =>
      expect(checkOut).toHaveBeenCalledWith(BRANCH, APPOINTMENT, expect.any(String)),
    );
    await waitFor(() => expect(window.location.pathname).toBe('/checkout'));
    expect(window.location.search).toBe(`?appointmentId=${APPOINTMENT}`);
  });

  it('reschedules with the booked services; 409 keeps the reason and reloads slots', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-22T01:00:00Z'));
    vi.spyOn(bookingAdminApi, 'appointment').mockResolvedValue(appointment());
    vi.spyOn(bookingAdminApi, 'history').mockResolvedValue(historyPage());
    const slots = vi.spyOn(bookingAdminApi, 'rescheduleSlots').mockResolvedValue({
      items: [
        { startAt: '2026-11-23T06:00:00Z', endAt: '2026-11-23T07:00:00Z' },
        { startAt: '2026-11-23T07:00:00Z', endAt: '2026-11-23T08:00:00Z' },
      ],
    });
    const reschedule = vi
      .spyOn(bookingAdminApi, 'reschedule')
      .mockRejectedValueOnce(new ApiError(409, 'SLOT_TAKEN', 'Yêu cầu không thể thực hiện'))
      .mockResolvedValueOnce(appointment({ version: 2, startAt: '2026-11-23T07:00:00Z' }));
    render(<AppointmentDetail branchId={BRANCH} appointmentId={APPOINTMENT} />);
    fireEvent.click(await screen.findByRole('button', { name: /Đổi giờ/ }));
    const form = within(screen.getByRole('form', { name: 'Đổi lịch hẹn' }));
    await waitFor(() => expect(slots).toHaveBeenCalledWith(BRANCH, APPOINTMENT, '2026-11-23'));
    fireEvent.click(await form.findByRole('button', { name: '13:00' }));
    fireEvent.click(form.getByRole('button', { name: 'Đổi sang 13:00' }));
    expect(form.getByText('Nhập lý do đổi lịch (1–500 ký tự).')).toBeTruthy();

    fireEvent.change(form.getByLabelText('Lý do đổi lịch'), { target: { value: 'Khách đổi giờ' } });
    fireEvent.click(form.getByRole('button', { name: 'Đổi sang 13:00' }));
    expect(await form.findByText(/Khung giờ vừa được đặt/)).toBeTruthy();
    expect(reschedule.mock.calls[0][2]).toEqual({
      date: '2026-11-23',
      startAt: '2026-11-23T06:00:00Z',
      items: [{ serviceId: MASSAGE }],
      reason: 'Khách đổi giờ',
    });
    await waitFor(() => expect(slots).toHaveBeenCalledTimes(2));
    expect((form.getByLabelText('Lý do đổi lịch') as HTMLTextAreaElement).value).toBe(
      'Khách đổi giờ',
    );

    fireEvent.click(await form.findByRole('button', { name: '14:00' }));
    fireEvent.click(form.getByRole('button', { name: 'Đổi sang 14:00' }));
    expect(await screen.findByText('Đã đổi giờ hẹn.')).toBeTruthy();
    expect(reschedule.mock.calls[1][3]).not.toBe(reschedule.mock.calls[0][3]);
  });

  it('only allows checkout when every non-cancelled item is done', () => {
    expect(
      canCheckOut(appointment({ status: 'IN_PROGRESS', items: [item({ status: 'DONE' })] })),
    ).toBe(true);
    expect(
      canCheckOut(appointment({ status: 'IN_PROGRESS', items: [item({ status: 'IN_PROGRESS' })] })),
    ).toBe(false);
    expect(
      canCheckOut(appointment({ status: 'IN_PROGRESS', items: [item({ status: 'CANCELLED' })] })),
    ).toBe(false);
    expect(
      canCheckOut(appointment({ status: 'CONFIRMED', items: [item({ status: 'DONE' })] })),
    ).toBe(false);
  });
});
