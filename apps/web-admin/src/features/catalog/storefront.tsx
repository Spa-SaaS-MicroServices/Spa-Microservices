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
import { publicCatalogApi } from './api';
import {
  EmptyState,
  ListError,
  ListLoading,
  PageHeader,
  Pager,
  WEEKDAYS,
  formatVnd,
  selectClass,
  useLoad,
} from './shared';

/** `/`: chọn spa từ public directory của identity (tenantId dùng trong URL, P0). */
export function SpaDirectory() {
  const { state, reload } = useLoad(() => publicCatalogApi.spas(), 'spas');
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
                      <a href={`/spas/${spa.id}`}>
                        Xem dịch vụ <ArrowRight />
                      </a>
                    </Button>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}

const branchFromUrl = () => new URLSearchParams(location.search).get('branchId') ?? '';

/** `/spas/:tenantId`: chi nhánh + dịch vụ đang bán, tìm theo tên (FR-SVC-04/05). */
export function SpaPage({ tenantId }: { tenantId: string }) {
  const branches = useLoad(
    () => publicCatalogApi.branches(tenantId, { pageSize: 100 }),
    `public-branches/${tenantId}`,
  );
  const [chosen, setChosen] = useState(branchFromUrl);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState({ q: '', page: 1 });
  const list = branches.state.status === 'ready' ? branches.state.data.items : [];
  const branchId = list.some((b) => b.id === chosen) ? chosen : (list[0]?.id ?? '');
  const branch = list.find((b) => b.id === branchId);
  const services = useLoad(
    () =>
      branchId
        ? publicCatalogApi.services(tenantId, { branchId, ...query })
        : Promise.resolve(null),
    `public-services/${tenantId}/${branchId}/${query.q}/${query.page}`,
  );

  if (branches.state.status === 'loading') return <ListLoading label="Đang tải chi nhánh…" />;
  if (branches.state.status === 'error')
    return <ListError error={branches.state.error} onRetry={branches.reload} />;
  if (list.length === 0)
    return (
      <div className="space-y-4">
        <a href="/" className="inline-flex items-center gap-1 text-sm text-primary">
          <ArrowLeft size={14} /> Chọn spa khác
        </a>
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
        {query.q ? 'Không tìm thấy dịch vụ phù hợp.' : 'Chi nhánh chưa có dịch vụ đang bán.'}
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
                    <a href={`/spas/${tenantId}/services/${service.id}?branchId=${branchId}`}>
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
          onPage={(page) => setQuery({ ...query, page })}
        />
      </>
    );

  return (
    <div className="space-y-6">
      <a href="/" className="inline-flex items-center gap-1 text-sm text-primary">
        <ArrowLeft size={14} /> Chọn spa khác
      </a>
      <PageHeader
        title="Dịch vụ của spa"
        description="Giá hiển thị là giá hiện tại; giá chính xác được giữ khi bạn giữ chỗ."
      />
      <Card>
        <CardContent className="grid gap-4 pt-6 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Chi nhánh
            <select
              className={selectClass}
              value={branchId}
              onChange={(e) => {
                setChosen(e.target.value);
                setQuery({ ...query, page: 1 });
              }}
            >
              {list.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <form
            role="search"
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setQuery({ q: search.trim(), page: 1 });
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

/** `/spas/:tenantId/services/:serviceId?branchId=`: chi tiết rồi chuyển sang đặt lịch. */
export function ServiceDetail({ tenantId, serviceId }: { tenantId: string; serviceId: string }) {
  const branchId = branchFromUrl();
  const { state, reload } = useLoad(
    () =>
      branchId
        ? publicCatalogApi.service(tenantId, serviceId, branchId)
        : Promise.reject(new Error('Vui lòng chọn chi nhánh trước khi xem dịch vụ.')),
    `public-service/${tenantId}/${serviceId}/${branchId}`,
  );
  const back = `/spas/${tenantId}${branchId ? `?branchId=${branchId}` : ''}`;
  return (
    <div className="space-y-6">
      <a href={back} className="inline-flex items-center gap-1 text-sm text-primary">
        <ArrowLeft size={14} /> Quay lại danh sách
      </a>
      {state.status === 'loading' && (
        <div role="status" className="space-y-3">
          <Skeleton className="h-10 w-72" />
          <Skeleton className="h-40 w-full" />
          <span className="sr-only">Đang tải dịch vụ…</span>
        </div>
      )}
      {state.status === 'error' && <ListError error={state.error} onRetry={reload} />}
      {state.status === 'ready' && (
        <Card>
          {state.data.imageUrl && (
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
            <Button asChild>
              <a
                href={`/booking/new?tenantId=${tenantId}&branchId=${branchId}&serviceId=${serviceId}`}
              >
                Đặt lịch <ArrowRight />
              </a>
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
