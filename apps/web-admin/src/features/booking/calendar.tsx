import { useEffect, useMemo, useState } from 'react';
import { CalendarPlus, ChevronLeft, ChevronRight, RotateCw, TriangleAlert } from 'lucide-react';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Card, CardContent } from '../../components/ui/card';
import { cn } from '../../lib/utils';
import { bookingAdminApi, type Appointment, type AppointmentItem } from './api';
import {
  addDays,
  formatDate,
  formatDayLabel,
  formatShortDay,
  formatTimeRange,
  isDateKey,
  minutesOfDayVn,
  todayVn,
  vnDate,
  weekDays,
} from './format';
import {
  appointmentStatusLabels,
  appointmentStatusTone,
  isActiveStatus,
  type AppointmentStatus,
} from './labels';
import {
  AppLink,
  appointmentHref,
  EmptyBlock,
  ErrorBlock,
  LoadingBlock,
  PageHeading,
  StatusBadge,
} from './ui';
import { loadAllPages, useLoad } from './use-async';

type View = 'day' | 'week';
interface CalendarQuery {
  view: View;
  date: string;
}

const HOUR_HEIGHT = 64;
const MINUTE = HOUR_HEIGHT / 60;
const STATUS_ORDER: AppointmentStatus[] = [
  'CONFIRMED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW',
];
const STATUS_DOT: Record<AppointmentStatus, string> = {
  CONFIRMED: 'bg-primary',
  IN_PROGRESS: 'bg-amber-500',
  COMPLETED: 'bg-emerald-500',
  CANCELLED: 'bg-rose-500',
  NO_SHOW: 'bg-zinc-400',
};

function readQuery(today: string): CalendarQuery {
  const params = new URLSearchParams(location.search);
  const date = params.get('date');
  return {
    view: params.get('view') === 'week' ? 'week' : 'day',
    date: isDateKey(date) ? date : today,
  };
}

