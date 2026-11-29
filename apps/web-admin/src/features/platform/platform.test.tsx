import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { routes } from './routes';
import { staffAccount, useWrite } from './api';
import { http } from '../../lib/http';

vi.mock('../../lib/http', () => ({ http: vi.fn() }));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user: { role: 'SUPER_ADMIN' } }) }));
const mockedHttp = vi.mocked(http);
const tenant = {
  id: 'tenant-id',
  name: 'Spa cần duyệt',
  subdomain: 'new-spa',
  status: 'PENDING',
  reviewPending: true,
  legal: null,
  subscription: null,
};
const page = (items: unknown[]) => ({ items, page: 1, pageSize: 20, total: items.length });
beforeEach(() => {
  mockedHttp.mockReset();
  window.history.replaceState({}, '', '/');
});
afterEach(cleanup);
it('does not register a standalone administration audit page', () => {
  expect(routes.some((r) => r.path === '/platform/audit')).toBe(false);
  expect(routes.some((r) => r.path === '/platform/notices')).toBe(false);
});
function open(path: string, params = {}) {
  return render(routes.find((r) => r.path === path)!.render(params));
}

it('pending tenant has an explicit review link from the tenant list', async () => {
  mockedHttp.mockResolvedValue(page([tenant]));
  open('/platform/tenants');
  const review = await screen.findByRole('link', { name: 'Duyệt hồ sơ' });
  expect(review.getAttribute('href')).toBe('/platform/tenants/tenant-id');
});

it('owner account administration focuses on accounts without duplicate tenant review links', async () => {
  mockedHttp.mockResolvedValue(page([]));
  open('/platform/owners');
  expect(screen.getByRole('heading', { name: 'Tài khoản chủ spa' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Tạo tài khoản' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Duyệt hồ sơ đăng ký spa' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Spa mới chờ duyệt' })).toBeNull();
});

it('pending filter from the owner page is actually sent to the API', async () => {
  window.history.replaceState({}, '', '/platform/tenants?status=PENDING');
  mockedHttp.mockResolvedValue(page([]));
  open('/platform/tenants');
  await waitFor(() =>
    expect(mockedHttp).toHaveBeenCalledWith(expect.stringContaining('status=PENDING')),
  );
});

it('a pending spa has an explicit review link and is not labelled as legacy data', async () => {
  mockedHttp.mockResolvedValue({
    items: [
      {
        id: 'pending',
        name: 'Spa chờ duyệt',
        subdomain: 'pending',
        status: 'PENDING',
        reviewPending: true,
        legal: {},
        subscription: null,
      },
    ],
    page: 1,
    pageSize: 20,
    total: 1,
  });
  open('/platform/tenants');
  expect((await screen.findByRole('link', { name: 'Duyệt hồ sơ' })).getAttribute('href')).toBe(
    '/platform/tenants/pending',
  );
  expect(screen.getByText('Chờ cấp kỳ hạn')).toBeTruthy();
  expect(screen.queryByText('Dữ liệu cũ')).toBeNull();
});

it('staff profile permits four-place fractional commission rates', async () => {
  mockedHttp.mockResolvedValue(
    page([{ id: 'staff-id', email: 'staff@example.com', branchId: 'branch-id', isActive: true }]),
  );
  open('/platform/staff/:id', { id: 'staff-id' });
  const rate = (await screen.findByLabelText('Tỷ lệ hoa hồng (0 đến 1)')) as HTMLInputElement;
  fireEvent.change(rate, { target: { value: '0.1234' } });
  expect(rate.validity.valid).toBe(true);
  fireEvent.change(rate, { target: { value: '1.01' } });
  expect(rate.validity.valid).toBe(false);
});

it('staff detail resolves an account beyond the first 100 records', async () => {
  mockedHttp
    .mockResolvedValueOnce({ ...page([{ id: 'first' }]), pageSize: 100, total: 101 })
    .mockResolvedValueOnce({ ...page([{ id: 'last' }]), page: 2, pageSize: 100, total: 101 });
  expect((await staffAccount('last')).id).toBe('last');
  expect(mockedHttp).toHaveBeenLastCalledWith(
    '/identity/tenant/staff-accounts?page=2&pageSize=100',
  );
});

it('uncertain mutation retry reuses the key while a changed body starts a new attempt', async () => {
  mockedHttp.mockRejectedValueOnce(new Error('lost response')).mockResolvedValue({ ok: true });
  const { result } = renderHook(() => useWrite());
  await expect(
    result.current('admin/tenants/id/actions', 'POST', { action: 'approve' }),
  ).rejects.toThrow('lost response');
  await result.current('admin/tenants/id/actions', 'POST', { action: 'approve' });
  const keys = mockedHttp.mock.calls.map(
    (c) => (c[1]?.headers as Record<string, string>)['Idempotency-Key'],
  );
  expect(keys[0]).toBe(keys[1]);
  await result.current('admin/tenants/id/actions', 'POST', { action: 'reject' });
  expect(
    (mockedHttp.mock.calls[2][1]?.headers as Record<string, string>)['Idempotency-Key'],
  ).not.toBe(keys[0]);
});
