import type { ReactNode } from 'react';
import { Badge } from '../../components/ui/badge';
import { cn } from '../../lib/utils';
import type { Invoice } from './api';
import { formatTaxRate, formatVnd, invoiceStatusLabels } from './format';

export function InvoiceStatusBadge({ status }: { status: Invoice['status'] }) {
  return (
    <Badge className={status === 'PAID' ? '' : 'bg-accent/60 text-foreground'}>
      {invoiceStatusLabels[status]}
    </Badge>
  );
}

/** Line items exactly as the payment service snapshot them (RC-03 / CU-W05 table). */
export function InvoiceLines({ invoice }: { invoice: Invoice }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[480px] text-left text-sm">
        <thead>
          <tr className="bg-muted/60 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <th scope="col" className="rounded-l-lg px-3 py-3 text-center">
              STT
            </th>
            <th scope="col" className="px-3 py-3">
              Dịch vụ
            </th>
            <th scope="col" className="px-3 py-3 text-center">
              SL
            </th>
            <th scope="col" className="px-3 py-3 text-right">
              Đơn giá
            </th>
            <th scope="col" className="rounded-r-lg px-3 py-3 text-right">
              Thành tiền
            </th>
          </tr>
        </thead>
        <tbody>
          {invoice.items.map((item, index) => (
            <tr key={item.appointmentItemId} className="border-b border-border/60 last:border-0">
              <td className="px-3 py-4 text-center text-muted-foreground">
                {String(index + 1).padStart(2, '0')}
              </td>
              <td className="px-3 py-4 font-medium">{item.serviceName}</td>
              <td className="px-3 py-4 text-center">{item.quantity}</td>
              <td className="px-3 py-4 text-right text-muted-foreground">
                {formatVnd(item.unitPrice)}
              </td>
              <td className="px-3 py-4 text-right font-semibold text-primary">
                {formatVnd(item.lineTotal)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Row({ label, value, strong }: { label: ReactNode; value: string; strong?: boolean }) {
  return (
    <div className={cn('flex items-center justify-between gap-4', strong && 'font-semibold')}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

export function InvoiceTotals({ invoice }: { invoice: Invoice }) {
  return (
    <dl className="space-y-3 text-sm">
      <Row label="Tạm tính dịch vụ" value={formatVnd(invoice.subtotal)} />
      <Row
        label={`Thuế (${formatTaxRate(invoice.taxRate)})`}
        value={formatVnd(invoice.taxAmount)}
      />
      {invoice.depositApplied > 0 && (
        <Row label="Đã thu cọc" value={`−${formatVnd(invoice.depositApplied)}`} />
      )}
      <Row label="Tổng cộng" value={formatVnd(invoice.total)} strong />
    </dl>
  );
}

/** The prominent "còn lại phải thu" block from RC-03 Màn 5. */
export function AmountDue({ amount, label }: { amount: number; label: string }) {
  return (
    <div className="flex flex-col items-center gap-1 rounded-[12px] bg-primary px-5 py-5 text-center text-primary-foreground">
      <span className="text-xs font-medium uppercase tracking-wider opacity-80">{label}</span>
      <span className="font-heading text-[40px] font-semibold leading-[48px] tracking-tight">
        {formatVnd(amount)}
      </span>
    </div>
  );
}
