import { useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { checkoutApi } from './api';
import { formatDateTime, formatVnd, methodLabels, todayInVietnam } from './format';
import { EmptyState, ListError, ListLoading, Pager, tableHeadClass } from './pager';
import { useLoad } from './use-load';

interface Props {
  branchId: string;
  /** Injected in tests; defaults to the current business date in Vietnam. */
  today?: string;
}

/** `/checkout/transactions`: settlement history of the branch by business date range. */
export function Transactions({ branchId, today = todayInVietnam() }: Props) {
  const [range, setRange] = useState({ from: today, to: today });
  const [draft, setDraft] = useState(range);
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const { state, reload } = useLoad(
    () => checkoutApi.transactions(branchId, { ...range, page }),
    `${branchId}/${range.from}/${range.to}/${page}`,
  );

  function apply(event: FormEvent) {
    event.preventDefault();
    if (!draft.from || !draft.to) return setError('Vui lòng chọn đủ hai ngày.');
    if (draft.from > draft.to) return setError('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.');
    setError('');
    setRange(draft);
    setPage(1);
  }

  let body;
  if (state.status === 'loading') body = <ListLoading label="Đang tải giao dịch…" />;
  else if (state.status === 'error') body = <ListError error={state.error} onRetry={reload} />;
  else if (state.data.items.length === 0)
    body = <EmptyState>Không có giao dịch trong khoảng ngày này.</EmptyState>;
  else
    body = (
      <>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className={tableHeadClass}>
                <th scope="col" className="rounded-l-lg px-3 py-3">
                  Mã GD &amp; thời gian
                </th>
                <th scope="col" className="px-3 py-3">
                  Phương thức
                </th>
                <th scope="col" className="px-3 py-3 text-right">
                  Số tiền
                </th>
                <th scope="col" className="rounded-r-lg px-3 py-3 text-right">
                  Hóa đơn
                </th>
              </tr>
            </thead>
            <tbody>
              {state.data.items.map((transaction) => (
                <tr key={transaction.id} className="border-b border-border/60 last:border-0">
                  <td className="px-3 py-3">
                    <code className="font-semibold" title={transaction.id}>
                      {transaction.id.slice(0, 8)}
                    </code>
                    <span className="block text-xs text-muted-foreground">
                      {formatDateTime(transaction.createdAt)}
                    </span>
                  </td>
                  <td className="px-3 py-3">{methodLabels[transaction.method]}</td>
                  <td className="px-3 py-3 text-right font-semibold text-primary">
                    {formatVnd(transaction.amount)}
                  </td>
                  <td className="px-3 py-3 text-right">
                    <a
                      className="text-primary underline-offset-4 hover:underline"
                      href={`/checkout/invoices/${transaction.invoiceId}`}
                    >
                      Xem hóa đơn
                    </a>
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
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">Lịch sử giao dịch</h1>
        <p className="text-sm text-muted-foreground">Các khoản đã thu tại quầy của chi nhánh.</p>
      </header>
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Bộ lọc</CardTitle>
          <form
            onSubmit={apply}
            noValidate
            className="flex flex-col gap-3 pt-2 sm:flex-row sm:items-end"
          >
            <div className="space-y-1.5">
              <label htmlFor="tx-from" className="text-sm font-medium">
                Từ ngày
              </label>
              <Input
                id="tx-from"
                type="date"
                value={draft.from}
                onChange={(event) => setDraft({ ...draft, from: event.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="tx-to" className="text-sm font-medium">
                Đến ngày
              </label>
              <Input
                id="tx-to"
                type="date"
                value={draft.to}
                onChange={(event) => setDraft({ ...draft, to: event.target.value })}
              />
            </div>
            <Button type="submit">Xem</Button>
          </form>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </CardHeader>
        <CardContent>{body}</CardContent>
      </Card>
    </div>
  );
}
