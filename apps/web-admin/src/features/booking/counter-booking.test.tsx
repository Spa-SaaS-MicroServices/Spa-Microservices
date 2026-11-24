import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/session';
import {
  bookingAdminApi,
  counterReferenceApi,
  type CatalogService,
  type Customer,
  type Staff,
} from './api';
import { CounterBooking } from './counter-booking';
import { prepareCustomerQuery } from './customer-picker';
import {
  appointment,
  BRANCH,
  customerAn,
  MASSAGE,
  page,
  SKIN,
  STAFF_DISPATCH,
  STAFF_LAN,
  TENANT,
  walkIn,
} from './test-fixtures';

const TODAY = '2026-11-23';
const service = (overrides: Partial<CatalogService>): CatalogService => ({
  id: MASSAGE,
  tenantId: TENANT,
  categoryId: null,
  name: 'Massage thư giãn',
  description: null,
  durationMinutes: 60,
  basePrice: 500000,
  commissionRate: null,
  imageUrl: null,
  isActive: true,
  ...overrides,
});
const staff = (overrides: Partial<Staff>): Staff => ({
  id: STAFF_LAN,
  tenantId: TENANT,
  userId: '90000000-0000-4000-8000-000000000005',
  branchId: BRANCH,
  fullName: 'KTV Lan',
  phone: '0900000005',
  serviceIds: [MASSAGE],
  commissionRate: null,
  isActive: true,
  ...overrides,
});
const SLOT_9 = { startAt: '2026-11-23T02:00:00Z', endAt: '2026-11-23T03:00:00Z' };
const SLOT_10 = { startAt: '2026-11-23T03:00:00Z', endAt: '2026-11-23T04:00:00Z' };

function mockReferences() {
  vi.spyOn(counterReferenceApi, 'services').mockResolvedValue(
    page([
      service({}),
      service({ id: SKIN, name: 'Chăm sóc da', durationMinutes: 45, basePrice: 300000 }),
      service({
        id: '40000000-0000-4000-8000-000000000003',
        name: 'Gói ngừng bán',
        isActive: false,
      }),
    ]),
  );
  vi.spyOn(counterReferenceApi, 'staff').mockResolvedValue(
    page([
      staff({}),
      staff({ id: STAFF_DISPATCH, fullName: 'KTV Điều động', serviceIds: [MASSAGE, SKIN] }),
      staff({ id: '50000000-0000-4000-8000-000000000003', fullName: 'KTV Nghỉ', isActive: false }),
    ]),
  );
}

async function findCustomer(query: string) {
  fireEvent.change(screen.getByLabelText('Tên hoặc số điện thoại khách'), {
    target: { value: query },
  });
  fireEvent.click(screen.getByRole('button', { name: /Tìm khách/ }));
}

beforeEach(() => history.replaceState(null, '', '/booking/new'));
afterEach(() => {
  cleanup();
  history.replaceState(null, '', '/');
});

