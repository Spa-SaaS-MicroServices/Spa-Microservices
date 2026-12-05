import { useEffect, useState, type FormEvent } from 'react';
import { CircleAlert, Hourglass, ReceiptText, RotateCw, Search } from 'lucide-react';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { checkoutApi } from './api';
import { formatVnd, isUuid } from './format';
import { InvoiceStatusBadge } from './invoice-view';
import { EmptyState, ListError, ListLoading, Pager, tableHeadClass } from './pager';
import { pollInvoice, type PollResult } from './poll-invoice';
import { errorMessage, useLoad } from './use-load';

const readAppointmentId = () => new URLSearchParams(location.search).get('appointmentId') ?? '';

/** `/checkout`: lookup by appointment (polling after completion) or the branch invoice list. */
export function CheckoutHome({ branchId }: { branchId: string }) {
  const [appointmentId, setAppointmentId] = useState(readAppointmentId);
  useEffect(() => {
    // The shell only re-renders on pathname changes, so the query string is tracked here.
    const sync = () => setAppointmentId(readAppointmentId());
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  function lookup(value: string) {
    history.pushState(null, '', `/checkout?appointmentId=${encodeURIComponent(value)}`);
    setAppointmentId(value);
  }
  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">Thu ngân</h1>
        <p className="text-sm text-muted-foreground">
          Tra cứu hóa đơn theo lịch hẹn đã hoàn tất và thu tiền tại quầy.
        </p>
      </header>
      {appointmentId ? (
        isUuid(appointmentId) ? (
          <AwaitInvoice key={appointmentId} branchId={branchId} appointmentId={appointmentId} />
        ) : (
          <Alert variant="destructive">
            <CircleAlert />
            <span>
              Mã lịch hẹn không hợp lệ. <a href="/checkout">Về danh sách hóa đơn</a>
            </span>
          </Alert>
        )
      ) : (
        <>
          <LookupForm onLookup={lookup} />
          <BranchInvoices branchId={branchId} />
        </>
      )}
    </div>
  );
}

function LookupForm({ onLookup }: { onLookup: (appointmentId: string) => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = value.trim();
    if (!isUuid(trimmed)) return setError('Mã lịch hẹn không hợp lệ.');
    setError('');
    onLookup(trimmed);
  }
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-2 sm:flex-row sm:items-end">
      <div className="flex-1 space-y-1.5">
        <label htmlFor="checkout-appointment" className="text-sm font-medium">
          Mã lịch hẹn
        </label>
        <Input
          id="checkout-appointment"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="Ví dụ: 70000000-0000-4000-8000-000000000001"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'checkout-appointment-error' : undefined}
        />
        {error && (
          <p id="checkout-appointment-error" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
      <Button type="submit">
        <Search /> Tra cứu
      </Button>
    </form>
  );
}

/**
 * Replace (not push) the `?appointmentId=` entry: otherwise Back would re-poll, find the
 * invoice again and push forward, trapping the cashier. `navigate` in lib/ only pushes.
 */
function openReplacingLookup(invoiceId: string) {
  history.replaceState(null, '', `/checkout/invoices/${encodeURIComponent(invoiceId)}`);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

function AwaitInvoice({ branchId, appointmentId }: { branchId: string; appointmentId: string }) {
  const [result, setResult] = useState<PollResult<{ id: string }> | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setResult(null);
    pollInvoice({
      load: () => checkoutApi.invoicesByAppointment(branchId, appointmentId),
      signal: controller.signal,
    }).then((outcome) => {
      if (outcome.kind === 'CANCELLED') return;
      if (outcome.kind === 'FOUND') openReplacingLookup(outcome.invoice.id);
      else setResult(outcome);
    });
    return () => controller.abort();
  }, [branchId, appointmentId, round]);

  if (!result)
    return (
      <Alert>
        <Hourglass className="animate-pulse" />
        <span role="status">
          Đang chờ hệ thống lập hóa đơn cho lịch hẹn <code>{appointmentId.slice(0, 8)}</code>…
        </span>
      </Alert>
    );
  return (
    <div className="space-y-3">
      <Alert variant="destructive">
        <CircleAlert />
        <span>
          {result.kind === 'ERROR'
            ? errorMessage(result.error)
            : 'Chưa có hóa đơn sau 30 giây. Lịch hẹn có thể chưa được hoàn tất hoặc hệ thống đang chậm.'}
        </span>
      </Alert>
      <div className="flex gap-2">
        <Button variant="outline" onClick={() => setRound((value) => value + 1)}>
          <RotateCw /> Kiểm tra lại
        </Button>
        <Button variant="ghost" asChild>
          <a href="/checkout">Về danh sách hóa đơn</a>
        </Button>
      </div>
    </div>
  );
}

function BranchInvoices({ branchId }: { branchId: string }) {
  const [page, setPage] = useState(1);
  const { state, reload } = useLoad(
    () => checkoutApi.branchInvoices(branchId, page),
    `${branchId}/${page}`,
  );
  let body;
  if (state.status === 'loading') body = <ListLoading label="Đang tải hóa đơn…" />;
  else if (state.status === 'error') body = <ListError error={state.error} onRetry={reload} />;
  else if (state.data.items.length === 0) body = <EmptyState>Chưa có hóa đơn nào.</EmptyState>;
  else
    body = (
      <>
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className={tableHeadClass}>
                <th scope="col" className="rounded-l-lg px-3 py-3">
                  Dịch vụ
                </th>
                <th scope="col" className="px-3 py-3">
                  Trạng thái
                </th>
                <th scope="col" className="px-3 py-3 text-right">
                  Tổng tiền
                </th>
                <th scope="col" className="px-3 py-3 text-right">
                  Phải thu
                </th>
                <th scope="col" className="rounded-r-lg px-3 py-3 text-right">
                  <span className="sr-only">Thao tác</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {state.data.items.map((invoice) => (
                <tr key={invoice.id} className="border-b border-border/60 last:border-0">
                  <td className="px-3 py-3">
                    <span className="font-medium">
                      {invoice.items.map((item) => item.serviceName).join(', ')}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      Lịch hẹn {invoice.appointmentId.slice(0, 8)}
                    </span>
                  </td>
                  <td className="px-3 py-3">
                    <InvoiceStatusBadge status={invoice.status} />
                  </td>
                  <td className="px-3 py-3 text-right">{formatVnd(invoice.total)}</td>
                  <td className="px-3 py-3 text-right font-semibold text-primary">
                    {formatVnd(invoice.amountDue)}
                  </td>
                  <td className="px-3 py-3 text-right">
                    <Button
                      size="sm"
                      variant={invoice.status === 'PAID' ? 'ghost' : 'secondary'}
                      asChild
                    >
                      <a href={`/checkout/invoices/${invoice.id}`}>
                        {invoice.status === 'PAID' ? 'Xem' : 'Thu tiền'}
                      </a>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pager
          page={state.data.page}
          pageSize={state.data.pageSize}
          total={state.data.total}
          onPage={setPage}
        />
      </>
    );
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <ReceiptText className="size-5 text-primary" aria-hidden /> Hóa đơn của chi nhánh
        </CardTitle>
        <CardDescription>Hóa đơn được lập tự động khi lịch hẹn hoàn tất.</CardDescription>
      </CardHeader>
      <CardContent>{body}</CardContent>
    </Card>
  );
}
