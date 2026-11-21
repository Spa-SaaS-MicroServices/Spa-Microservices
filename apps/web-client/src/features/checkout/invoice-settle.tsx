import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  Banknote,
  CircleAlert,
  CircleCheck,
  CreditCard,
  ReceiptText,
  RotateCw,
  ShieldCheck,
} from 'lucide-react';
import { Alert } from '../../components/ui/alert';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Skeleton } from '../../components/ui/skeleton';
import { ApiError } from '../../lib/session';
import { cn } from '../../lib/utils';
import { checkoutApi, type Invoice, type PaymentMethod, type Transaction } from './api';
import { formatDateTime, formatVnd, methodLabels } from './format';
import { AmountDue, InvoiceLines, InvoiceStatusBadge, InvoiceTotals } from './invoice-view';
import { asError, errorMessage, useLoad } from './use-load';

interface Props {
  branchId: string;
  invoiceId: string;
}

type Outcome =
  | { kind: 'idle' }
  | { kind: 'submitting' }
  | { kind: 'success'; transaction: Transaction }
  /** Network/5xx: the server may or may not have recorded it; retry with the same key. */
  | { kind: 'uncertain'; message: string }
  | { kind: 'rejected'; message: string };

const METHODS: { value: PaymentMethod; icon: typeof Banknote; hint: string }[] = [
  { value: 'CASH', icon: Banknote, hint: 'Khách trả tiền mặt tại quầy' },
  { value: 'CARD', icon: CreditCard, hint: 'Quẹt thẻ qua máy POS tại quầy' },
];

export function InvoiceSettle({ branchId, invoiceId }: Props) {
  const { state, reload } = useLoad(
    () => checkoutApi.invoice(branchId, invoiceId),
    `${branchId}/${invoiceId}`,
  );
  // Keep a rejection message visible across the reload it triggers.
  const [notice, setNotice] = useState('');
  const noticeAlert = notice && (
    <Alert>
      <CircleAlert />
      <span>{notice}</span>
    </Alert>
  );
  if (state.status === 'loading')
    return (
      <div role="status" className="space-y-4">
        <Skeleton className="h-10 w-80" />
        <Skeleton className="h-64 w-full" />
        <span className="sr-only">Đang tải hóa đơn…</span>
      </div>
    );
  if (state.status === 'error')
    return (
      <div className="space-y-4">
        {noticeAlert}
        <Alert variant="destructive">
          <CircleAlert />
          <span>{errorMessage(state.error)}</span>
        </Alert>
        <Button variant="outline" onClick={reload}>
          <RotateCw /> Tải lại
        </Button>
      </div>
    );
  return (
    <SettleView
      branchId={branchId}
      invoice={state.data}
      notice={noticeAlert}
      onSubmit={() => setNotice('')}
      onStale={(message) => {
        setNotice(message);
        reload();
      }}
    />
  );
}

/** randomUUID needs a secure context; a LAN http deployment must still get a unique key. */
function newIdempotencyKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

interface SettleViewProps {
  branchId: string;
  invoice: Invoice;
  notice: ReactNode;
  onSubmit: () => void;
  onStale: (message: string) => void;
}

