import { beforeEach, describe, expect, it, vi } from 'vitest';

const http = vi.fn();
vi.mock('../../lib/http', () => ({ http: (...args: unknown[]) => http(...args) }));

const { checkoutApi } = await import('./api');
const BRANCH = '20000000-0000-4000-8000-000000000001';
const INVOICE = '70000000-0000-4000-8000-000000000004';

beforeEach(() => {
  http.mockReset();
  http.mockResolvedValue({});
});

describe('checkout API adapter', () => {
  it('looks up the invoice of an appointment within the branch', async () => {
    await checkoutApi.invoicesByAppointment(BRANCH, '70000000-0000-4000-8000-000000000001');
    expect(http).toHaveBeenCalledWith(
      `/payment/branches/${BRANCH}/invoices?appointmentId=70000000-0000-4000-8000-000000000001`,
    );
  });

  it('settles with only the method in the body and the idempotency key header', async () => {
    await checkoutApi.settle(BRANCH, INVOICE, 'CARD', 'key-12345678');
    expect(http).toHaveBeenCalledWith(`/payment/branches/${BRANCH}/invoices/${INVOICE}/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-12345678' },
      body: JSON.stringify({ method: 'CARD' }),
    });
  });

  it('pages branch transactions by business date range', async () => {
    await checkoutApi.transactions(BRANCH, { from: '2026-11-01', to: '2026-11-17', page: 2 });
    expect(http).toHaveBeenCalledWith(
      `/payment/branches/${BRANCH}/transactions?from=2026-11-01&to=2026-11-17&page=2&pageSize=20`,
    );
  });

  it('reads customer invoices and notification logs with optional filters', async () => {
    await checkoutApi.myInvoices(1);
    await checkoutApi.notificationLogs({ page: 1 });
    await checkoutApi.notificationLogs({ appointmentId: INVOICE, page: 3 });
    expect(http.mock.calls.map((call) => call[0])).toEqual([
      '/payment/me/invoices?page=1&pageSize=20',
      '/notification/logs?page=1&pageSize=20',
      `/notification/logs?appointmentId=${INVOICE}&page=3&pageSize=20`,
    ]);
  });
});