describe('counter customer lookup (ADR14)', () => {
  it('normalizes exact phones and rejects +84/partial numbers before calling the API', async () => {
    expect(prepareCustomerQuery(' 090 123.45-67 ')).toEqual({ q: '0901234567' });
    expect(prepareCustomerQuery('Nguyễn An')).toEqual({ q: 'Nguyễn An' });
    expect(prepareCustomerQuery('+84901234567')).toHaveProperty('error');
    expect(prepareCustomerQuery('0901')).toHaveProperty('error');
    expect(prepareCustomerQuery('A')).toHaveProperty('error');

    mockReferences();
    const search = vi
      .spyOn(bookingAdminApi, 'searchCustomers')
      .mockResolvedValue(page([customerAn]));
    render(<CounterBooking tenantId={TENANT} branchId={BRANCH} today={TODAY} />);
    await findCustomer('+84 901 234 567');
    expect(screen.getByText(/không dùng \+84/)).toBeTruthy();
    expect(search).not.toHaveBeenCalled();

    await findCustomer(' 090 123.45-67 ');
    await screen.findByText('Nguyễn An');
    expect(search).toHaveBeenCalledWith(BRANCH, { q: '0901234567', page: 1, pageSize: 10 });
  });

  it('lists every profile sharing a phone without auto-selecting and shows only code/name/phone', async () => {
    mockReferences();
    const other = {
      ...customerAn,
      id: '39000000-0000-4000-8000-000000000001',
      email: 'private@example.invalid',
      healthNotes: 'Ghi chú riêng tư',
    };
    vi.spyOn(bookingAdminApi, 'searchCustomers').mockResolvedValue(page([customerAn, other]));
    render(<CounterBooking tenantId={TENANT} branchId={BRANCH} today={TODAY} />);
    await findCustomer('0901234567');

    const list = within(await screen.findByRole('list', { name: 'Kết quả tra cứu khách' }));
    expect(screen.getByText(/Có nhiều hồ sơ trùng số điện thoại/)).toBeTruthy();
    expect(list.getByText(customerAn.id)).toBeTruthy();
    expect(list.getByText(other.id)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Đổi khách' })).toBeNull();
    expect(document.body.textContent).not.toMatch(/@|Ghi chú riêng tư/);

    fireEvent.click(screen.getByRole('button', { name: `Chọn khách Nguyễn An mã ${other.id}` }));
    expect(screen.getByRole('button', { name: 'Đổi khách' })).toBeTruthy();
    expect(screen.getByText(other.id)).toBeTruthy();
    expect(screen.queryByText(customerAn.id)).toBeNull();
    expect(screen.getAllByText('0901 234 567').length).toBeGreaterThan(0);
  });

  it('removes the previous matches as soon as the receptionist edits the query', async () => {
    mockReferences();
    const search = vi
      .spyOn(bookingAdminApi, 'searchCustomers')
      .mockResolvedValue(page([customerAn]));
    render(<CounterBooking tenantId={TENANT} branchId={BRANCH} today={TODAY} />);
    await findCustomer(customerAn.phone);
    await screen.findByRole('button', { name: /Chọn khách Nguyễn An/ });
    await findCustomer('0901');
    expect(screen.queryByRole('list', { name: 'Kết quả tra cứu khách' })).toBeNull();
    expect(screen.getByText(/không dùng \+84/)).toBeTruthy();
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('creates a new walk-in profile (never merged by phone) and selects it', async () => {
    mockReferences();
    vi.spyOn(bookingAdminApi, 'searchCustomers').mockResolvedValue(page([]));
    const create = vi.spyOn(bookingAdminApi, 'createWalkIn').mockResolvedValue(walkIn);
    render(<CounterBooking tenantId={TENANT} branchId={BRANCH} today={TODAY} />);
    await findCustomer('0901 234 567');
    fireEvent.click(await screen.findByRole('button', { name: /Tạo khách vãng lai/ }));

    const form = within(screen.getByRole('form', { name: 'Tạo khách vãng lai' }));
    expect((form.getByLabelText('Số điện thoại') as HTMLInputElement).value).toBe('0901234567');
    fireEvent.click(form.getByRole('button', { name: 'Tạo hồ sơ và chọn' }));
    expect(form.getByText('Họ tên phải có từ 1 đến 120 ký tự.')).toBeTruthy();
    expect(create).not.toHaveBeenCalled();

    fireEvent.change(form.getByLabelText('Họ tên'), { target: { value: '  Khách vãng lai ' } });
    fireEvent.click(form.getByRole('button', { name: 'Tạo hồ sơ và chọn' }));
    expect(
      await screen.findByText(`Đã tạo hồ sơ khách vãng lai mới mã ${walkIn.id}.`),
    ).toBeTruthy();
    expect(create).toHaveBeenCalledWith(
      BRANCH,
      { fullName: 'Khách vãng lai', phone: '0901234567' },
      expect.any(String),
    );
  });

  it('keeps the chosen walk-in identity fixed while creation is pending', async () => {
    mockReferences();
    vi.spyOn(bookingAdminApi, 'searchCustomers').mockResolvedValue(page([customerAn]));
    let finish!: (customer: Customer) => void;
    const create = vi.spyOn(bookingAdminApi, 'createWalkIn').mockReturnValue(
      new Promise<Customer>((resolve) => {
        finish = resolve;
      }),
    );
    render(<CounterBooking tenantId={TENANT} branchId={BRANCH} today={TODAY} />);
    await findCustomer(customerAn.phone);
    fireEvent.click(await screen.findByRole('button', { name: /Không đúng khách/ }));
    const form = within(screen.getByRole('form', { name: 'Tạo khách vãng lai' }));
    fireEvent.change(form.getByLabelText('Họ tên'), { target: { value: walkIn.fullName } });
    fireEvent.click(form.getByRole('button', { name: 'Tạo hồ sơ và chọn' }));
    expect(form.getByRole('button', { name: 'Hủy' }).matches(':disabled')).toBe(true);
    expect(form.getByLabelText('Số điện thoại').matches(':disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: /Chọn khách Nguyễn An/ })).toBeNull();
    expect(create).toHaveBeenCalledTimes(1);
    await act(async () => finish(walkIn));
    expect(screen.getByText(walkIn.id)).toBeTruthy();
  });
});

describe('front-desk booking (FR-BOOK-03)', () => {
  async function prepareBooking() {
    mockReferences();
    vi.spyOn(bookingAdminApi, 'searchCustomers').mockResolvedValue(page([customerAn]));
    const slots = vi
      .spyOn(bookingAdminApi, 'availableSlots')
      .mockResolvedValue({ items: [SLOT_9, SLOT_10] });
    render(<CounterBooking tenantId={TENANT} branchId={BRANCH} today={TODAY} />);
    await findCustomer('Nguyễn An');
    fireEvent.click(await screen.findByRole('button', { name: /Chọn khách Nguyễn An/ }));

    fireEvent.click(await screen.findByRole('checkbox', { name: /Massage thư giãn/ }));
    expect(screen.queryByText('Gói ngừng bán')).toBeNull();
    const staffSelect = screen.getByLabelText('KTV cho Massage thư giãn') as HTMLSelectElement;
    expect(Array.from(staffSelect.options).map((option) => option.text)).toEqual([
      'Để hệ thống chọn KTV',
      'KTV Lan',
      'KTV Điều động',
    ]);
    fireEvent.change(staffSelect, { target: { value: STAFF_LAN } });
    await waitFor(() =>
      expect(slots).toHaveBeenLastCalledWith(TENANT, BRANCH, TODAY, [
        { serviceId: MASSAGE, staffId: STAFF_LAN },
      ]),
    );
    fireEvent.click(await screen.findByRole('button', { name: '09:00' }));
    return { slots };
  }

  it('books once on double-click with the exact phone and an Idempotency-Key, then opens the appointment', async () => {
    await prepareBooking();
    const book = vi.spyOn(bookingAdminApi, 'book').mockResolvedValue(appointment());
    const submit = screen.getByRole('button', { name: /Đặt lịch cho khách/ });
    await act(async () => {
      fireEvent.click(submit);
      fireEvent.click(submit);
    });
    expect(book).toHaveBeenCalledTimes(1);
    expect(book).toHaveBeenCalledWith(
      BRANCH,
      {
        customerId: customerAn.id,
        customerPhone: '0901234567',
        date: TODAY,
        startAt: SLOT_9.startAt,
        items: [{ serviceId: MASSAGE, staffId: STAFF_LAN }],
      },
      expect.stringMatching(/.{8,}/),
    );
    await waitFor(() =>
      expect(location.pathname).toBe(`/booking/appointments/${appointment().id}`),
    );
    expect(location.search).toBe('?created=1');
  });

  it('keeps the form on 409 SLOT_TAKEN, reloads slots and uses a new key for a new slot', async () => {
    const { slots } = await prepareBooking();
    const book = vi
      .spyOn(bookingAdminApi, 'book')
      .mockRejectedValueOnce(new ApiError(503, 'DEPENDENCY_UNAVAILABLE', 'x'))
      .mockRejectedValueOnce(new ApiError(409, 'SLOT_TAKEN', 'Yêu cầu không thể thực hiện'))
      .mockResolvedValueOnce(appointment());
    fireEvent.change(screen.getByLabelText('Ghi chú (không bắt buộc)'), {
      target: { value: 'Khách muốn phòng yên tĩnh' },
    });
    const callsBefore = slots.mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: /Đặt lịch cho khách/ }));
    expect(await screen.findByText(/Lựa chọn của bạn vẫn được giữ/)).toBeTruthy();
    // 503: thử lại cùng nội dung → cùng Idempotency-Key.
    fireEvent.click(screen.getByRole('button', { name: /Đặt lịch cho khách/ }));
    expect(await screen.findByText(/Khung giờ vừa được đặt/)).toBeTruthy();
    expect(book.mock.calls[1][2]).toBe(book.mock.calls[0][2]);
    expect(book.mock.calls[1][1]).toMatchObject({ note: 'Khách muốn phòng yên tĩnh' });

    // Form giữ nguyên: khách, dịch vụ, ghi chú; giờ đã mất bị bỏ chọn và slot được tải lại.
    await waitFor(() => expect(slots.mock.calls.length).toBe(callsBefore + 1));
    expect(screen.getByRole('button', { name: 'Đổi khách' })).toBeTruthy();
    expect(
      (screen.getByRole('checkbox', { name: /Massage thư giãn/ }) as HTMLInputElement).checked,
    ).toBe(true);
    expect((screen.getByLabelText('Ghi chú (không bắt buộc)') as HTMLTextAreaElement).value).toBe(
      'Khách muốn phòng yên tĩnh',
    );
    expect(
      screen.getByRole('button', { name: /Đặt lịch cho khách/ }).hasAttribute('disabled'),
    ).toBe(true);

    fireEvent.click(await screen.findByRole('button', { name: '10:00' }));
    fireEvent.click(screen.getByRole('button', { name: /Đặt lịch cho khách/ }));
    await waitFor(() => expect(book).toHaveBeenCalledTimes(3));
    expect(book.mock.calls[2][1]).toMatchObject({ startAt: SLOT_10.startAt });
    expect(book.mock.calls[2][2]).not.toBe(book.mock.calls[1][2]);
  });

  it('retries an in-progress booking with the same slot and key even when it is already occupied', async () => {
    const { slots } = await prepareBooking();
    const book = vi
      .spyOn(bookingAdminApi, 'book')
      .mockRejectedValueOnce(new ApiError(409, 'REQUEST_IN_PROGRESS', ''))
      .mockResolvedValueOnce(appointment());
    const before = slots.mock.calls.length;
    slots.mockResolvedValue({ items: [] });
    const submit = screen.getByRole('button', { name: /Đặt lịch cho khách/ });
    fireEvent.click(submit);
    await screen.findByText(/Yêu cầu trước đó đang được xử lý/);
    fireEvent.click(submit);
    await waitFor(() =>
      expect(location.pathname).toBe(`/booking/appointments/${appointment().id}`),
    );
    expect(slots.mock.calls.length).toBe(before);
    expect(book.mock.calls[1]).toEqual(book.mock.calls[0]);
  });

  it('caps a visit at five different services', async () => {
    vi.spyOn(counterReferenceApi, 'services').mockResolvedValue(
      page(
        Array.from({ length: 6 }, (_, n) =>
          service({ id: `40000000-0000-4000-8000-00000000001${n}`, name: `Dịch vụ ${n + 1}` }),
        ),
      ),
    );
    vi.spyOn(counterReferenceApi, 'staff').mockResolvedValue(page([]));
    vi.spyOn(bookingAdminApi, 'availableSlots').mockResolvedValue({ items: [] });
    render(<CounterBooking tenantId={TENANT} branchId={BRANCH} today={TODAY} />);
    for (let n = 1; n <= 5; n++)
      fireEvent.click(await screen.findByRole('checkbox', { name: new RegExp(`Dịch vụ ${n}`) }));
    expect((screen.getByRole('checkbox', { name: /Dịch vụ 6/ }) as HTMLInputElement).disabled).toBe(
      true,
    );
    expect(screen.getByText('Đã chọn tối đa 5 dịch vụ cho một lượt hẹn.')).toBeTruthy();
    expect(await screen.findByText(/Không còn giờ trống/)).toBeTruthy();
  });
});
