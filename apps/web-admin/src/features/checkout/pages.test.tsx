import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { portal } from '../../lib/auth';
import { ApiError } from '../../lib/session';
import { checkoutApi, type EmailLog, type Invoice, type Page, type Transaction } from './api';
import { CheckoutHome } from './invoice-lookup';
import { MyInvoices } from './my-invoices';
import { NotificationLogs } from './notification-logs';
import { routes } from './routes';
import { Transactions } from './transactions';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  history.replaceState(null, '', '/');
});

const BRANCH = '20000000-0000-4000-8000-000000000001';
const APPOINTMENT = '70000000-0000-4000-8000-000000000001';
const invoice: Invoice = {
  id: '70000000-0000-4000-8000-000000000004',
  tenantId: '10000000-0000-4000-8000-000000000001',
  branchId: BRANCH,
  appointmentId: APPOINTMENT,
  customerId: '30000000-0000-4000-8000-000000000001',
  status: 'UNPAID',
  items: [
    {
      appointmentItemId: '70000000-0000-4000-8000-000000000002',
      serviceName: 'Massage thư giãn',
      quantity: 1,
      unitPrice: 500000,
      lineTotal: 500000,
    },
  ],
  subtotal: 500000,
  taxRate: 0.08,
  taxAmount: 40000,
  total: 540000,
  depositApplied: 0,
  amountDue: 540000,
  paidAt: null,
};
const page = <T,>(items: T[], total = items.length): Page<T> => ({
  items,
  page: 1,
  pageSize: 20,
  total,
});

describe('checkout routes', () => {
  it('registers only the customer invoice page on the customer portal', () => {
    if (portal !== 'CUSTOMER') return;
    expect(routes.map((route) => [route.path, route.roles])).toEqual([
      ['/checkout/invoices', ['CUSTOMER']],
    ]);
  });

  it('registers cashier pages for BM/RC and email logs for SA/TO/BM on the admin portal', () => {
    if (portal !== 'ADMIN') return;
    const byPath = Object.fromEntries(routes.map((route) => [route.path, route.roles]));
    expect(Object.keys(byPath)).toHaveLength(4);
    expect(byPath['/checkout']).toEqual(['BRANCH_MANAGER', 'RECEPTIONIST']);
    expect(byPath['/checkout/invoices/:invoiceId']).toEqual(['BRANCH_MANAGER', 'RECEPTIONIST']);
    expect(byPath['/checkout/transactions']).toEqual(['BRANCH_MANAGER', 'RECEPTIONIST']);
    expect(byPath['/checkout/notifications']).toEqual([
      'SUPER_ADMIN',
      'TENANT_OWNER',
      'BRANCH_MANAGER',
    ]);
  });
});

describe('cashier lookup', () => {
  it('waits for the invoice of a completed appointment, then opens it', async () => {
    vi.useFakeTimers();
    history.replaceState(null, '', `/checkout?appointmentId=${APPOINTMENT}`);
    const lookup = vi
      .spyOn(checkoutApi, 'invoicesByAppointment')
      .mockResolvedValueOnce(page([]))
      .mockResolvedValueOnce(page([invoice]));
    render(<CheckoutHome branchId={BRANCH} />);
    const entries = history.length;

    expect(screen.getByText(/Đang chờ hệ thống lập hóa đơn/)).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(lookup).toHaveBeenCalledWith(BRANCH, APPOINTMENT);
    expect(location.pathname).toBe(`/checkout/invoices/${invoice.id}`);
    // Replaced, not pushed: Back must not land on the auto-forwarding lookup again.
    expect(history.length).toBe(entries);
  });

  it('stops after 30 seconds and lets the cashier check again', async () => {
    vi.useFakeTimers();
    history.replaceState(null, '', `/checkout?appointmentId=${APPOINTMENT}`);
    const lookup = vi.spyOn(checkoutApi, 'invoicesByAppointment').mockResolvedValue(page([]));
    render(<CheckoutHome branchId={BRANCH} />);

    await act(() => vi.advanceTimersByTimeAsync(31000));
    expect(lookup).toHaveBeenCalledTimes(16);
    expect(screen.getByText(/Chưa có hóa đơn sau 30 giây/)).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra lại' }));
    });
    expect(lookup).toHaveBeenCalledTimes(17);
  });

  it('rejects a malformed appointment id without calling the API', async () => {
    const lookup = vi.spyOn(checkoutApi, 'invoicesByAppointment');
    vi.spyOn(checkoutApi, 'branchInvoices').mockResolvedValue(page([invoice]));
    render(<CheckoutHome branchId={BRANCH} />);

    expect(await screen.findByText('Massage thư giãn', { exact: false })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Mã lịch hẹn'), { target: { value: 'APPT-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tra cứu' }));
    expect(screen.getByText('Mã lịch hẹn không hợp lệ.')).toBeTruthy();
    expect(lookup).not.toHaveBeenCalled();
  });

  it('lists branch invoices with a link to settle them', async () => {
    vi.spyOn(checkoutApi, 'branchInvoices').mockResolvedValue(page([invoice]));
    render(<CheckoutHome branchId={BRANCH} />);
    const link = await screen.findByRole('link', { name: /Thu tiền/ });
    expect(link.getAttribute('href')).toBe(`/checkout/invoices/${invoice.id}`);
    expect(screen.getAllByText('540.000 đ').length).toBe(2);
  });
});

