import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/session';
import { bookingApi, bookingCatalogApi } from './api';
import { BookingWizard, readSelection, selectionUrl, STEPS } from './booking-wizard';
import { formatRemaining, holdDeadline, HOLD_TTL_MS } from './hold-countdown';
import { routes } from './routes';
import {
  appointment,
  branch,
  BRANCH,
  BRANCH_2,
  hold,
  HOLD,
  item,
  MASSAGE,
  page,
  service,
  SKIN,
  tenant,
  TENANT,
} from './test-fixtures';

const TODAY = '2026-11-23';
const SLOT_9 = { startAt: '2026-11-23T02:00:00Z', endAt: '2026-11-23T03:45:00Z' };
const SLOT_10 = { startAt: '2026-11-23T03:00:00Z', endAt: '2026-11-23T04:45:00Z' };
const deepLink = `/booking/new?tenantId=${TENANT}&branchId=${BRANCH}&serviceId=${MASSAGE}&serviceId=${SKIN}&date=${TODAY}`;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  history.replaceState(null, '', '/');
});

function mockCatalog() {
  vi.spyOn(bookingCatalogApi, 'tenants').mockResolvedValue(page([tenant]));
  vi.spyOn(bookingCatalogApi, 'branches').mockResolvedValue(
    page([branch(), branch({ id: BRANCH_2, name: 'Chi nhánh cũ', isActive: false })]),
  );
  vi.spyOn(bookingCatalogApi, 'services').mockResolvedValue(
    page([
      service(),
      service({ id: SKIN, name: 'Chăm sóc da', durationMinutes: 45, basePrice: 300000 }),
    ]),
  );
}

describe('booking routes (web khách)', () => {
  it('lets guests open /booking/new and keeps own appointments for CUSTOMER', () => {
    expect(routes.map((route) => [route.path, route.roles, Boolean(route.public)])).toEqual([
      ['/booking/new', ['CUSTOMER'], true],
      ['/booking/appointments', ['CUSTOMER'], false],
      ['/booking/appointments/:id', ['CUSTOMER'], false],
    ]);
    expect(STEPS).toHaveLength(4); // NFR-06: khách đặt ≤ 4 bước
  });
});

describe('deep link and returnTo state', () => {
  it('restores tenant/branch/services/date/slot and drops malformed values', () => {
    expect(readSelection(`${deepLink}&startAt=${SLOT_9.startAt}`.split('?')[1], TODAY)).toEqual({
      tenantId: TENANT,
      branchId: BRANCH,
      serviceIds: [MASSAGE, SKIN],
      date: TODAY,
      startAt: SLOT_9.startAt,
    });
    expect(readSelection('tenantId=x&branchId=y&serviceId=z&date=2020-01-01', TODAY)).toEqual({
      tenantId: null,
      branchId: null,
      serviceIds: [],
      date: TODAY,
      startAt: null,
    });
    // startAt phải thuộc đúng ngày đã chọn (ngày VN).
    expect(
      readSelection(`${deepLink.split('?')[1]}&startAt=2026-11-24T02:00:00Z`, TODAY).startAt,
    ).toBeNull();
    expect(
      selectionUrl({
        tenantId: TENANT,
        branchId: BRANCH,
        serviceIds: [MASSAGE],
        date: TODAY,
        startAt: null,
      }),
    ).toBe(`/booking/new?tenantId=${TENANT}&branchId=${BRANCH}&serviceId=${MASSAGE}&date=${TODAY}`);
  });
});

