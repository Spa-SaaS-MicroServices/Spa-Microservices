import { useState } from 'react';
import { ArrowLeft, ArrowRight, Clock, MapPin, Search, Sparkles } from 'lucide-react';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { Skeleton } from '../../components/ui/skeleton';
import { publicCatalogApi, type Branch } from './api';
import {
  EmptyState,
  ListError,
  ListLoading,
  PageHeader,
  Pager,
  WEEKDAYS,
  formatVnd,
  query,
  selectClass,
  useLoad,
} from './shared';

const seg = encodeURIComponent;
const branchFromUrl = () => new URLSearchParams(location.search).get('branchId') ?? '';
/** Keep the chosen branch in the URL so reload/back restores the selection. */
function rememberBranch(branchId: string) {
  const url = new URL(location.href);
  url.searchParams.set('branchId', branchId);
  history.replaceState(history.state, '', url.pathname + url.search);
}
const spaHref = (tenantId: string, branchId?: string) =>
  `/spas/${seg(tenantId)}${branchId ? `?${query({ branchId })}` : ''}`;

/** `/`: chọn spa từ public directory của identity (tenantId dùng trong URL, P0). */
export function SpaDirectory() {
  const [page, setPage] = useState(1);
  const { state, reload } = useLoad(() => publicCatalogApi.spas({ page }), `spas/${page}`);
  return (
    <div className="space-y-6">
      <PageHeader
        title="Chọn spa"
        description="Khám phá dịch vụ của các spa đang hoạt động trên hệ thống."
      />
      {state.status === 'loading' && <ListLoading label="Đang tải danh sách spa…" />}
      {state.status === 'error' && <ListError error={state.error} onRetry={reload} />}
      {state.status === 'ready' &&
        (state.data.items.length === 0 ? (
          <EmptyState>Chưa có spa nào nhận khách.</EmptyState>
        ) : (
          <>
            <ul className="grid gap-4 sm:grid-cols-2">
              {state.data.items.map((spa) => (
                <li key={spa.id}>
                  <Card>
                    <CardHeader>
                      <CardTitle>{spa.name}</CardTitle>
                      {spa.status === 'SUSPENDED' && (
                        <CardDescription>Spa đang tạm ngừng nhận lịch mới.</CardDescription>
                      )}
                    </CardHeader>
                    <CardContent>
                      <Button asChild>
                        <a href={spaHref(spa.id)}>
                          Xem dịch vụ <ArrowRight />
                        </a>
                      </Button>
                    </CardContent>
                  </Card>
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
        ))}
    </div>
  );
}

function BranchSelect({
  branches,
  value,
  onChange,
}: {
  branches: Branch[];
  value: string;
  onChange: (branchId: string) => void;
}) {
  return (
    <label className="flex flex-col gap-1.5 text-sm font-medium">
      Chi nhánh
      <select className={selectClass} value={value} onChange={(e) => onChange(e.target.value)}>
        {branches.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function BackToSpas() {
  return (
    <a href="/" className="inline-flex items-center gap-1 text-sm text-primary">
      <ArrowLeft size={14} /> Chọn spa khác
    </a>
  );
}

/** `/spas/:tenantId`: chi nhánh + dịch vụ đang bán, tìm theo tên (FR-SVC-04/05). */
export function SpaPage({ tenantId }: { tenantId: string }) {
  const branches = useLoad(
    () => publicCatalogApi.branches(tenantId, { pageSize: 100 }),
    `public-branches/${tenantId}`,
  );
  const [chosen, setChosen] = useState(branchFromUrl);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState({ q: '', page: 1 });
  const list = branches.state.status === 'ready' ? branches.state.data.items : [];
  const branchId = list.some((b) => b.id === chosen) ? chosen : (list[0]?.id ?? '');
  const branch = list.find((b) => b.id === branchId);
  const services = useLoad(
    () =>
      branchId
        ? publicCatalogApi.services(tenantId, { branchId, ...filter })
        : Promise.resolve(null),
    `public-services/${tenantId}/${branchId}/${filter.q}/${filter.page}`,
  );

  if (branches.state.status === 'loading') return <ListLoading label="Đang tải chi nhánh…" />;
  if (branches.state.status === 'error')
    return <ListError error={branches.state.error} onRetry={branches.reload} />;
  if (list.length === 0)
    return (
      <div className="space-y-4">
        <BackToSpas />
        <EmptyState>Spa chưa mở chi nhánh nào.</EmptyState>
      </div>
    );

  let body;
  if (services.state.status === 'loading') body = <ListLoading label="Đang tải dịch vụ…" />;
  else if (services.state.status === 'error')
    body = <ListError error={services.state.error} onRetry={services.reload} />;
  else if (!services.state.data || services.state.data.items.length === 0)
    body = (
      <EmptyState>
        {filter.q ? 'Không tìm thấy dịch vụ phù hợp.' : 'Chi nhánh chưa có dịch vụ đang bán.'}
      </EmptyState>
    );
  else
    body = (
      <>
        <ul className="grid gap-4 sm:grid-cols-2">
          {services.state.data.items.map((service) => (
            <li key={service.id}>
              <Card className="h-full">
                <CardHeader>
                  <CardTitle className="text-lg">{service.name}</CardTitle>
                  {service.description && <CardDescription>{service.description}</CardDescription>}
                </CardHeader>
                <CardContent className="flex items-center justify-between gap-3">
                  <span className="text-sm">
                    <Clock size={14} className="mr-1 inline" />
                    {service.durationMinutes} phút ·{' '}
                    <span className="font-semibold text-primary">
                      {formatVnd(service.basePrice)}
                    </span>
                  </span>
                  <Button variant="outline" size="sm" asChild>
                    <a
                      href={`/spas/${seg(tenantId)}/services/${seg(service.id)}?${query({ branchId })}`}
                    >
                      Chi tiết
                    </a>
                  </Button>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
        <Pager
          page={services.state.data.page}
          pageSize={services.state.data.pageSize}
          total={services.state.data.total}
          onPage={(page) => setFilter({ ...filter, page })}
        />
      </>
    );

  return (
    <div className="space-y-6">
      <BackToSpas />
      <PageHeader
        title="Dịch vụ của spa"
        description="Giá hiển thị là giá hiện tại; giá chính xác được giữ khi bạn giữ chỗ."
      />
      <Card>
        <CardContent className="grid gap-4 pt-6 sm:grid-cols-2">
          <BranchSelect
            branches={list}
            value={branchId}
            onChange={(next) => {
              setChosen(next);
              rememberBranch(next);
              setFilter({ ...filter, page: 1 });
            }}
          />
          <form
            role="search"
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setFilter({ q: search.trim(), page: 1 });
            }}
          >
            <Input
              aria-label="Tìm dịch vụ"
              placeholder="Tìm dịch vụ"
              value={search}
              maxLength={120}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Button type="submit" variant="outline">
              <Search /> Tìm
            </Button>
          </form>
          {branch && (
            <p className="text-sm text-muted-foreground sm:col-span-2">
              <MapPin size={14} className="mr-1 inline" />
              {branch.address} ·{' '}
              {branch.openingHours.length === 0
                ? 'Chưa công bố giờ mở cửa'
                : branch.openingHours
                    .map((w) => `${WEEKDAYS[w.dayOfWeek]} ${w.open}–${w.close}`)
                    .join(', ')}
            </p>
          )}
        </CardContent>
      </Card>
      {body}
    </div>
  );
}

/**
 * `/spas/:tenantId/services/:serviceId?branchId=`: chọn chi nhánh (mặc định từ URL hoặc chi
 * nhánh đầu tiên) rồi chuyển sang đặt lịch.
 */
export function ServiceDetail({ tenantId, serviceId }: { tenantId: string; serviceId: string }) {
  const branches = useLoad(
    () => publicCatalogApi.branches(tenantId, { pageSize: 100 }),
    `public-branches/${tenantId}`,
  );
  const [chosen, setChosen] = useState(branchFromUrl);
  const list = branches.state.status === 'ready' ? branches.state.data.items : [];
  const branchId = list.some((b) => b.id === chosen) ? chosen : (list[0]?.id ?? '');
  const { state, reload } = useLoad(
    () =>
      branchId ? publicCatalogApi.service(tenantId, serviceId, branchId) : Promise.resolve(null),
    `public-service/${tenantId}/${serviceId}/${branchId}`,
  );
  const loading =
    branches.state.status === 'loading' || (branchId !== '' && state.status === 'loading');
  return (
    <div className="space-y-6">
      <a
        href={spaHref(tenantId, branchId)}
        className="inline-flex items-center gap-1 text-sm text-primary"
      >
        <ArrowLeft size={14} /> Quay lại danh sách
      </a>
      {loading && (
        <div role="status" className="space-y-3">
          <Skeleton className="h-10 w-72" />
          <Skeleton className="h-40 w-full" />
          <span className="sr-only">Đang tải dịch vụ…</span>
        </div>
      )}
      {branches.state.status === 'error' && (
        <ListError error={branches.state.error} onRetry={branches.reload} />
      )}
      {branches.state.status === 'ready' && list.length === 0 && (
        <EmptyState>Spa chưa mở chi nhánh nào.</EmptyState>
      )}
      {state.status === 'error' && <ListError error={state.error} onRetry={reload} />}
      {state.status === 'ready' && state.data && (
        <Card>
          {state.data.imageUrl?.startsWith('http') && (
            <img
              src={state.data.imageUrl}
              alt={state.data.name}
              className="max-h-72 w-full rounded-t-[14px] object-cover"
            />
          )}
          <CardHeader>
            <Badge>
              <Sparkles size={12} /> Dịch vụ
            </Badge>
            <CardTitle className="text-2xl">{state.data.name}</CardTitle>
            {state.data.description && <CardDescription>{state.data.description}</CardDescription>}
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm">
              <Clock size={14} className="mr-1 inline" /> {state.data.durationMinutes} phút ·{' '}
              <span className="text-lg font-semibold text-primary">
                {formatVnd(state.data.basePrice)}
              </span>
            </p>
            <div className="max-w-sm">
              <BranchSelect
                branches={list}
                value={branchId}
                onChange={(next) => {
                  setChosen(next);
                  rememberBranch(next);
                }}
              />
            </div>
            <Button asChild>
              <a href={`/booking/new?${query({ tenantId, branchId, serviceId })}`}>
                Đặt lịch <ArrowRight />
              </a>
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
