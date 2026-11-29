import { useState } from 'react';
import { ChevronDown, ReceiptText } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader } from '../../components/ui/card';
import { checkoutApi, type Invoice } from './api';
import { formatDateTime, formatVnd } from './format';
import { InvoiceLines, InvoiceStatusBadge, InvoiceTotals } from './invoice-view';
import { EmptyState, ListError, ListLoading, Pager } from './pager';
import { useLoad } from './use-load';

/** `/checkout/invoices` on the customer portal (CU-W05 Màn 3, P0 subset). */
export function MyInvoices() {
  const [page, setPage] = useState(1);
  const { state, reload } = useLoad(() => checkoutApi.myInvoices(page), String(page));
  let body;
  if (state.status === 'loading') body = <ListLoading label="Đang tải hóa đơn…" />;
  else if (state.status === 'error') body = <ListError error={state.error} onRetry={reload} />;
  else if (state.data.items.length === 0) body = <EmptyState>Bạn chưa có hóa đơn nào.</EmptyState>;
  else
    body = (
      <>
        <ul className="space-y-4">
          {state.data.items.map((invoice) => (
            <li key={invoice.id}>
              <InvoiceCard invoice={invoice} />
            </li>
          ))}
        </ul>
        <Pager
          page={state.data.page}
          pageSize={state.data.pageSize}
          total={state.data.total}
          onPage={setPage}
        />
      </>
    );
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <header className="space-y-1">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">Hóa đơn của tôi</h1>
        <p className="text-sm text-muted-foreground">
          Hóa đơn các dịch vụ bạn đã sử dụng tại các spa trên SpaSaaS.
        </p>
      </header>
      {body}
    </div>
  );
}

function InvoiceCard({ invoice }: { invoice: Invoice }) {
  const [open, setOpen] = useState(false);
  const detailId = `invoice-${invoice.id}`;
  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-full bg-secondary text-primary">
            <ReceiptText className="size-5" aria-hidden />
          </span>
          <div>
            <p className="font-semibold">
              {invoice.items.map((item) => item.serviceName).join(', ')}
            </p>
            <p className="text-xs text-muted-foreground">
              {invoice.status === 'PAID'
                ? `Thanh toán lúc ${formatDateTime(invoice.paidAt)}`
                : 'Thanh toán tại quầy khi hoàn tất dịch vụ'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3 sm:flex-col sm:items-end sm:gap-1">
          <span className="font-heading text-lg font-semibold text-primary">
            {formatVnd(invoice.total)}
          </span>
          <InvoiceStatusBadge status={invoice.status} />
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={open}
          aria-controls={detailId}
          onClick={() => setOpen((value) => !value)}
        >
          Xem chi tiết
          <ChevronDown
            className={open ? 'rotate-180 transition-transform' : 'transition-transform'}
          />
        </Button>
        {open && (
          <div id={detailId} className="space-y-4">
            <InvoiceLines invoice={invoice} />
            <InvoiceTotals invoice={invoice} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