describe('customer booking wizard (FR-BOOK-01, 4 bước)', () => {
  it('lets a guest choose spa, branch, services and a slot, then sends them to login with the selection', async () => {
    history.replaceState(null, '', '/booking/new');
    mockCatalog();
    const slots = vi
      .spyOn(bookingApi, 'availableSlots')
      .mockResolvedValue({ items: [SLOT_9, SLOT_10] });
    const createHold = vi.spyOn(bookingApi, 'createHold');
    render(<BookingWizard signedIn={false} today={TODAY} />);

    expect(screen.getByRole('listitem', { current: 'step' }).textContent).toContain(
      'Chi nhánh & dịch vụ',
    );
    fireEvent.click(await screen.findByRole('button', { name: /An Nhiên Spa/ }));
    // Chỉ một chi nhánh đang hoạt động → chọn sẵn; chi nhánh ngưng không hiện.
    expect(await screen.findByText('Chi nhánh Quận 1')).toBeTruthy();
    expect(screen.queryByText('Chi nhánh cũ')).toBeNull();
    fireEvent.click(await screen.findByRole('checkbox', { name: /Chăm sóc da/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Massage thư giãn/ }));
    expect(screen.getByText('Đã chọn 2/5 dịch vụ')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Chọn ngày giờ/ }));

    expect(screen.getByRole('listitem', { current: 'step' }).textContent).toContain('Ngày & giờ');
    await waitFor(() =>
      expect(slots).toHaveBeenCalledWith(TENANT, BRANCH, TODAY, [
        { serviceId: SKIN },
        { serviceId: MASSAGE },
      ]),
    );
    fireEvent.click(await screen.findByRole('button', { name: '09:00' }));
    fireEvent.click(screen.getByRole('button', { name: /Đăng nhập để giữ chỗ/ }));

    expect(createHold).not.toHaveBeenCalled();
    expect(location.pathname).toBe('/login');
    const returnTo = new URLSearchParams(location.search).get('returnTo')!;
    expect(readSelection(returnTo.split('?')[1], TODAY)).toEqual({
      tenantId: TENANT,
      branchId: BRANCH,
      serviceIds: [SKIN, MASSAGE],
      date: TODAY,
      startAt: SLOT_9.startAt,
    });
  });

  it('holds the returned slot, counts down from the server hold and releases it when going back', async () => {
    history.replaceState(null, '', `${deepLink}&startAt=${SLOT_9.startAt}`);
    const slots = vi
      .spyOn(bookingApi, 'availableSlots')
      .mockResolvedValue({ items: [SLOT_9, SLOT_10] });
    const createHold = vi.spyOn(bookingApi, 'createHold').mockResolvedValue(
      hold({
        items: [
          item({ serviceId: MASSAGE, staffName: 'KTV Lan' }),
          item({
            id: '70000000-0000-4000-8000-000000000004',
            serviceId: SKIN,
            serviceName: 'Chăm sóc da',
            staffName: 'KTV Mai',
            unitPrice: 300000,
            startAt: '2026-11-23T03:00:00Z',
            endAt: '2026-11-23T03:45:00Z',
          }),
        ],
      }),
    );
    let finishRelease!: () => void;
    const release = vi.spyOn(bookingApi, 'releaseHold').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishRelease = resolve;
        }),
    );
    render(<BookingWizard signedIn today={TODAY} />);

    // Sau đăng nhập quay lại thẳng bước 2 với giờ đã chọn.
    const slot = await screen.findByRole('button', { name: '09:00' });
    expect(slot.getAttribute('aria-pressed')).toBe('true');
    const holdButton = screen.getByRole('button', { name: /Giữ chỗ/ });
    await act(async () => {
      fireEvent.click(holdButton);
      fireEvent.click(holdButton);
    });
    expect(createHold).toHaveBeenCalledTimes(1);
    expect(createHold).toHaveBeenCalledWith(
      {
        tenantId: TENANT,
        branchId: BRANCH,
        date: TODAY,
        startAt: SLOT_9.startAt,
        items: [{ serviceId: MASSAGE }, { serviceId: SKIN }],
      },
      expect.stringMatching(/.{8,}/),
    );
    expect(await screen.findByText(/Đang giữ chỗ cho bạn/)).toBeTruthy();
    const held = within(screen.getByRole('list', { name: 'Dịch vụ đã giữ' }));
    expect(held.getByText('KTV Mai', { exact: false })).toBeTruthy();
    expect(held.getByText('300.000 đ')).toBeTruthy();

    const before = slots.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: /Quay lại chọn giờ/ }));
    expect(release).toHaveBeenCalledWith(HOLD, expect.any(String));
    expect(slots.mock.calls.length).toBe(before);
    await act(async () => finishRelease());
    await waitFor(() => expect(slots.mock.calls.length).toBe(before + 1));
    expect(screen.getByRole('listitem', { current: 'step' }).textContent).toContain('Ngày & giờ');
  });

  it('requires a current available slot after the customer returns from login', async () => {
    history.replaceState(null, '', `${deepLink}&startAt=${SLOT_9.startAt}`);
    vi.spyOn(bookingApi, 'availableSlots').mockResolvedValue({ items: [SLOT_10] });
    const createHold = vi.spyOn(bookingApi, 'createHold').mockResolvedValue(hold());
    render(<BookingWizard signedIn today={TODAY} />);
    const available = await screen.findByRole('button', { name: '10:00' });
    const submit = screen.getByRole('button', { name: 'Giữ chỗ' });
    expect(submit.hasAttribute('disabled')).toBe(true);
    fireEvent.click(submit);
    expect(createHold).not.toHaveBeenCalled();
    fireEvent.click(available);
    expect(submit.hasAttribute('disabled')).toBe(false);
  });

  it('keeps the slot and replays the same hold request while the first request is processing', async () => {
    history.replaceState(null, '', `${deepLink}&startAt=${SLOT_9.startAt}`);
    vi.spyOn(bookingApi, 'availableSlots').mockResolvedValue({ items: [SLOT_9] });
    const create = vi
      .spyOn(bookingApi, 'createHold')
      .mockRejectedValueOnce(new ApiError(409, 'REQUEST_IN_PROGRESS', ''))
      .mockResolvedValue(hold());
    vi.spyOn(bookingApi, 'releaseHold').mockResolvedValue(undefined);
    render(<BookingWizard signedIn today={TODAY} />);
    await screen.findByRole('button', { name: '09:00' });
    fireEvent.click(screen.getByRole('button', { name: 'Giữ chỗ' }));
    expect(await screen.findByText(/Yêu cầu trước đó đang được xử lý/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Giữ chỗ' }));
    expect(await screen.findByText(/Đang giữ chỗ cho bạn/)).toBeTruthy();
    expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
  });

  it.each([-15, 15])(
    'counts only the remaining hold time after a retry with %i minutes of clock skew',
    async (skew) => {
      const minute = 60_000;
      const serverStart = Date.parse('2026-11-23T01:00:00Z');
      const clientStart = serverStart + skew * minute;
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(clientStart);
      history.replaceState(null, '', `${deepLink}&startAt=${SLOT_9.startAt}`);
      vi.spyOn(bookingApi, 'availableSlots').mockResolvedValue({ items: [SLOT_9] });
      const create = vi
        .spyOn(bookingApi, 'createHold')
        .mockRejectedValueOnce(new ApiError(503, 'DEPENDENCY_UNAVAILABLE', ''))
        .mockResolvedValue(hold({ expiresAt: new Date(serverStart + HOLD_TTL_MS).toISOString() }));
      vi.spyOn(bookingApi, 'releaseHold').mockResolvedValue(undefined);
      render(<BookingWizard signedIn today={TODAY} />);
      await screen.findByRole('button', { name: '09:00' });
      fireEvent.click(screen.getByRole('button', { name: 'Giữ chỗ' }));
      await screen.findByText(/Hệ thống tạm thời chưa phản hồi/);

      vi.setSystemTime(clientStart + 4 * minute);
      fireEvent.click(screen.getByRole('button', { name: 'Giữ chỗ' }));
      expect(await screen.findByText('06:00')).toBeTruthy();
      expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
    },
  );

  it('releases a newly acquired hold if the customer left during the request', async () => {
    history.replaceState(null, '', `${deepLink}&startAt=${SLOT_9.startAt}`);
    vi.spyOn(bookingApi, 'availableSlots').mockResolvedValue({ items: [SLOT_9] });
    let resolveHold!: (value: ReturnType<typeof hold>) => void;
    vi.spyOn(bookingApi, 'createHold').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveHold = resolve;
        }),
    );
    const release = vi.spyOn(bookingApi, 'releaseHold').mockResolvedValue(undefined);
    const view = render(<BookingWizard signedIn today={TODAY} />);
    await screen.findByRole('button', { name: '09:00' });
    fireEvent.click(screen.getByRole('button', { name: 'Giữ chỗ' }));
    view.unmount();
    await act(async () => resolveHold(hold()));
    expect(release).toHaveBeenCalledWith(HOLD, expect.any(String));
  });

  it('uses the server expiry when a later retry creates a fresh hold', async () => {
    const serverStart = Date.parse('2026-11-23T01:00:00Z');
    const clientStart = serverStart + 15 * 60_000;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(clientStart);
    history.replaceState(null, '', `${deepLink}&startAt=${SLOT_9.startAt}`);
    vi.spyOn(bookingApi, 'availableSlots').mockResolvedValue({ items: [SLOT_9] });
    vi.spyOn(bookingApi, 'releaseHold').mockResolvedValue(undefined);
    vi.spyOn(bookingApi, 'createHold')
      .mockResolvedValueOnce(hold({ expiresAt: '2026-11-23T01:10:00Z' }))
      .mockRejectedValueOnce(new ApiError(503, 'DEPENDENCY_UNAVAILABLE', ''))
      .mockResolvedValueOnce(
        hold({ id: '10000000-0000-4000-8000-000000000099', expiresAt: '2026-11-23T01:14:00Z' }),
      );
    render(<BookingWizard signedIn today={TODAY} />);
    await screen.findByRole('button', { name: '09:00' });
    fireEvent.click(screen.getByRole('button', { name: 'Giữ chỗ' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Quay lại chọn giờ' }));
    fireEvent.click(await screen.findByRole('button', { name: '09:00' }));
    fireEvent.click(screen.getByRole('button', { name: 'Giữ chỗ' }));
    await screen.findByText(/Hệ thống tạm thời chưa phản hồi/);
    vi.setSystemTime(clientStart + 4 * 60_000);
    fireEvent.click(screen.getByRole('button', { name: 'Giữ chỗ' }));
    expect(await screen.findByText('10:00')).toBeTruthy();
  });

  it('keeps services/date on 409 SLOT_TAKEN, reloads slots and asks for another time', async () => {
    history.replaceState(null, '', `${deepLink}&startAt=${SLOT_9.startAt}`);
    const slots = vi
      .spyOn(bookingApi, 'availableSlots')
      .mockResolvedValue({ items: [SLOT_9, SLOT_10] });
    vi.spyOn(bookingApi, 'createHold').mockRejectedValue(
      new ApiError(409, 'SLOT_TAKEN', 'Yêu cầu không thể thực hiện'),
    );
    render(<BookingWizard signedIn today={TODAY} />);
    fireEvent.click(await screen.findByRole('button', { name: /Giữ chỗ/ }));
    expect(await screen.findByText(/Khung giờ vừa được đặt/)).toBeTruthy();
    await waitFor(() => expect(slots).toHaveBeenCalledTimes(2));
    expect(slots.mock.calls[1]).toEqual(slots.mock.calls[0]);
    expect(
      (await screen.findByRole('button', { name: '09:00' })).getAttribute('aria-pressed'),
    ).toBe('false');
    expect(location.search).not.toContain('startAt');
    expect(location.search).toContain(`serviceId=${SKIN}`);
  });

  it('confirms the hold into a CONFIRMED appointment and shows the result', async () => {
    history.replaceState(null, '', `${deepLink}&startAt=${SLOT_9.startAt}`);
    vi.spyOn(bookingApi, 'availableSlots').mockResolvedValue({ items: [SLOT_9] });
    vi.spyOn(bookingApi, 'createHold').mockResolvedValue(hold());
    const book = vi.spyOn(bookingApi, 'bookHold').mockResolvedValue(appointment());
    render(<BookingWizard signedIn today={TODAY} />);
    fireEvent.click(await screen.findByRole('button', { name: /Giữ chỗ/ }));
    fireEvent.change(await screen.findByLabelText('Ghi chú cho spa (không bắt buộc)'), {
      target: { value: ' Dị ứng tinh dầu sả ' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Xác nhận đặt lịch/ }));

    expect(await screen.findByText('Đặt lịch thành công')).toBeTruthy();
    expect(book).toHaveBeenCalledWith(
      { holdId: HOLD, note: 'Dị ứng tinh dầu sả' },
      expect.any(String),
    );
    expect(screen.getByText('APT-20261123-0001')).toBeTruthy();
    expect(screen.getByText('Đã xác nhận')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Xem chi tiết lịch hẹn' }).getAttribute('href')).toBe(
      `/booking/appointments/${appointment().id}`,
    );
    expect(location.search).toBe('');
  });

  it('returns to slot selection when the hold expired on the server (409 SLOT_HOLD_EXPIRED)', async () => {
    history.replaceState(null, '', `${deepLink}&startAt=${SLOT_9.startAt}`);
    const slots = vi.spyOn(bookingApi, 'availableSlots').mockResolvedValue({ items: [SLOT_9] });
    vi.spyOn(bookingApi, 'createHold').mockResolvedValue(hold());
    vi.spyOn(bookingApi, 'bookHold').mockRejectedValue(
      new ApiError(409, 'SLOT_HOLD_EXPIRED', 'Yêu cầu không thể thực hiện'),
    );
    const release = vi.spyOn(bookingApi, 'releaseHold').mockResolvedValue(undefined);
    render(<BookingWizard signedIn today={TODAY} />);
    fireEvent.click(await screen.findByRole('button', { name: /Giữ chỗ/ }));
    fireEvent.change(await screen.findByLabelText('Ghi chú cho spa (không bắt buộc)'), {
      target: { value: 'Vui lòng gọi trước' },
    });
    fireEvent.click(await screen.findByRole('button', { name: /Xác nhận đặt lịch/ }));
    expect(await screen.findByText(/Thời gian giữ chỗ đã hết/)).toBeTruthy();
    expect(screen.getByRole('listitem', { current: 'step' }).textContent).toContain('Ngày & giờ');
    await waitFor(() => expect(slots).toHaveBeenCalledTimes(2));
    expect(release).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: '09:00' }));
    fireEvent.click(screen.getByRole('button', { name: 'Giữ chỗ' }));
    expect(await screen.findByDisplayValue('Vui lòng gọi trước')).toBeTruthy();
  });

  it('replays an unacknowledged confirmation with its original key even after the countdown expires', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-23T01:00:00Z'));
    history.replaceState(null, '', `${deepLink}&startAt=${SLOT_9.startAt}`);
    vi.spyOn(bookingApi, 'availableSlots').mockResolvedValue({ items: [SLOT_9] });
    const create = vi
      .spyOn(bookingApi, 'createHold')
      .mockResolvedValue(hold({ expiresAt: '2026-11-23T01:10:00Z' }));
    const book = vi
      .spyOn(bookingApi, 'bookHold')
      .mockRejectedValueOnce(new ApiError(503, 'DEPENDENCY_UNAVAILABLE', ''))
      .mockResolvedValue(appointment());
    render(<BookingWizard signedIn today={TODAY} />);
    await screen.findByRole('button', { name: '09:00' });
    fireEvent.click(screen.getByRole('button', { name: 'Giữ chỗ' }));
    expect(await screen.findByText('10:00')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận đặt lịch' }));
    expect(await screen.findByRole('link', { name: 'Kiểm tra lịch hẹn của tôi' })).toBeTruthy();
    vi.setSystemTime(new Date('2026-11-23T01:10:01Z'));
    expect(await screen.findByText('Đã hết thời gian giữ chỗ.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại xác nhận' }));
    expect(await screen.findByText('Đặt lịch thành công')).toBeTruthy();
    expect(book.mock.calls[1]).toEqual(book.mock.calls[0]);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('releases a still-active hold when confirmation loses the slot (409 SLOT_TAKEN)', async () => {
    history.replaceState(null, '', `${deepLink}&startAt=${SLOT_9.startAt}`);
    vi.spyOn(bookingApi, 'availableSlots').mockResolvedValue({ items: [SLOT_9] });
    vi.spyOn(bookingApi, 'createHold').mockResolvedValue(hold());
    vi.spyOn(bookingApi, 'bookHold').mockRejectedValue(
      new ApiError(409, 'SLOT_TAKEN', 'Yêu cầu không thể thực hiện'),
    );
    const release = vi.spyOn(bookingApi, 'releaseHold').mockResolvedValue(undefined);
    render(<BookingWizard signedIn today={TODAY} />);
    fireEvent.click(await screen.findByRole('button', { name: /Giữ chỗ/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Xác nhận đặt lịch/ }));
    expect(await screen.findByText(/Khung giờ vừa được đặt/)).toBeTruthy();
    expect(release).toHaveBeenCalledWith(HOLD, expect.any(String));
  });

  it('locks confirmation when the countdown reaches zero', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-23T01:00:00Z'));
    history.replaceState(null, '', `${deepLink}&startAt=${SLOT_9.startAt}`);
    vi.spyOn(bookingApi, 'availableSlots').mockResolvedValue({ items: [SLOT_9] });
    vi.spyOn(bookingApi, 'createHold').mockResolvedValue(hold());
    render(<BookingWizard signedIn today={TODAY} />);
    fireEvent.click(await screen.findByRole('button', { name: /Giữ chỗ/ }));
    expect(await screen.findByText('10:00')).toBeTruthy();

    vi.setSystemTime(new Date('2026-11-23T01:10:01Z'));
    expect(await screen.findByText('Đã hết thời gian giữ chỗ.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Xác nhận đặt lịch/ }).hasAttribute('disabled')).toBe(
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: /Chọn lại giờ/ }));
    expect(
      await screen.findByText(/Thời gian giữ chỗ đã hết. Vui lòng chọn lại giờ./),
    ).toBeTruthy();
  });
});

