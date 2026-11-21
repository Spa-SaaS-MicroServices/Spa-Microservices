import { useState, type FormEvent } from 'react';
import { CalendarCheck, Lock } from 'lucide-react';
import { Alert } from '../../components/ui/alert';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { useAuth } from '../../lib/auth';
import { catalogApi, type PublishedDay } from './api';
import {
  EmptyState,
  ErrorAlert,
  ListError,
  ListLoading,
  PageHeader,
  Pager,
  addDays,
  formatDate,
  formatDateTime,
  selectClass,
  tableHeadClass,
  todayInVietnam,
  useIdempotencyKey,
  useLoad,
  useSubmit,
} from './shared';

/** `/catalog/planning`: publish snapshot ngày (bất biến, ADR04); TO mọi chi nhánh, BM chi nhánh mình. */
export function PlanningPage({ today = todayInVietnam() }: { today?: string }) {
  const { user } = useAuth();
  const isOwner = user?.role === 'TENANT_OWNER';
  const branches = useLoad(() => catalogApi.listBranches({ pageSize: 100 }), 'planning-branches');
  const activeBranches =
    branches.state.status === 'ready' ? branches.state.data.items.filter((b) => b.isActive) : [];
  const [chosen, setChosen] = useState('');
  const branchId = isOwner ? chosen || activeBranches[0]?.id || '' : (user?.branchId ?? '');
  const [date, setDate] = useState(addDays(today, 1));
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [published, setPublished] = useState<PublishedDay | null>(null);
  const [page, setPage] = useState(1);
  const range = { from: today, to: addDays(today, 30) };
  const key = useIdempotencyKey({ branchId, date });
  const days = useLoad(
    () =>
      branchId ? catalogApi.listPublishedDays(branchId, { ...range, page }) : Promise.resolve(null),
    `planning-days/${branchId}/${range.from}/${page}/${published?.publishedAt ?? ''}`,
  );
  // 409 PLANNING_DAY_PUBLISHED: someone else published first → refresh the published list.
  const submit = useSubmit(days.reload);

  async function publish(event: FormEvent) {
    event.preventDefault();
    setPublished(null);
    if (!branchId) return setError('Chọn chi nhánh cần công bố.');
    if (!date || date < today) return setError('Chỉ công bố được hôm nay hoặc các ngày sau.');
    if (!confirmed) return setError('Xác nhận rằng snapshot sau khi công bố không sửa được.');
    setError('');
    const day = await submit.run(() => catalogApi.publishDay(branchId, date, key));
    if (day) {
      setPublished(day);
      setConfirmed(false);
    }
  }

  let list;
  if (days.state.status === 'loading') list = <ListLoading label="Đang tải các ngày đã công bố…" />;
  else if (days.state.status === 'error')
    list = <ListError error={days.state.error} onRetry={days.reload} />;
  else if (!days.state.data || days.state.data.items.length === 0)
    list = <EmptyState>Chưa công bố ngày nào trong 30 ngày tới.</EmptyState>;
  else
    list = (
      <>
        <table className="w-full text-left text-sm">
          <thead>
            <tr className={tableHeadClass}>
              <th scope="col" className="rounded-l-lg px-3 py-3">
                Ngày
              </th>
              <th scope="col" className="px-3 py-3">
                Phiên bản
              </th>
              <th scope="col" className="rounded-r-lg px-3 py-3">
                Công bố lúc
              </th>
            </tr>
          </thead>
          <tbody>
            {[...days.state.data.items]
              .sort((a, b) => a.date.localeCompare(b.date))
              .map((day) => (
                <tr key={day.date} className="border-b border-border/60 last:border-0">
                  <td className="px-3 py-3 font-semibold">
                    <Lock size={12} className="mr-1 inline" />
                    {formatDate(day.date)}
                  </td>
                  <td className="px-3 py-3">
                    <Badge>#{day.revision}</Badge>
                  </td>
                  <td className="px-3 py-3">{formatDateTime(day.publishedAt)}</td>
                </tr>
              ))}
          </tbody>
        </table>
        <Pager
          page={days.state.data.page}
          pageSize={days.state.data.pageSize}
          total={days.state.data.total}
          onPage={setPage}
        />
      </>
    );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Công bố danh mục theo ngày"
        description="Chốt giờ mở cửa, giá, tài nguyên và định mức của một ngày để khách đặt lịch."
      />
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Công bố ngày mới</CardTitle>
        </CardHeader>
        <CardContent>
          {branches.state.status === 'error' ? (
            <ListError error={branches.state.error} onRetry={branches.reload} />
          ) : (
            <form onSubmit={publish} noValidate className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                {isOwner && (
                  <label className="flex flex-col gap-1.5 text-sm font-medium">
                    Chi nhánh
                    <select
                      className={selectClass}
                      value={branchId}
                      onChange={(e) => {
                        setChosen(e.target.value);
                        setPage(1);
                      }}
                    >
                      {activeBranches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="flex flex-col gap-1.5 text-sm font-medium">
                  Ngày công bố
                  <Input
                    type="date"
                    min={today}
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                  />
                </label>
              </div>
              <Alert>
                <Lock />
                <span>
                  Sau khi công bố, snapshot của ngày không thể sửa. Thay đổi giá, giờ hay tài nguyên
                  sau đó chỉ áp dụng cho các ngày chưa công bố.
                </span>
              </Alert>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                Tôi đã kiểm tra cấu hình và hiểu snapshot không sửa được.
              </label>
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              {submit.error && <ErrorAlert error={submit.error} />}
              {published && (
                <Alert variant="success">
                  <CalendarCheck />
                  <span>
                    Đã công bố ngày {formatDate(published.date)} (phiên bản #{published.revision}).
                  </span>
                </Alert>
              )}
              <Button type="submit" disabled={submit.busy || !branchId}>
                {submit.busy ? 'Đang công bố…' : 'Công bố ngày'}
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Các ngày đã công bố (30 ngày tới)</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">{list}</CardContent>
      </Card>
    </div>
  );
}
