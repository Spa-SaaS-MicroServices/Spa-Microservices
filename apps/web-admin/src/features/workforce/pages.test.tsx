import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssignedAppointmentItem } from '../booking/api';
import { http } from '../../lib/http';
import { matchRoute } from '../../lib/routes';
import { ApiError } from '../../lib/session';
import type { Branch, Commission, Staff } from './api';
import { CommissionsPage, MyCommissions } from './commissions';
import { localClock, today, utcTime, weekOf } from './format';
import { workforceMock } from './mock-data';
import { MySchedule } from './my-schedule';
import { ShiftsPage } from './shifts';
import { StaffPage } from './staff';

vi.mock('../../lib/http', () => ({ http: vi.fn() }));
const request = vi.mocked(http);
const staff = workforceMock.staff[0];
const shift = workforceMock.shifts[0];
const original = workforceMock.commissions[0];
const home = staff.branchId;
const host = shift.branchId;
const tenant = staff.tenantId;
const homeBranch = {
  id: home,
  name: 'Chi nhánh Hải Châu',
  isActive: true,
} satisfies Partial<Branch>;
const hostBranch = {
  id: host,
  name: 'Chi nhánh Sơn Trà',
  isActive: true,
} satisfies Partial<Branch>;
const service = { id: staff.serviceIds[0], name: 'Massage thư giãn' };
const page = <T,>(items: T[], page = 1, pageSize = 100, total = items.length) => ({
  items,
  page,
  pageSize,
  total,
});
const branches = page([homeBranch, hostBranch]);
const date = shift.date;
const now = new Date('2026-11-30T18:00:00Z');
const branchLedger = `/workforce/branches/${host}/commissions`;
const adjust = `${branchLedger}/${original.id}/adjustments`;
const reduction: Commission = {
  ...original,
  id: '62000000-0000-4000-8000-000000000001',
  amount: -10_000,
  isAdjustment: true,
  originalId: original.id,
  note: 'Điều chỉnh đã duyệt',
};
const reversal: Commission = {
  ...reduction,
  id: '62000000-0000-4000-8000-000000000002',
  amount: 10_000,
  reversesRecordId: reduction.id,
  note: 'Hoàn lại khoản giảm',
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  request.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function latest(path: string) {
  const call = request.mock.calls.filter(([url]) => url === path).at(-1);
  expect(call).toBeDefined();
  return call?.[1];
}

describe('Workforce routes and dates', () => {
  it('registers manager routes and STAFF-only personal routes in the admin registry', () => {
    for (const path of ['/workforce/staff', '/workforce/shifts', '/workforce/commissions']) {
      expect(matchRoute(path)?.route.roles).toEqual(['TENANT_OWNER', 'BRANCH_MANAGER']);
    }
    for (const path of ['/my-schedule', '/my-commissions']) {
      const route = matchRoute(path)?.route;
      expect(route?.roles).toEqual(['STAFF']);
      expect(route?.public).toBeUndefined();
    }
  });

  it('uses the Vietnam date and pay month at the UTC boundary and preserves existing shift precision', () => {
    expect(today(now)).toBe('2026-12-01');
    expect(weekOf(today(now))).toEqual({ from: '2026-11-30', to: '2026-12-06' });
    const precise = '2026-11-30T02:04:37.123Z';
    expect(utcTime(date, localClock(precise))).toBe(precise);
  });
});

describe('Manager Workforce pages', () => {
  it('creates a profile for a seeded account, saves a zero rate and scopes BM to the home branch', async () => {
    let profile: Staff | undefined;
    request.mockImplementation(async (path, options) => {
      if (path.startsWith('/catalog/branches?')) return branches;
      if (path.startsWith(`/catalog/public/tenants/${tenant}/services?`)) return page([service]);
      if (path === `/workforce/staff?branchId=${home}&page=1`)
        return page(profile ? [profile] : []);
      if (path === '/workforce/staff' && options?.method === 'POST') {
        profile = { ...staff, ...JSON.parse(String(options.body)) };
        return profile;
      }
      if (path === `/workforce/staff/${staff.id}/active` && options?.method === 'PATCH') {
        profile = { ...profile!, isActive: false };
        return profile;
      }
      throw new Error(`Unexpected request ${path}`);
    });
    render(<StaffPage home={home} tenantId={tenant} />);
    fireEvent.click(screen.getByRole('button', { name: 'Thêm hồ sơ' }));
    const branch = screen.getByLabelText<HTMLSelectElement>('Chi nhánh gốc');
    expect(branch.disabled).toBe(true);
    expect(branch.value).toBe(home);
    fireEvent.change(screen.getByLabelText('Mã tài khoản KTV'), {
      target: { value: staff.userId },
    });
    fireEvent.change(screen.getByLabelText('Họ tên'), { target: { value: staff.fullName } });
    fireEvent.change(screen.getByLabelText('Số điện thoại'), { target: { value: '090 000 0001' } });
    fireEvent.change(screen.getByLabelText('Hoa hồng nhân viên (%)'), { target: { value: '0' } });
    fireEvent.click(await screen.findByLabelText(service.name));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu hồ sơ' }));
    expect(await screen.findByText(/Hoa hồng 0%/)).toBeTruthy();
    expect(JSON.parse(String(latest('/workforce/staff')?.body))).toEqual({
      userId: staff.userId,
      branchId: home,
      fullName: staff.fullName,
      phone: staff.phone,
      serviceIds: [service.id],
      commissionRate: 0,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ngừng hoạt động' }));
    expect(await screen.findByText('Đã cập nhật trạng thái nhân viên.')).toBeTruthy();
    expect(JSON.parse(String(latest(`/workforce/staff/${staff.id}/active`)?.body))).toEqual({
      isActive: false,
    });
  });

  it('shows dispatch, posts Vietnam times, and distinguishes overlap from a published conflict', async () => {
    let attempts = 0;
    request.mockImplementation(async (path) => {
      if (path.startsWith('/catalog/branches?')) return page([homeBranch]);
      if (path.startsWith(`/catalog/public/tenants/${tenant}/branches?`)) return branches;
      if (path.startsWith('/workforce/staff?')) return page([staff]);
      if (path.startsWith('/workforce/work-shifts?')) return page([shift]);
      if (path.startsWith(`/workforce/branches/${home}/planning-days?`)) return page([]);
      if (path === `/workforce/work-shifts/${shift.id}`) {
        if (attempts++ === 0) throw new ApiError(409, 'SHIFT_OVERLAP', '');
        throw new ApiError(409, 'PLANNING_DAY_PUBLISHED', '');
      }
      throw new Error(`Unexpected request ${path}`);
    });
    render(<ShiftsPage tenantId={tenant} home={home} />);
    expect(await screen.findByText('Điều động')).toBeTruthy();
    expect(
      screen.getByText(/Chi nhánh gốc Chi nhánh Hải Châu · Nơi làm việc Chi nhánh Sơn Trà/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sửa ca' }));
    fireEvent.change(screen.getByLabelText('Bắt đầu (giờ VN)'), { target: { value: '10:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu ca' }));
    expect(await screen.findByText(/Ca làm trùng/)).toBeTruthy();
    const path = `/workforce/work-shifts/${shift.id}`;
    expect(JSON.parse(String(latest(path)?.body))).toEqual({
      staffId: staff.id,
      branchId: host,
      date,
      startAt: '2026-11-30T03:00:00.000Z',
      endAt: '2026-11-30T11:00:00.000Z',
    });
    fireEvent.change(screen.getByLabelText('Bắt đầu (giờ VN)'), { target: { value: '11:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu ca' }));
    expect(await screen.findByText(/Lịch đã công bố\. Ca/)).toBeTruthy();
    const branch = screen.getByLabelText<HTMLSelectElement>('Chi nhánh công bố lịch');
    expect(branch.disabled).toBe(true);
    expect(branch.value).toBe(home);
  });

  it('publishes an explicitly confirmed day and locks known published shifts', async () => {
    let published = false;
    const path = `/workforce/branches/${host}/planning-days`;
    request.mockImplementation(async (url, options) => {
      if (url.startsWith('/catalog/branches?')) return branches;
      if (url.startsWith('/workforce/staff?')) return page([staff]);
      if (url.startsWith('/workforce/work-shifts?')) return page([shift]);
      if (url.startsWith('/workforce/branches/') && url.includes('/planning-days?')) {
        return page(published ? workforceMock.publishedDays : []);
      }
      if (url === path && options?.method === 'POST') {
        published = true;
        return workforceMock.publishedDays[0];
      }
      throw new Error(`Unexpected request ${url}`);
    });
    render(<ShiftsPage tenantId={tenant} />);
    const select = await screen.findByLabelText('Chi nhánh công bố lịch');
    await within(select).findByRole('option', { name: hostBranch.name });
    fireEvent.change(select, { target: { value: host } });
    const publish = await screen.findByRole<HTMLButtonElement>('button', { name: 'Công bố lịch' });
    expect(publish.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/Xác nhận chốt lịch/));
    fireEvent.click(publish);
    expect(await screen.findByText('Ngày này đã được công bố.')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Sửa ca' }).disabled).toBe(true);
    expect(JSON.parse(String(latest(path)?.body))).toEqual({ date });
  });

  it('adds reduction and reversal rows, shows the applied source and preserves the original', async () => {
    const rows: Commission[] = [original];
    request.mockImplementation(async (path, options) => {
      if (path.startsWith('/catalog/branches?')) return branches;
      if (path.startsWith('/workforce/staff?')) return page([staff]);
      if (path.startsWith(`${branchLedger}?`)) return page([...rows]);
      if (path === adjust) {
        rows.push(reduction);
        return reduction;
      }
      if (path === `${branchLedger}/${reduction.id}/reversal` && options?.method === 'POST') {
        rows.push(reversal);
        return reversal;
      }
      throw new Error(`Unexpected request ${path}`);
    });
    render(<CommissionsPage home={host} />);
    await screen.findByText(/10% · Tỷ lệ nhân viên/);
    fireEvent.click(screen.getByRole('button', { name: 'Điều chỉnh giảm' }));
    fireEvent.change(screen.getByLabelText('Số tiền giảm (₫)'), { target: { value: '10000' } });
    fireEvent.change(screen.getByLabelText('Lý do'), {
      target: { value: ' Điều chỉnh đã duyệt ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Hoàn điều chỉnh' }));
    fireEvent.change(screen.getByLabelText('Lý do'), { target: { value: 'Hoàn lại khoản giảm' } });
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
    expect(await screen.findByText('Đã hoàn điều chỉnh')).toBeTruthy();
    expect(screen.getByText('50.000 ₫')).toBeTruthy();
    expect(screen.getByText('-10.000 ₫')).toBeTruthy();
    expect(screen.getByText('10.000 ₫')).toBeTruthy();
    expect(JSON.parse(String(latest(adjust)?.body))).toEqual({
      reduceBy: 10_000,
      reason: 'Điều chỉnh đã duyệt',
    });
  });
});

describe('STAFF Workforce pages', () => {
  const item: AssignedAppointmentItem = {
    id: original.appointmentItemId,
    serviceId: service.id,
    serviceName: service.name,
    staffId: staff.id,
    staffName: staff.fullName,
    resourceIds: [],
    unitPrice: 500_000,
    startAt: shift.startAt,
    endAt: shift.endAt,
    status: 'PENDING',
    appointmentId: '77000000-0000-4000-8000-000000000001',
    appointmentCode: 'APT-002',
    branchId: host,
    customerName: 'Khách B',
    appointmentStatus: 'IN_PROGRESS',
  };

  it('loads independent own schedule sections and retries the real Booking PATCH with the same key', async () => {
    let failure = true;
    let status = item.status;
    const patch = `/booking/me/appointment-items/${item.id}/status`;
    request.mockImplementation(async (path, options) => {
      if (path.startsWith('/catalog/public/')) return branches;
      if (path.startsWith('/workforce/me/work-shifts?')) return page([shift]);
      if (path.startsWith('/booking/me/appointment-items?'))
        return page([
          { ...item, status },
          {
            ...item,
            id: '71000000-0000-4000-8000-000000000002',
            serviceName: 'Đã hủy',
            status: 'CANCELLED',
          },
        ]);
      if (path === patch && options?.method === 'PATCH') {
        if (failure) {
          failure = false;
          throw new ApiError(503, 'DEPENDENCY_UNAVAILABLE', 'Booking tạm gián đoạn.');
        }
        status = JSON.parse(String(options.body)).status;
        return {};
      }
      throw new Error(`Unexpected request ${path}`);
    });
    render(<MySchedule tenantId={tenant} home={home} />);
    expect(await screen.findByText('Điều động')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Bắt đầu dịch vụ' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu dịch vụ' }));
    expect(await screen.findByText('Booking tạm gián đoạn.')).toBeTruthy();
    const first = latest(patch);
    expect(JSON.parse(String(first?.body))).toEqual({ status: 'IN_PROGRESS' });
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu dịch vụ' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Hoàn tất dịch vụ' }));
    expect(await screen.findByText('Đã hoàn tất dịch vụ.')).toBeTruthy();
    const calls = request.mock.calls.filter(([path]) => path === patch).map(([, config]) => config);
    expect(calls[1]).toEqual(first);
    expect(JSON.parse(String(calls[2]?.body))).toEqual({ status: 'DONE' });
    expect(new Headers(calls[2]?.headers).get('Idempotency-Key')).not.toBe(
      new Headers(first?.headers).get('Idempotency-Key'),
    );
    for (const [path] of request.mock.calls.filter(
      ([url]) => url.includes('/me/') && url.includes('?'),
    )) {
      const params = new URL(path, 'http://example.test').searchParams;
      expect(
        [...params.keys()].every((key) => ['from', 'to', 'page', 'pageSize'].includes(key)),
      ).toBe(true);
    }
  });

  it('keeps own shifts visible when Booking is forbidden and retries the independent list', async () => {
    let read = 0;
    request.mockImplementation(async (path) => {
      if (path.startsWith('/catalog/public/')) return branches;
      if (path.startsWith('/workforce/me/work-shifts?')) return page([shift]);
      if (path.startsWith('/booking/me/appointment-items?')) {
        if (!read++) throw new ApiError(403, 'FORBIDDEN', 'Forbidden');
        return page([]);
      }
      throw new Error(`Unexpected request ${path}`);
    });
    render(<MySchedule tenantId={tenant} home={home} />);
    expect(await screen.findByText('Bạn không có quyền thực hiện thao tác này.')).toBeTruthy();
    expect(screen.getByText('Điều động')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
    expect(await screen.findByText(/chưa được phân công/)).toBeTruthy();
  });

  it('totals all scoped commission pages for the Vietnam month without showing placeholders or actions', async () => {
    let resolveNext!: (value: ReturnType<typeof page<Commission>>) => void;
    request.mockImplementation(async (path) => {
      if (path.startsWith('/catalog/public/')) return branches;
      if (path === '/workforce/me/commissions?payPeriod=2026-12&page=1&pageSize=100')
        return page([original], 1, 1, 2);
      if (path === '/workforce/me/commissions?payPeriod=2026-12&page=2&pageSize=1') {
        return new Promise((resolve) => {
          resolveNext = resolve;
        });
      }
      throw new Error(`Unexpected request ${path}`);
    });
    render(<MyCommissions tenantId={tenant} />);
    await waitFor(() => expect(resolveNext).toBeDefined());
    expect(screen.queryByText('Hoa hồng thực nhận')).toBeNull();
    await act(async () => resolveNext(page([reduction], 2, 1, 2)));
    expect(
      within(screen.getByText('Hoa hồng thực nhận').parentElement!).getByText('40.000 ₫'),
    ).toBeTruthy();
    expect(
      within(screen.getByText('Điều chỉnh ròng').parentElement!).getByText('-10.000 ₫'),
    ).toBeTruthy();
    expect(screen.getByText('Hoa hồng gốc')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Điều chỉnh giảm' })).toBeNull();
  });
});
