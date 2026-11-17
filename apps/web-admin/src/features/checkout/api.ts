import type { components as PaymentSchemas } from '@spa/contracts/payment';
import type { components as NotificationSchemas } from '@spa/contracts/notification';
import { http } from '../../lib/http';

export type Invoice = PaymentSchemas['schemas']['Invoice'];
export type Transaction = PaymentSchemas['schemas']['Transaction'];
export type PaymentMethod = PaymentSchemas['schemas']['PaymentInput']['method'];
/** recipient is null for SKIPPED requests without an email (contract PR #49). */
export type EmailLog = Omit<NotificationSchemas['schemas']['Notification'], 'recipient'> & {
  recipient: string | null;
};
export interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

export const PAGE_SIZE = 20;

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params))
    if (value !== undefined && value !== '') search.set(key, String(value));
  return search.toString();
}

const branch = (branchId: string) => `/payment/branches/${encodeURIComponent(branchId)}`;

export const checkoutApi = {
  invoicesByAppointment: (branchId: string, appointmentId: string) =>
    http<Page<Invoice>>(`${branch(branchId)}/invoices?${query({ appointmentId })}`),
  branchInvoices: (branchId: string, page: number) =>
    http<Page<Invoice>>(`${branch(branchId)}/invoices?${query({ page, pageSize: PAGE_SIZE })}`),
  invoice: (branchId: string, invoiceId: string) =>
    http<Invoice>(`${branch(branchId)}/invoices/${encodeURIComponent(invoiceId)}`),
  /** The server computes the amount; the body only carries the method (thu đủ một lần). */
  settle: (branchId: string, invoiceId: string, method: PaymentMethod, key: string) =>
    http<Transaction>(`${branch(branchId)}/invoices/${encodeURIComponent(invoiceId)}/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({ method }),
    }),
  transactions: (branchId: string, filter: { from: string; to: string; page: number }) =>
    http<Page<Transaction>>(
      `${branch(branchId)}/transactions?${query({ ...filter, pageSize: PAGE_SIZE })}`,
    ),
  myInvoices: (page: number) =>
    http<Page<Invoice>>(`/payment/me/invoices?${query({ page, pageSize: PAGE_SIZE })}`),
  notificationLogs: (filter: { appointmentId?: string; page: number }) =>
    http<Page<EmailLog>>(`/notification/logs?${query({ ...filter, pageSize: PAGE_SIZE })}`),
};
