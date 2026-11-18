import { useState, type FormEvent } from 'react';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { cn } from '../../lib/utils';
import { checkoutApi, type EmailLog } from './api';
import { emailStatusLabels, formatDateTime, isUuid, templateLabel } from './format';
import { EmptyState, ListError, ListLoading, Pager, tableHeadClass } from './pager';
import { useLoad } from './use-load';

const STATUS_CLASS: Record<string, string> = {
  SENT: '',
  FAILED: 'bg-destructive/10 text-destructive',
  QUEUED: 'bg-accent/60 text-foreground',
  SKIPPED: 'bg-muted text-muted-foreground',
};

function StatusBadge({ status }: { status: EmailLog['status'] }) {
  return <Badge className={cn(STATUS_CLASS[status])}>{emailStatusLabels[status] ?? status}</Badge>;
}

/** `/checkout/notifications`: email log, scoped by the server (SA all, TO tenant, BM branch). */
export function NotificationLogs() {
  const [appointmentId, setAppointmentId] = useState('');
  const [draft, setDraft] = useState('');
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const { state, reload } = useLoad(
    () => checkoutApi.notificationLogs({ appointmentId: appointmentId || undefined, page }),
    `${appointmentId}/${page}`,
  );

  function apply(event: FormEvent) {
    event.preventDefault();
    const value = draft.trim();
    if (value && !isUuid(value)) return setError('Mã lịch hẹn không hợp lệ.');
    setError('');
    setAppointmentId(value);
    setPage(1);
  }

  let body;
  if (state.status === 'loading') body = <ListLoading label="Đang tải nhật ký email…" />;
  else if (state.status === 'error') body = <ListError error={state.error} onRetry={reload} />;
  else if (state.data.items.length === 0) body = <EmptyState>Chưa có email nào.</EmptyState>;
  else
    body = (
      <>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead>
              <tr className={tableHeadClass}>
                <th scope="col" className="rounded-l-lg px-3 py-3">
                  Thời gian
                </th>
                <th scope="col" className="px-3 py-3">
                  Mẫu email
                </th>
                <th scope="col" className="px-3 py-3">
                  Người nhận
                </th>
                <th scope="col" className="px-3 py-3">
                  Trạng thái
                </th>
                <th scope="col" className="px-3 py-3 text-center">
                  Lần gửi
                </th>
                <th scope="col" className="rounded-r-lg px-3 py-3">
                  Lỗi gần nhất
                </th>
              </tr>
            </thead>
            <tbody>
              {state.data.items.map((log) => (
                <tr key={log.id} className="border-b border-border/60 last:border-0">
                  <td className="px-3 py-3">
                    {formatDateTime(log.createdAt)}
                    {log.appointmentId && (
                      <span className="block text-xs text-muted-foreground">
                        Lịch hẹn {log.appointmentId.slice(0, 8)}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-3">{templateLabel(log.template)}</td>
                  <td className="px-3 py-3">
                    {log.recipient ?? (
                      <span className="italic text-muted-foreground">Không có email</span>
                    )}
                  </td>
                  <td className="px-3 py-3">
                    <StatusBadge status={log.status} />
                  </td>
                  <td className="px-3 py-3 text-center">{log.attempts}</td>
                  <td className="px-3 py-3">
                    {log.lastError ? (
                      <code className="text-xs text-muted-foreground">{log.lastError}</code>
                    ) : (
                      '—'
                    )}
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
        <h1 className="font-heading text-2xl font-semibold tracking-tight">Nhật ký email</h1>
        <p className="text-sm text-muted-foreground">
          Email xác nhận, hủy và nhắc lịch gửi tới khách hàng.
        </p>
      </header>
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Bộ lọc</CardTitle>
          <form
            onSubmit={apply}
            noValidate
            className="flex flex-col gap-3 pt-2 sm:flex-row sm:items-end"
          >
            <div className="flex-1 space-y-1.5">
              <label htmlFor="log-appointment" className="text-sm font-medium">
                Lọc theo mã lịch hẹn
              </label>
              <Input
                id="log-appointment"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder="Để trống để xem tất cả"
              />
            </div>
            <Button type="submit">Lọc</Button>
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