/** FR-BOOK-08: calendar ngày/tuần của chi nhánh trong JWT; không kéo thả (P0). */
export function BookingCalendar({
  branchId,
  canBook,
  today = todayVn(),
}: {
  branchId: string;
  canBook: boolean;
  today?: string;
}) {
  const [query, setQuery] = useState(() => readQuery(today));
  const [hideInactive, setHideInactive] = useState(false);
  useEffect(() => {
    // Shell chỉ render lại khi đổi pathname nên query string do màn này tự đồng bộ.
    const sync = () => setQuery(readQuery(today));
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, [today]);
  function update(next: Partial<CalendarQuery>) {
    const merged = { ...query, ...next };
    history.replaceState(null, '', `/booking/calendar?view=${merged.view}&date=${merged.date}`);
    setQuery(merged);
  }
  const days = query.view === 'day' ? [query.date] : weekDays(query.date);
  const from = days[0];
  const to = days[days.length - 1];
  const { state, reload } = useLoad(
    () =>
      loadAllPages((page) => bookingAdminApi.calendar(branchId, { from, to, page, pageSize: 100 })),
    `${branchId}/${from}/${to}`,
  );
  const step = query.view === 'day' ? 1 : 7;
  const bookHref = `/booking/new?date=${query.date < today ? today : query.date}`;

  let body;
  if (state.status === 'loading' || state.status === 'idle')
    body = <LoadingBlock label="Đang tải lịch hẹn…" rows={5} />;
  else if (state.status === 'error') body = <ErrorBlock error={state.error} onRetry={reload} />;
  else {
    // Server đã lọc theo from/to; vẫn xếp theo ngày VN của từng lịch để đặt đúng cột.
    const inRange = state.data.items.filter((item) => days.includes(vnDate(item.startAt)));
    const visible = hideInactive ? inRange.filter((item) => isActiveStatus(item.status)) : inRange;
    body = (
      <div className="space-y-4">
        <StatusSummary appointments={inRange} />
        {state.data.truncated && (
          <Alert>
            <TriangleAlert />
            <div className="flex flex-wrap items-center gap-2">
              <span>
                Danh sách vừa thay đổi. Đã tải {state.data.items.length}/{state.data.total} lịch
                hẹn.
              </span>
              <Button variant="outline" size="sm" onClick={reload}>
                Tải lại lịch
              </Button>
            </div>
          </Alert>
        )}
        {visible.length === 0 && inRange.length > 0 ? (
          <EmptyBlock
            action={
              <Button variant="outline" size="sm" onClick={() => setHideInactive(false)}>
                Hiện tất cả lịch hẹn
              </Button>
            }
          >
            Các lịch hẹn trong khoảng này đều đã hủy hoặc khách không đến.
          </EmptyBlock>
        ) : visible.length === 0 ? (
          <EmptyBlock
            action={
              canBook ? (
                <Button size="sm" asChild>
                  <AppLink href={bookHref}>
                    <CalendarPlus /> Đặt lịch cho khách
                  </AppLink>
                </Button>
              ) : undefined
            }
          >
            {query.view === 'day'
              ? 'Chưa có lịch hẹn trong ngày này.'
              : 'Chưa có lịch hẹn trong tuần này.'}
          </EmptyBlock>
        ) : query.view === 'day' ? (
          <>
            <section aria-label="Lưới lịch theo KTV" className="hidden md:block">
              <DayGrid date={query.date} appointments={visible} today={today} />
            </section>
            <section aria-label="Danh sách lịch trong ngày" className="md:hidden">
              <DayAgenda appointments={visible} />
            </section>
          </>
        ) : (
          <WeekBoard days={days} appointments={visible} today={today} date={query.date} />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeading
        title="Lịch hẹn chi nhánh"
        description="Theo dõi lịch theo ngày hoặc tuần, mở từng lịch để check-in, đổi giờ, hủy hoặc hoàn tất."
        actions={
          canBook && (
            <Button asChild>
              <AppLink href={bookHref}>
                <CalendarPlus /> Đặt lịch
              </AppLink>
            </Button>
          )
        }
      />
      <Card>
        <CardContent className="space-y-5 pt-6">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label="Chế độ xem"
                className="flex rounded-[10px] bg-muted p-1"
              >
                {(['day', 'week'] as const).map((view) => (
                  <button
                    key={view}
                    type="button"
                    aria-pressed={query.view === view}
                    onClick={() => update({ view })}
                    className={cn(
                      'h-8 rounded-[8px] px-4 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      query.view === view
                        ? 'bg-white text-primary shadow-sm'
                        : 'text-muted-foreground',
                    )}
                  >
                    {view === 'day' ? 'Ngày' : 'Tuần'}
                  </button>
                ))}
              </div>
              <Button
                variant="outline"
                size="sm"
                aria-label={query.view === 'day' ? 'Ngày trước' : 'Tuần trước'}
                onClick={() => update({ date: addDays(query.date, -step) })}
              >
                <ChevronLeft />
              </Button>
              <Button variant="outline" size="sm" onClick={() => update({ date: today })}>
                Hôm nay
              </Button>
              <Button
                variant="outline"
                size="sm"
                aria-label={query.view === 'day' ? 'Ngày sau' : 'Tuần sau'}
                onClick={() => update({ date: addDays(query.date, step) })}
              >
                <ChevronRight />
              </Button>
              <label className="sr-only" htmlFor="calendar-date">
                Chọn ngày
              </label>
              <input
                id="calendar-date"
                type="date"
                value={query.date}
                onChange={(event) =>
                  isDateKey(event.target.value) && update({ date: event.target.value })
                }
                className="h-9 rounded-[10px] border border-input bg-white px-3 text-sm focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="font-heading text-base font-semibold" aria-live="polite">
                {query.view === 'day'
                  ? formatDayLabel(query.date)
                  : `${formatDate(from)} – ${formatDate(to)}`}
              </h2>
              <Button variant="ghost" size="sm" onClick={reload} aria-label="Tải lại lịch">
                <RotateCw />
              </Button>
            </div>
          </div>
          <label className="flex w-fit items-center gap-2 text-sm text-muted-foreground">
            <input
              type="checkbox"
              checked={hideInactive}
              onChange={(event) => setHideInactive(event.target.checked)}
              className="size-4 accent-[var(--color-primary)]"
            />
            Ẩn lịch đã hủy và khách không đến
          </label>
          {body}
        </CardContent>
      </Card>
    </div>
  );
}

function StatusSummary({ appointments }: { appointments: Appointment[] }) {
  const counts = STATUS_ORDER.map((status) => ({
    status,
    count: appointments.filter((item) => item.status === status).length,
  })).filter((entry) => entry.count > 0);
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm" aria-label="Tổng hợp trạng thái">
      <span className="font-semibold">{appointments.length} lịch hẹn</span>
      {counts.map(({ status, count }) => (
        <span
          key={status}
          className={cn(
            'rounded-full px-2.5 py-0.5 text-[11px] font-semibold',
            appointmentStatusTone[status],
          )}
        >
          {appointmentStatusLabels[status]}: {count}
        </span>
      ))}
    </p>
  );
}

function sortByStart(appointments: Appointment[]) {
  return [...appointments].sort(
    (a, b) => a.startAt.localeCompare(b.startAt) || a.code.localeCompare(b.code),
  );
}

function serviceSummary(appointment: Appointment) {
  const names = appointment.items.map((item) => item.serviceName);
  return names.length > 1 ? `${names[0]} +${names.length - 1}` : (names[0] ?? '');
}

function detailsHref(appointment: Appointment, view: View, date = vnDate(appointment.startAt)) {
  return `${appointmentHref(appointment.id)}?view=${view}&date=${date}`;
}

function DayAgenda({ appointments }: { appointments: Appointment[] }) {
  return (
    <ol className="space-y-2">
      {sortByStart(appointments).map((appointment) => (
        <li key={appointment.id}>
          <AppLink
            href={detailsHref(appointment, 'day')}
            className={cn(
              'block rounded-[10px] border border-border bg-white p-3 no-underline transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              !isActiveStatus(appointment.status) && 'opacity-60',
            )}
          >
            <div className="flex items-start justify-between gap-2">
              <span className="font-semibold text-foreground">
                {formatTimeRange(appointment.startAt, appointment.endAt)}
              </span>
              <StatusBadge status={appointment.status} />
            </div>
            <p className="mt-1 font-medium text-foreground">{appointment.customerName}</p>
            <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
              {appointment.items.map((item) => (
                <li key={item.id}>
                  {item.serviceName} · {item.staffName}
                </li>
              ))}
            </ul>
            <p className="mt-1 text-[11px] text-muted-foreground">{appointment.code}</p>
          </AppLink>
        </li>
      ))}
    </ol>
  );
}

interface Block {
  item: AppointmentItem;
  appointment: Appointment;
  start: number;
  end: number;
  lane: number;
  lanes: number;
}

function layoutOverlaps(blocks: Block[]) {
  const laneEnds: number[] = [];
  for (const block of blocks) {
    const free = laneEnds.findIndex((end) => end <= block.start);
    block.lane = free === -1 ? laneEnds.length : free;
    laneEnds[block.lane] = block.end;
  }
  for (const block of blocks) block.lanes = laneEnds.length;
}

/** Xếp item theo cột KTV; item chồng giờ (chỉ xảy ra khi hiện lịch đã hủy) chia làn. */
function layoutColumns(date: string, appointments: Appointment[]) {
  const columns = new Map<string, { label: string; blocks: Block[] }>();
  for (const appointment of appointments)
    for (const item of appointment.items) {
      if (vnDate(item.startAt) !== date) continue;
      const column = columns.get(item.staffId) ?? { label: item.staffName, blocks: [] };
      const start = minutesOfDayVn(item.startAt);
      const end = Math.max(
        start + 15,
        vnDate(item.endAt) === date ? minutesOfDayVn(item.endAt) : 24 * 60,
      );
      column.blocks.push({ item, appointment, start, end, lane: 0, lanes: 1 });
      columns.set(item.staffId, column);
    }
  for (const column of columns.values()) {
    column.blocks.sort((a, b) => a.start - b.start || a.end - b.end);
    let group: Block[] = [];
    let groupEnd = 0;
    for (const block of column.blocks) {
      if (block.start >= groupEnd) {
        layoutOverlaps(group);
        group = [];
      }
      group.push(block);
      groupEnd = Math.max(groupEnd, block.end);
    }
    layoutOverlaps(group);
  }
  return [...columns.entries()]
    .map(([staffId, column]) => ({ staffId, ...column }))
    .sort((a, b) => a.label.localeCompare(b.label, 'vi'));
}

function useNowMinutes(enabled: boolean) {
  const [now, setNow] = useState(() => minutesOfDayVn(new Date().toISOString()));
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => setNow(minutesOfDayVn(new Date().toISOString())), 60_000);
    return () => clearInterval(timer);
  }, [enabled]);
  return now;
}