describe('hold countdown', () => {
  it('compensates client clock skew from the server hold and clamps to the 10-minute TTL', () => {
    const receivedAt = Date.parse('2026-11-23T01:00:00Z');
    expect(holdDeadline('2026-11-23T00:59:00Z', receivedAt - HOLD_TTL_MS, receivedAt)).toBe(
      receivedAt,
    );
    // Đồng hồ máy chậm 3 phút so với server: expiresAt theo giờ server.
    const expiresAt = '2026-11-23T01:13:00Z';
    expect(holdDeadline(expiresAt, receivedAt, receivedAt)).toBe(receivedAt + HOLD_TTL_MS);
    // Khi có giờ server thật (Date header/serverNow P1) dùng đúng phần còn lại.
    expect(
      holdDeadline(expiresAt, receivedAt, receivedAt, Date.parse('2026-11-23T01:07:00Z')),
    ).toBe(receivedAt + 6 * 60_000);
    expect(
      holdDeadline(expiresAt, receivedAt, receivedAt, Date.parse('2026-11-23T01:20:00Z')),
    ).toBe(receivedAt);
    expect(formatRemaining(599_001)).toBe('10:00');
    expect(formatRemaining(61_000)).toBe('01:01');
    expect(formatRemaining(-5)).toBe('00:00');
  });
});