function SettleView({ branchId, invoice, notice, onSubmit, onStale }: SettleViewProps) {
  const [method, setMethod] = useState<PaymentMethod>('CASH');
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' });
  // One key per (invoice, method) attempt: retries reuse it, a different method gets a new one.
  const attempt = useRef<{ method: PaymentMethod; key: string } | null>(null);
  const busy = useRef(false);

  async function submit() {
    if (busy.current) return;
    busy.current = true;
    setOutcome({ kind: 'submitting' });
    onSubmit();
    try {
      if (!attempt.current || attempt.current.method !== method)
        attempt.current = { method, key: newIdempotencyKey() };
      const { key } = attempt.current;
      const transaction = await checkoutApi.settle(branchId, invoice.id, method, key);
      setOutcome({ kind: 'success', transaction });
    } catch (raw) {
      const error = asError(raw);
      if (error instanceof ApiError && error.status < 500) {
        // A definitive answer: the next attempt is a new operation with a new key.
        attempt.current = null;
        const message = errorMessage(error);
        if (error.status === 409 || error.status === 422) {
          // Do not rely on a remount: the reload may return the same, still UNPAID invoice.
          setOutcome({ kind: 'idle' });
          onStale(message);
        } else setOutcome({ kind: 'rejected', message });
      } else setOutcome({ kind: 'uncertain', message: errorMessage(error) });
    } finally {
      busy.current = false;
    }
  }

  const settled = outcome.kind === 'success' ? outcome.transaction : null;
  const submitting = outcome.kind === 'submitting';
  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-1.5">
        <nav aria-label="Vị trí" className="text-xs text-muted-foreground">
          <a href="/checkout" className="hover:text-primary">
            Thu ngân
          </a>{' '}
          › <span className="font-semibold text-primary">Quyết toán hóa đơn</span>
        </nav>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-heading text-2xl font-semibold tracking-tight">
            Thu ngân &amp; quyết toán hóa đơn
          </h1>
          <InvoiceStatusBadge status={settled ? 'PAID' : invoice.status} />
        </div>
        <p className="text-sm text-muted-foreground">
          Lịch hẹn <code title={invoice.appointmentId}>{invoice.appointmentId.slice(0, 8)}</code> ·
          Hóa đơn <code title={invoice.id}>{invoice.id.slice(0, 8)}</code>
        </p>
      </header>
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        <Card className="lg:col-span-7">
          <CardHeader className="flex flex-row items-center gap-2 space-y-0">
            <ReceiptText className="size-5 text-primary" aria-hidden />
            <CardTitle className="text-lg">Chi tiết dịch vụ</CardTitle>
          </CardHeader>
          <CardContent>
            <InvoiceLines invoice={invoice} />
          </CardContent>
        </Card>
        <Card className="lg:col-span-5">
          <CardHeader>
            <CardTitle className="text-lg">Quyết toán</CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <InvoiceTotals invoice={invoice} />
            {notice}
            {settled ? (
              <SettledPanel transaction={settled} />
            ) : invoice.status === 'PAID' ? (
              <Alert variant="success">
                <CircleCheck />
                <span>Đã thanh toán lúc {formatDateTime(invoice.paidAt)}.</span>
              </Alert>
            ) : (
              <>
                <AmountDue amount={invoice.amountDue} label="Còn lại phải thu" />
                <fieldset className="space-y-2" disabled={submitting}>
                  <legend className="mb-2 text-sm font-semibold">Phương thức thanh toán</legend>
                  {METHODS.map(({ value, icon: Icon, hint }) => (
                    <label
                      key={value}
                      className={cn(
                        'flex cursor-pointer items-center gap-3 rounded-[10px] border px-4 py-3 transition-colors',
                        method === value
                          ? 'border-primary bg-secondary/50'
                          : 'border-border hover:bg-muted/50',
                      )}
                    >
                      <input
                        type="radio"
                        name="method"
                        value={value}
                        checked={method === value}
                        onChange={() => setMethod(value)}
                        className="accent-[var(--color-primary)]"
                      />
                      <Icon className="size-5 text-primary" aria-hidden />
                      <span className="flex flex-col">
                        <span className="font-semibold">{methodLabels[value]}</span>
                        <span className="text-xs text-muted-foreground">{hint}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
                {outcome.kind === 'uncertain' && (
                  <Alert variant="destructive">
                    <CircleAlert />
                    <div className="space-y-2">
                      <p className="font-semibold">Chưa xác nhận được giao dịch</p>
                      {/* Server messages may lack a final period; keep them in their own line. */}
                      <p>{outcome.message}</p>
                      <p>
                        Hóa đơn được giữ nguyên. Thử lại sẽ không thu trùng nếu lần trước đã được
                        ghi nhận.
                      </p>
                      {attempt.current?.method === method && (
                        <Button size="sm" variant="outline" onClick={submit}>
                          <RotateCw /> Thử lại với cùng giao dịch
                        </Button>
                      )}
                    </div>
                  </Alert>
                )}
                {outcome.kind === 'rejected' && (
                  <Alert variant="destructive">
                    <CircleAlert />
                    <span>{outcome.message}</span>
                  </Alert>
                )}
                <Button className="h-13 w-full text-base" disabled={submitting} onClick={submit}>
                  <ShieldCheck />
                  {submitting
                    ? 'Đang ghi nhận…'
                    : `Xác nhận đã thu ${formatVnd(invoice.amountDue)}`}
                </Button>
              </>
            )}
            <Button variant="ghost" asChild className="w-full">
              <a href="/checkout">
                <ArrowLeft /> Về quầy thu ngân
              </a>
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

/** RC-03 Màn 6, success variant (P0 subset: amount, method, transaction id, time). */
function SettledPanel({ transaction }: { transaction: Transaction }) {
  // The confirm button that held focus is gone; move focus so the result is announced.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <section
      aria-labelledby="settled-heading"
      className="space-y-4 rounded-[12px] bg-secondary/40 p-5"
    >
      <div className="flex items-center gap-3">
        <CircleCheck className="size-8 text-primary" aria-hidden />
        <div>
          <Badge>Đã quyết toán</Badge>
          <h2
            id="settled-heading"
            ref={heading}
            tabIndex={-1}
            className="mt-1 font-heading text-lg font-semibold outline-none"
          >
            Thanh toán thành công
          </h2>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">Số tiền đã thu</dt>
          <dd className="font-semibold text-primary">{formatVnd(transaction.amount)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Phương thức</dt>
          <dd>{methodLabels[transaction.method]}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Mã giao dịch</dt>
          <dd>
            <code title={transaction.id}>{transaction.id.slice(0, 8)}</code>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Thời điểm ghi nhận</dt>
          <dd>{formatDateTime(transaction.createdAt)}</dd>
        </div>
      </dl>
    </section>
  );
}
