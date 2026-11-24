import { useState } from 'react';
import { CalendarPlus, ChevronRight } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Card, CardContent } from '../../components/ui/card';
import { bookingApi } from './api';
import { formatDayLabel, formatTimeRange, vnDate } from './format';
import {
  AppLink,
  appointmentHref,
  EmptyBlock,
  ErrorBlock,
  LoadingBlock,
  PageHeading,
  Pager,
  StatusBadge,
} from './ui';
import { useLoad } from './use-async';

const PAGE_SIZE = 10;

/** FR-BOOK-04: khách chỉ xem lịch của chính mình (server lấy customerId từ phiên). */
export function MyAppointments() {
  const [page, setPage] = useState(1);
  const { state, reload } = useLoad(
    () => bookingApi.myAppointments({ page, pageSize: PAGE_SIZE }),
    `mine/${page}`,
  );
  const newBooking = (
    <Button asChild>
      <AppLink href="/booking/new">
        <CalendarPlus /> Đặt lịch mới
      </AppLink>
    </Button>
  );
  let body;
  if (state.status === 'loading' || state.status === 'idle')
    body = <LoadingBlock label="Đang tải lịch hẹn…" rows={4} />;
  else if (state.status === 'error') body = <ErrorBlock error={state.error} onRetry={reload} />;
  else if (state.data.items.length === 0)
    body = <EmptyBlock action={newBooking}>Bạn chưa có lịch hẹn nào.</EmptyBlock>;
  else
    body = (
      <>
        <ul className="space-y-3" aria-label="Danh sách lịch hẹn">
          {state.data.items.map((appointment) => (
            <li key={appointment.id}>
              <AppLink
                href={appointmentHref(appointment.id)}
                className="flex items-center gap-4 rounded-[12px] border border-border bg-card p-4 no-underline transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-foreground">
                      {formatDayLabel(vnDate(appointment.startAt))}
                    </span>
                    <StatusBadge status={appointment.status} />
                  </div>
                  <p className="text-sm text-foreground">
                    {formatTimeRange(appointment.startAt, appointment.endAt)} ·{' '}
                    {appointment.items.map((item) => item.serviceName).join(', ')}
                  </p>
                  <p className="text-xs text-muted-foreground">Mã lịch {appointment.code}</p>
                </div>
                <ChevronRight className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="sr-only">Xem chi tiết</span>
              </AppLink>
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
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeading
        title="Lịch hẹn của tôi"
        description="Xem, đổi giờ hoặc hủy lịch trong thời hạn cho phép."
        actions={newBooking}
      />
      <Card>
        <CardContent className="pt-6">{body}</CardContent>
      </Card>
    </div>
  );
}
