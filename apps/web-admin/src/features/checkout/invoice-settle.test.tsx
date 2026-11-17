import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/session';
import { checkoutApi, type Invoice, type Transaction } from './api';
import { InvoiceSettle } from './invoice-settle';

afterEach(() => cleanup());

const BRANCH = '20000000-0000-4000-8000-000000000001';
const unpaid: Invoice = {
  id: '70000000-0000-4000-8000-000000000004',
  tenantId: '10000000-0000-4000-8000-000000000001',
  branchId: BRANCH,
  appointmentId: '70000000-0000-4000-8000-000000000001',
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
const paid: Invoice = { ...unpaid, status: 'PAID', paidAt: '2026-11-16T03:00:00Z' };
const transaction: Transaction = {
  id: '70000000-0000-4000-8000-000000000005',
  invoiceId: unpaid.id,
  tenantId: unpaid.tenantId,
  branchId: BRANCH,
  purpose: 'INVOICE_SETTLEMENT',
  method: 'CASH',
  amount: 540000,
  status: 'SUCCESS',
  createdAt: '2026-11-16T03:00:00Z',
};
const confirm = () => screen.getByRole('button', { name: /Xác nhận đã thu/ });
const keyOf = (call: unknown[]) => call[3];

describe('cashier settlement screen', () => {
  it('shows the server-computed amounts and settles exactly once', async () => {
    vi.spyOn(checkoutApi, 'invoice').mockResolvedValue(unpaid);
    let resolve!: (value: Transaction) => void;
    const settle = vi
      .spyOn(checkoutApi, 'settle')
      .mockReturnValue(new Promise((done) => (resolve = done)));
    render(<InvoiceSettle branchId={BRANCH} invoiceId={unpaid.id} />);

    expect(await screen.findByText('Massage thư giãn')).toBeTruthy();
    expect(screen.getByText('Thuế (8%)')).toBeTruthy();
    expect(screen.getAllByText('540.000 đ').length).toBeGreaterThan(0);

    // Two clicks in the same tick, before React re-renders the disabled button.
    const button = confirm();
    act(() => {
      button.click();
      button.click();
    });
    expect(settle).toHaveBeenCalledTimes(1);
    expect(settle.mock.calls[0].slice(0, 3)).toEqual([BRANCH, unpaid.id, 'CASH']);
    expect(String(keyOf(settle.mock.calls[0])).length).toBeGreaterThanOrEqual(8);

    resolve(transaction);
    expect(await screen.findByText('Đã quyết toán')).toBeTruthy();
    expect(screen.getByText('Tiền mặt')).toBeTruthy();
    // Focus moves in an effect after the panel commits; wait for it instead of racing it.
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Thanh toán thành công'));
    expect(screen.queryByRole('button', { name: /Xác nhận đã thu/ })).toBeNull();
  });

  it('retries an outage with the same idempotency key', async () => {
    vi.spyOn(checkoutApi, 'invoice').mockResolvedValue(unpaid);
    const settle = vi
      .spyOn(checkoutApi, 'settle')
      .mockRejectedValueOnce(new ApiError(503, 'DEPENDENCY_UNAVAILABLE', 'Mất kết nối.'))
      .mockResolvedValueOnce({ ...transaction, method: 'CARD' });
    render(<InvoiceSettle branchId={BRANCH} invoiceId={unpaid.id} />);

    fireEvent.click(await screen.findByRole('radio', { name: /Thẻ ngân hàng/ }));
    fireEvent.click(confirm());
    expect(await screen.findByText('Chưa xác nhận được giao dịch')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Thử lại với cùng giao dịch' }));
    expect(await screen.findByText('Đã quyết toán')).toBeTruthy();
    expect(settle).toHaveBeenCalledTimes(2);
    expect(keyOf(settle.mock.calls[1])).toBe(keyOf(settle.mock.calls[0]));
    expect(settle.mock.calls[1][2]).toBe('CARD');
  });

  it('uses a new key when the cashier switches method after a failure', async () => {
    vi.spyOn(checkoutApi, 'invoice').mockResolvedValue(unpaid);
    const settle = vi
      .spyOn(checkoutApi, 'settle')
      .mockRejectedValueOnce(new ApiError(503, 'DEPENDENCY_UNAVAILABLE', 'Mất kết nối.'))
      .mockResolvedValueOnce({ ...transaction, method: 'CARD' });
    render(<InvoiceSettle branchId={BRANCH} invoiceId={unpaid.id} />);

    fireEvent.click(await screen.findByRole('button', { name: /Xác nhận đã thu/ }));
    await screen.findByText('Chưa xác nhận được giao dịch');
    fireEvent.click(screen.getByRole('radio', { name: /Thẻ ngân hàng/ }));
    expect(screen.queryByRole('button', { name: 'Thử lại với cùng giao dịch' })).toBeNull();
    fireEvent.click(confirm());

    await screen.findByText('Đã quyết toán');
    expect(settle.mock.calls[1][2]).toBe('CARD');
    expect(keyOf(settle.mock.calls[1])).not.toBe(keyOf(settle.mock.calls[0]));
  });

  it('reloads the invoice after a business rejection', async () => {
    const load = vi
      .spyOn(checkoutApi, 'invoice')
      .mockResolvedValueOnce(unpaid)
      .mockResolvedValueOnce(paid);
    vi.spyOn(checkoutApi, 'settle').mockRejectedValue(
      new ApiError(409, 'INVOICE_ALREADY_PAID', 'Hóa đơn đã được thanh toán'),
    );
    render(<InvoiceSettle branchId={BRANCH} invoiceId={unpaid.id} />);

    fireEvent.click(await screen.findByRole('button', { name: /Xác nhận đã thu/ }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/Đã thanh toán lúc 10:00 16\/11\/2026/)).toBeTruthy();
    expect(screen.getByText('Hóa đơn đã được thanh toán')).toBeTruthy();
  });

  it('still creates a key without crypto.randomUUID (plain-http LAN deployment)', async () => {
    Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      vi.spyOn(checkoutApi, 'invoice').mockResolvedValue(unpaid);
      const settle = vi.spyOn(checkoutApi, 'settle').mockResolvedValue(transaction);
      render(<InvoiceSettle branchId={BRANCH} invoiceId={unpaid.id} />);
      fireEvent.click(await screen.findByRole('button', { name: /Xác nhận đã thu/ }));
      await screen.findByText('Đã quyết toán');
      expect(keyOf(settle.mock.calls[0])).toMatch(/^[0-9a-f]{32}$/);
    } finally {
      delete (crypto as { randomUUID?: unknown }).randomUUID;
    }
  });

  it('clears the reload notice when the cashier submits again', async () => {
    vi.spyOn(checkoutApi, 'invoice').mockResolvedValue(unpaid);
    vi.spyOn(checkoutApi, 'settle')
      .mockRejectedValueOnce(new ApiError(422, 'INVOICE_CHANGED', 'Hóa đơn vừa thay đổi'))
      .mockResolvedValueOnce(transaction);
    render(<InvoiceSettle branchId={BRANCH} invoiceId={unpaid.id} />);
    fireEvent.click(await screen.findByRole('button', { name: /Xác nhận đã thu/ }));
    expect(await screen.findByText('Hóa đơn vừa thay đổi')).toBeTruthy();

    fireEvent.click(await screen.findByRole('button', { name: /Xác nhận đã thu/ }));
    await screen.findByText('Đã quyết toán');
    expect(screen.queryByText('Hóa đơn vừa thay đổi')).toBeNull();
  });

  it('shows a paid invoice read-only', async () => {
    vi.spyOn(checkoutApi, 'invoice').mockResolvedValue(paid);
    render(<InvoiceSettle branchId={BRANCH} invoiceId={paid.id} />);
    expect(await screen.findByText(/Đã thanh toán lúc/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Xác nhận đã thu/ })).toBeNull();
  });

  it('explains a load failure and lets the cashier retry', async () => {
    const load = vi
      .spyOn(checkoutApi, 'invoice')
      .mockRejectedValueOnce(new ApiError(404, 'NOT_FOUND', 'Không tìm thấy hóa đơn'))
      .mockResolvedValueOnce(unpaid);
    render(<InvoiceSettle branchId={BRANCH} invoiceId={unpaid.id} />);
    expect(await screen.findByText('Không tìm thấy hóa đơn')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
    expect(await screen.findByText('Massage thư giãn')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });
});
