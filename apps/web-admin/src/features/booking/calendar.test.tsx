import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/session';
import { bookingAdminApi } from './api';
import { AppointmentDetail } from './appointment-detail';
import { BookingCalendar } from './calendar';
import { COUNTER_ROLES, FRONT_DESK_BOOKING_ROLES, routes } from './routes';
import { appointment, BRANCH, item, page } from './test-fixtures';

const TODAY = '2026-11-23'; // Thứ Hai

beforeEach(() => history.replaceState(null, '', '/booking/calendar'));
afterEach(() => {
  cleanup();
  history.replaceState(null, '', '/');
});

describe('booking routes (web admin)', () => {
  it('opens the calendar/detail to BM/RC and front-desk booking only to RC', () => {
    const byPath = Object.fromEntries(routes.map((route) => [route.path, route.roles]));
    expect(byPath).toEqual({
      '/booking/calendar': COUNTER_ROLES,
      '/booking/new': FRONT_DESK_BOOKING_ROLES,
      '/booking/appointments/:id': COUNTER_ROLES,
    });
    expect(COUNTER_ROLES).toEqual(['BRANCH_MANAGER', 'RECEPTIONIST']);
    expect(FRONT_DESK_BOOKING_ROLES).toEqual(['RECEPTIONIST']);
    expect(routes.every((route) => !route.public)).toBe(true);
  });
});

