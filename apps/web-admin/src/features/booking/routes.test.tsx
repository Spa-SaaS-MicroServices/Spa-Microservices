import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import * as auth from '../../lib/auth';
import { http } from '../../lib/http';
import { APPOINTMENT, appointment, BRANCH, item, page, TENANT } from './test-fixtures';

vi.mock('../../lib/http', () => ({ http: vi.fn() }));

type User = NonNullable<ReturnType<typeof auth.useAuth>['user']>;
const receptionist: User = {
  id: '90000000-0000-4000-8000-000000000004',
  email: 'counter@example.test',
  role: 'RECEPTIONIST',
  tenantId: TENANT,
  branchId: BRANCH,
  customerId: null,
  tokenVersion: 1,
};

afterEach(() => {
  cleanup();
  vi.mocked(http).mockReset();
  history.replaceState(null, '', '/');
});

it('clears the customer search when the signed-in receptionist changes on the same route', async () => {
  history.replaceState(null, '', '/booking/new');
  const session = vi.spyOn(auth, 'useAuth');
  session.mockReturnValue({ user: receptionist, loading: false, error: '' });
  vi.mocked(http).mockResolvedValue(page([]));
  const view = render(<App />);
  const label = 'Tên hoặc số điện thoại khách';
  fireEvent.change(await screen.findByLabelText(label), { target: { value: 'Nguyễn An' } });

  session.mockReturnValue({
    user: { ...receptionist, id: '90000000-0000-4000-8000-000000000009' },
    loading: false,
    error: '',
  });
  view.rerender(<App />);
  expect((screen.getByLabelText(label) as HTMLInputElement).value).toBe('');
});

it.each([
  ['STAFF', '/booking/calendar'],
  ['TENANT_OWNER', '/booking/appointments/' + APPOINTMENT],
  ['BRANCH_MANAGER', '/booking/new'],
] as const)('denies %s access to %s before loading booking data', async (role, path) => {
  history.replaceState(null, '', path);
  vi.spyOn(auth, 'useAuth').mockReturnValue({
    user: { ...receptionist, role },
    loading: false,
    error: '',
  });
  render(<App />);
  expect(await screen.findByText('Không có quyền truy cập')).toBeTruthy();
  expect(http).not.toHaveBeenCalled();
});

it('hands the completed appointment to the cashier through the actual route registry', async () => {
  history.replaceState(null, '', `/booking/appointments/${APPOINTMENT}?branchId=ignored`);
  vi.spyOn(auth, 'useAuth').mockReturnValue({ user: receptionist, loading: false, error: '' });
  const current = appointment({ status: 'IN_PROGRESS', items: [item({ status: 'DONE' })] });
  const detail = `/booking/branches/${BRANCH}/appointments/${APPOINTMENT}`;
  const invoices = `/payment/branches/${BRANCH}/invoices?appointmentId=${APPOINTMENT}`;
  vi.mocked(http).mockImplementation(async (path) => {
    if (path === detail) return current;
    if (path.startsWith(detail + '/history')) return page([]);
    if (path === detail + '/check-out')
      return {
        appointment: { ...current, status: 'COMPLETED' },
        invoiceStatus: 'PROCESSING',
        pollUrl: '/api' + invoices,
      };
    if (path === invoices) return page([]);
    throw new Error('Unexpected API call: ' + path);
  });
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'Hoàn tất và chuyển thu ngân' }));
  expect(await screen.findByRole('heading', { name: 'Thu ngân' })).toBeTruthy();
  expect(location.pathname + location.search).toBe('/checkout?appointmentId=' + APPOINTMENT);
  expect(http).toHaveBeenCalledWith(invoices);
});