function DayGrid({
  date,
  appointments,
  today,
}: {
  date: string;
  appointments: Appointment[];
  today: string;
}) {
  const columns = useMemo(() => layoutColumns(date, appointments), [date, appointments]);
  const blocks = columns.flatMap((column) => column.blocks);
  const firstHour = Math.min(8, Math.floor(Math.min(...blocks.map((b) => b.start)) / 60));
  const lastHour = Math.max(20, Math.ceil(Math.max(...blocks.map((b) => b.end)) / 60));
  const hours = Array.from({ length: lastHour - firstHour }, (_, index) => firstHour + index);
  const height = hours.length * HOUR_HEIGHT;
  const nowMinutes = useNowMinutes(date === today);
  const nowTop = (nowMinutes - firstHour * 60) * MINUTE;
  return (
    <div className="relative overflow-x-auto rounded-[10px] border border-border">
      <div className="min-w-fit">
        <div className="flex border-b border-border bg-muted/60">
          <div className="w-14 shrink-0" />
          {columns.map((column) => (
            <div
              key={column.staffId}
              className="min-w-48 flex-1 border-l border-border px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
            >
              {column.label}
            </div>
          ))}
        </div>
        <div className="relative flex" style={{ height }}>
          <div className="relative w-14 shrink-0">
            {hours.map((hour, index) => (
              <span
                key={hour}
                className="absolute right-2 -translate-y-1/2 text-[11px] text-muted-foreground"
                style={{ top: index * HOUR_HEIGHT }}
              >
                {index === 0 ? '' : `${String(hour).padStart(2, '0')}:00`}
              </span>
            ))}
          </div>
          {columns.map((column) => (
            <div key={column.staffId} className="relative min-w-48 flex-1 border-l border-border">
              {hours.map((hour, index) => (
                <div
                  key={hour}
                  className="absolute inset-x-0 border-t border-border/60"
                  style={{ top: index * HOUR_HEIGHT }}
                />
              ))}
              {column.blocks.map((block) => (
                <AppLink
                  key={block.item.id}
                  href={detailsHref(block.appointment, 'day', date)}
                  title={`${formatTimeRange(block.item.startAt, block.item.endAt)} · ${block.appointment.customerName} · ${block.item.serviceName} · ${block.appointment.code} · ${appointmentStatusLabels[block.appointment.status]}`}
                  className={cn(
                    'absolute overflow-hidden rounded-[8px] border border-white/70 px-2 text-[11px] leading-none no-underline shadow-sm transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    block.end - block.start >= 30 && 'py-1 leading-tight',
                    appointmentStatusTone[block.appointment.status],
                    !isActiveStatus(block.appointment.status) && 'line-through opacity-60',
                  )}
                  style={{
                    top: (block.start - firstHour * 60) * MINUTE + 1,
                    height: (block.end - block.start) * MINUTE - 2,
                    left: `calc(${(100 / block.lanes) * block.lane}% + 2px)`,
                    width: `calc(${100 / block.lanes}% - 4px)`,
                  }}
                >
                  <span className="block font-semibold">
                    {formatTimeRange(block.item.startAt, block.item.endAt)}
                  </span>
                  <span className="block truncate font-medium">
                    {block.appointment.customerName}
                  </span>
                  <span className="block truncate">{block.item.serviceName}</span>
                </AppLink>
              ))}
            </div>
          ))}
          {date === today && nowTop > 0 && nowTop < height && (
            <div
              aria-hidden
              className="pointer-events-none absolute left-14 right-0 border-t-2 border-rose-500"
              style={{ top: nowTop }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function WeekBoard({
  days,
  appointments,
  today,
  date,
}: {
  days: string[];
  appointments: Appointment[];
  today: string;
  date: string;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-7 lg:gap-2">
      {days.map((day) => {
        const list = sortByStart(appointments.filter((item) => vnDate(item.startAt) === day));
        return (
          <section
            key={day}
            aria-label={formatDayLabel(day)}
            className={cn(
              'min-w-0 rounded-[10px] border border-border bg-muted/30 p-2',
              day === today && 'border-primary bg-secondary/30',
            )}
          >
            <h3 className="flex items-center justify-between px-1 pb-2 text-xs font-semibold">
              <span>{formatShortDay(day)}</span>
              <span className="text-muted-foreground">{list.length}</span>
            </h3>
            {list.length === 0 ? (
              <p className="px-1 pb-1 text-xs text-muted-foreground">Không có lịch</p>
            ) : (
              <ol className="space-y-1.5">
                {list.map((appointment) => (
                  <li key={appointment.id}>
                    <AppLink
                      href={detailsHref(appointment, 'week', date)}
                      className={cn(
                        'block rounded-[8px] border border-border bg-white px-2 py-1.5 text-xs no-underline transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        !isActiveStatus(appointment.status) && 'opacity-60',
                      )}
                    >
                      <span className="flex items-center justify-between gap-1">
                        <span className="font-semibold text-foreground">
                          {formatTimeRange(appointment.startAt, appointment.endAt)}
                        </span>
                        <span
                          className={cn(
                            'size-2 shrink-0 rounded-full',
                            STATUS_DOT[appointment.status],
                          )}
                          aria-hidden
                        />
                      </span>
                      <span className="block truncate font-medium text-foreground">
                        {appointment.customerName}
                      </span>
                      <span className="block truncate text-muted-foreground">
                        {serviceSummary(appointment)}
                      </span>
                      <span className="sr-only">{appointmentStatusLabels[appointment.status]}</span>
                    </AppLink>
                  </li>
                ))}
              </ol>
            )}
          </section>
        );
      })}
    </div>
  );
}