describe('branch calendar (FR-BOOK-08)', () => {
  it('loads today for the JWT branch and lists appointments in VN time', async () => {
    const load = vi.spyOn(bookingAdminApi, 'calendar').mockResolvedValue(
      page([
        appointment(),
        appointment({
          id: '70000000-0000-4000-8000-000000000009',
          code: 'APT-20261123-0002',
          customerName: 'Trần Bình',
          status: 'IN_PROGRESS',
          items: [
            item({
              id: '70000000-0000-4000-8000-000000000010',
              startAt: '2026-11-23T07:00:00Z',
              endAt: '2026-11-23T07:45:00Z',
              serviceName: 'Chăm sóc da',
            }),
          ],
        }),
      ]),
    );
    render(<BookingCalendar branchId={BRANCH} canBook today={TODAY} />);

    const agenda = within(await screen.findByRole('region', { name: 'Danh sách lịch trong ngày' }));
    expect(load).toHaveBeenCalledWith(BRANCH, { from: TODAY, to: TODAY, page: 1, pageSize: 100 });
    expect(agenda.getByText('09:00–10:00')).toBeTruthy();
    expect(agenda.getByText('14:00–14:45')).toBeTruthy();
    expect(agenda.getByText('Trần Bình')).toBeTruthy();
    expect(screen.getByText('2 lịch hẹn')).toBeTruthy();
    expect(screen.getByText('Thứ Hai, 23/11/2026')).toBeTruthy();
    // Lưới theo KTV cũng có khối của từng item.
    const grid = within(screen.getByRole('region', { name: 'Lưới lịch theo KTV' }));
    expect(grid.getByText('KTV Lan')).toBeTruthy();
    expect(grid.getAllByRole('link')).toHaveLength(2);
  });

  it('switches to a Monday–Sunday week and keeps the view in the URL', async () => {
    const load = vi.spyOn(bookingAdminApi, 'calendar').mockResolvedValue(page([appointment()]));
    render(<BookingCalendar branchId={BRANCH} canBook={false} today={TODAY} />);
    await screen.findAllByText('Nguyễn An');

    fireEvent.click(screen.getByRole('button', { name: 'Tuần' }));
    await waitFor(() =>
      expect(load).toHaveBeenLastCalledWith(BRANCH, {
        from: '2026-11-23',
        to: '2026-11-29',
        page: 1,
        pageSize: 100,
      }),
    );
    expect(location.search).toBe('?view=week&date=2026-11-23');
    expect(await screen.findByRole('region', { name: 'Thứ Hai, 23/11/2026' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Tuần trước' }));
    await waitFor(() =>
      expect(load).toHaveBeenLastCalledWith(BRANCH, {
        from: '2026-11-16',
        to: '2026-11-22',
        page: 1,
        pageSize: 100,
      }),
    );
  });

  it('reads every page of a busy day instead of silently cutting at 100', async () => {
    const first = Array.from({ length: 100 }, (_, n) =>
      appointment({ id: `70000000-0000-4000-8000-${String(n + 100).padStart(12, '0')}` }),
    );
    const load = vi
      .spyOn(bookingAdminApi, 'calendar')
      .mockResolvedValueOnce(page(first, 101, 1, 100))
      .mockResolvedValueOnce(page([appointment({ customerName: 'Khách cuối' })], 101, 2, 100));
    render(<BookingCalendar branchId={BRANCH} canBook={false} today={TODAY} />);
    expect(await screen.findByText('101 lịch hẹn')).toBeTruthy();
    expect(load).toHaveBeenNthCalledWith(2, BRANCH, {
      from: TODAY,
      to: TODAY,
      page: 2,
      pageSize: 100,
    });
  });

  it('returns from appointment details to the selected day of the weekly calendar', async () => {
    const from = '/booking/calendar?view=week&date=2026-11-25';
    history.replaceState(null, '', from);
    const booked = appointment();
    vi.spyOn(bookingAdminApi, 'calendar').mockResolvedValue(page([booked]));
    vi.spyOn(bookingAdminApi, 'appointment').mockResolvedValue(booked);
    vi.spyOn(bookingAdminApi, 'history').mockResolvedValue(page([]));
    const screenView = render(<BookingCalendar branchId={BRANCH} canBook today={TODAY} />);
    fireEvent.click(await screen.findByRole('link', { name: /Nguyễn An/ }));
    expect(location.pathname).toBe(`/booking/appointments/${booked.id}`);
    screenView.rerender(<AppointmentDetail branchId={BRANCH} appointmentId={booked.id} />);
    fireEvent.click(await screen.findByRole('link', { name: 'Lịch hẹn chi nhánh' }));
    expect(location.pathname + location.search).toBe(from);
  });

  it('uses only the overlapping lanes and leaves consecutive quarter-hour items selectable', async () => {
    const later = item({
      id: 'later-item',
      startAt: '2026-11-23T04:00:00Z',
      endAt: '2026-11-23T04:15:00Z',
    });
    vi.spyOn(bookingAdminApi, 'calendar').mockResolvedValue(
      page([
        appointment(),
        appointment({
          id: 'cancelled-visit',
          status: 'CANCELLED',
          items: [item({ id: 'cancelled-item', status: 'CANCELLED' })],
        }),
        appointment({ id: 'later-visit', items: [later] }),
        appointment({
          id: 'next-visit',
          items: [item({ id: 'next-item', startAt: later.endAt, endAt: '2026-11-23T04:30:00Z' })],
        }),
      ]),
    );
    render(<BookingCalendar branchId={BRANCH} canBook={false} today={TODAY} />);
    const grid = await screen.findByRole('region', { name: 'Lưới lịch theo KTV' });
    const links = within(grid).getAllByRole<HTMLAnchorElement>('link');
    expect(links[0].style.width).toContain('50%');
    expect(links[1].style.width).toContain('50%');
    expect(links[2].style.width).toContain('100%');
    expect(parseFloat(links[2].style.top) + parseFloat(links[2].style.height)).toBeLessThanOrEqual(
      parseFloat(links[3].style.top),
    );
  });

  it('distinguishes a filtered calendar from an unbooked day', async () => {
    vi.spyOn(bookingAdminApi, 'calendar').mockResolvedValue(
      page([appointment({ status: 'CANCELLED' })]),
    );
    render(<BookingCalendar branchId={BRANCH} canBook today={TODAY} />);
    await screen.findAllByText('Nguyễn An');
    fireEvent.click(screen.getByLabelText('Ẩn lịch đã hủy và khách không đến'));
    expect(screen.queryByText('Chưa có lịch hẹn trong ngày này.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Hiện tất cả lịch hẹn' }));
    expect(screen.getAllByText('Nguyễn An').length).toBeGreaterThan(0);
  });

  it('shows the empty state with a booking shortcut only for receptionists', async () => {
    vi.spyOn(bookingAdminApi, 'calendar').mockResolvedValue(page([]));
    const { unmount } = render(<BookingCalendar branchId={BRANCH} canBook today={TODAY} />);
    expect(await screen.findByText('Chưa có lịch hẹn trong ngày này.')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Đặt lịch cho khách/ }).getAttribute('href')).toBe(
      `/booking/new?date=${TODAY}`,
    );
    unmount();

    render(<BookingCalendar branchId={BRANCH} canBook={false} today={TODAY} />);
    expect(await screen.findByText('Chưa có lịch hẹn trong ngày này.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Đặt lịch/ })).toBeNull();
  });

  it('hides cancelled/no-show appointments on demand and retries after errors', async () => {
    vi.spyOn(bookingAdminApi, 'calendar')
      .mockRejectedValueOnce(new ApiError(403, 'FORBIDDEN', 'Yêu cầu không thể thực hiện'))
      .mockResolvedValue(
        page([
          appointment(),
          appointment({
            id: '70000000-0000-4000-8000-000000000011',
            customerName: 'Khách đã hủy',
            status: 'CANCELLED',
            items: [item({ id: '70000000-0000-4000-8000-000000000012', status: 'CANCELLED' })],
          }),
        ]),
      );
    render(<BookingCalendar branchId={BRANCH} canBook={false} today={TODAY} />);
    expect(
      await screen.findByText('Bạn không có quyền xem hoặc thao tác dữ liệu này.'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect((await screen.findAllByText('Khách đã hủy')).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByLabelText('Ẩn lịch đã hủy và khách không đến'));
    expect(screen.queryByText('Khách đã hủy')).toBeNull();
    expect(screen.getAllByText('Nguyễn An').length).toBeGreaterThan(0);
  });
});