const transaction: Transaction = {
  id: '70000000-0000-4000-8000-000000000005',
  invoiceId: invoice.id,
  tenantId: invoice.tenantId,
  branchId: BRANCH,
  purpose: 'INVOICE_SETTLEMENT',
  method: 'CARD',
  amount: 540000,
  status: 'SUCCESS',
  createdAt: '2026-11-16T03:00:00Z',
};

describe('transactions', () => {
  it('loads today by default and validates the date range before querying', async () => {
    const load = vi.spyOn(checkoutApi, 'transactions').mockResolvedValue(page([transaction]));
    render(<Transactions branchId={BRANCH} today="2026-11-17" />);

    expect(await screen.findByText('Thẻ ngân hàng (POS)')).toBeTruthy();
    expect(load).toHaveBeenCalledWith(BRANCH, { from: '2026-11-17', to: '2026-11-17', page: 1 });

    fireEvent.change(screen.getByLabelText('Từ ngày'), { target: { value: '2026-11-20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Xem' }));
    expect(screen.getByText('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText('Từ ngày'), { target: { value: '2026-11-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Xem' }));
    await waitFor(() =>
      expect(load).toHaveBeenLastCalledWith(BRANCH, {
        from: '2026-11-01',
        to: '2026-11-17',
        page: 1,
      }),
    );
  });

  it('shows an empty state and a retryable error state', async () => {
    vi.spyOn(checkoutApi, 'transactions')
      .mockRejectedValueOnce(new ApiError(503, 'DEPENDENCY_UNAVAILABLE', 'Mất kết nối.'))
      .mockResolvedValueOnce(page([]));
    render(<Transactions branchId={BRANCH} today="2026-11-17" />);
    expect(await screen.findByText('Mất kết nối.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
    expect(await screen.findByText('Không có giao dịch trong khoảng ngày này.')).toBeTruthy();
  });

  it('pages through results', async () => {
    const load = vi.spyOn(checkoutApi, 'transactions').mockResolvedValue(page([transaction], 45));
    render(<Transactions branchId={BRANCH} today="2026-11-17" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Trang sau' }));
    await waitFor(() =>
      expect(load).toHaveBeenLastCalledWith(BRANCH, {
        from: '2026-11-17',
        to: '2026-11-17',
        page: 2,
      }),
    );
  });
});

const log = (overrides: Partial<EmailLog>): EmailLog => ({
  id: '76000000-0000-4000-8000-000000000001',
  tenantId: invoice.tenantId,
  appointmentId: APPOINTMENT,
  recipient: 'khach@example.com',
  template: 'appointment-confirmation',
  status: 'SENT',
  attempts: 1,
  lastError: null,
  createdAt: '2026-11-16T03:00:00Z',
  ...overrides,
});

describe('email logs', () => {
  it('shows recipients, templates and failures, including guests without email', async () => {
    vi.spyOn(checkoutApi, 'notificationLogs').mockResolvedValue(
      page([
        log({}),
        log({
          id: '76000000-0000-4000-8000-000000000002',
          recipient: null,
          status: 'SKIPPED',
          lastError: 'NO_RECIPIENT',
          template: 'appointment-reminder-24h',
        }),
        log({
          id: '76000000-0000-4000-8000-000000000003',
          status: 'FAILED',
          lastError: 'ETIMEDOUT',
        }),
      ]),
    );
    render(<NotificationLogs />);
    expect(await screen.findByText('Không có email')).toBeTruthy();
    expect(screen.getByText('Nhắc lịch trước 24 giờ')).toBeTruthy();
    expect(screen.getByText('Gửi lỗi')).toBeTruthy();
    expect(screen.getByText('ETIMEDOUT')).toBeTruthy();
  });

  it('filters by appointment and explains a 403', async () => {
    const load = vi
      .spyOn(checkoutApi, 'notificationLogs')
      .mockResolvedValueOnce(page([]))
      .mockRejectedValueOnce(new ApiError(403, 'FORBIDDEN', 'Forbidden'));
    render(<NotificationLogs />);
    expect(await screen.findByText('Chưa có email nào.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Lọc theo mã lịch hẹn'), {
      target: { value: APPOINTMENT },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lọc' }));
    expect(await screen.findByText(/không có quyền/)).toBeTruthy();
    expect(load).toHaveBeenLastCalledWith({ appointmentId: APPOINTMENT, page: 1 });
  });
});

describe('customer invoices', () => {
  it('lists invoices and expands the line items on demand', async () => {
    vi.spyOn(checkoutApi, 'myInvoices').mockResolvedValue(
      page([{ ...invoice, status: 'PAID', paidAt: '2026-11-16T03:00:00Z' }]),
    );
    render(<MyInvoices />);
    expect(await screen.findByText('Đã thanh toán')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();

    const toggle = screen.getByRole('button', { name: 'Xem chi tiết' });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('table')).toBeTruthy();
    expect(screen.getByText('Thuế (8%)')).toBeTruthy();
  });

  it('shows an empty state', async () => {
    vi.spyOn(checkoutApi, 'myInvoices').mockResolvedValue(page([]));
    render(<MyInvoices />);
    expect(await screen.findByText('Bạn chưa có hóa đơn nào.')).toBeTruthy();
  });
});
