// Giữ file này giống hệt ở web-admin và web-client: thành phần hiển thị dùng chung của feature
// booking, dựng trên components/ui có sẵn của shell (không thêm component chung mới).
import type { ComponentProps, ReactNode } from 'react';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Inbox,
  RotateCw,
} from 'lucide-react';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Skeleton } from '../../components/ui/skeleton';
import { navigate } from '../../lib/auth';
import { cn } from '../../lib/utils';
import { describeError } from './errors';
import { addDays, formatClock, formatShortDay, minutesOfDayVn } from './format';
import {
  appointmentStatusLabels,
  appointmentStatusTone,
  itemStatusLabels,
  itemStatusTone,
  type AppointmentStatus,
  type ItemStatus,
} from './labels';

/** Route chi tiết lịch hẹn giống nhau ở hai web (quầy và khách). */
export const appointmentHref = (id: string) => `/booking/appointments/${encodeURIComponent(id)}`;

/** Link điều hướng trong SPA (pushState) — giữ phiên trong bộ nhớ thay vì tải lại trang. */
export function AppLink({ href, onClick, ...props }: ComponentProps<'a'> & { href: string }) {
  return (
    <a
      href={href}
      onClick={(event) => {
        onClick?.(event);
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey ||
          props.target
        )
          return;
        event.preventDefault();
        navigate(href);
      }}
      {...props}
    />
  );
}

export function PageHeading({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="space-y-1">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}

export function StatusBadge({
  status,
  className,
}: {
  status: AppointmentStatus;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold',
        appointmentStatusTone[status],
        className,
      )}
    >
      {appointmentStatusLabels[status]}
    </span>
  );
}

export function ItemStatusBadge({ status }: { status: ItemStatus }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold',
        itemStatusTone[status],
      )}
    >
      {itemStatusLabels[status]}
    </span>
  );
}

export function LoadingBlock({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div role="status" className="space-y-2">
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className={cn('h-10', index === rows - 1 ? 'w-2/3' : 'w-full')} />
      ))}
      <span className="sr-only">{label}</span>
    </div>
  );
}

export function ErrorBlock({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div className="space-y-3">
      <Alert variant="destructive">
        <CircleAlert />
        <span>{describeError(error).message}</span>
      </Alert>
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RotateCw /> Thử lại
        </Button>
      )}
    </div>
  );
}

export function EmptyBlock({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-[10px] bg-muted/50 px-4 py-8 text-center text-sm text-muted-foreground">
      <Inbox className="size-6" aria-hidden />
      <p>{children}</p>
      {action}
    </div>
  );
}

export function FieldError({ id, children }: { id: string; children?: string }) {
  if (!children) return null;
  return (
    <p id={id} className="flex items-center gap-1 text-xs text-destructive">
      <CircleAlert className="size-3.5" aria-hidden /> {children}
    </p>
  );
}

const fieldClass =
  'w-full rounded-[10px] border border-input bg-white px-3 py-2 text-sm focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50 aria-invalid:border-destructive';

export function SelectField(props: ComponentProps<'select'>) {
  return <select {...props} className={cn(fieldClass, 'h-10', props.className)} />;
}

const PERIODS = [
  { label: 'Buổi sáng', test: (minutes: number) => minutes < 12 * 60 },
  { label: 'Buổi chiều', test: (minutes: number) => minutes >= 12 * 60 && minutes < 17 * 60 },
  { label: 'Buổi tối', test: (minutes: number) => minutes >= 17 * 60 },
];

/** Nút giờ bắt đầu theo buổi; server đã lọc giờ đủ KTV và mọi tài nguyên. */
export function SlotGrid({
  slots,
  selected,
  onSelect,
  disabled,
}: {
  slots: readonly { startAt: string; endAt: string }[];
  selected: string | null;
  onSelect: (startAt: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-4">
      {PERIODS.map((period) => {
        const inPeriod = slots.filter((slot) => period.test(minutesOfDayVn(slot.startAt)));
        if (inPeriod.length === 0) return null;
        return (
          <div key={period.label} className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {period.label}
            </p>
            <div role="group" aria-label={period.label} className="flex flex-wrap gap-2">
              {inPeriod.map((slot) => {
                const active = slot.startAt === selected;
                return (
                  <button
                    key={slot.startAt}
                    type="button"
                    disabled={disabled}
                    aria-pressed={active}
                    title={`Kết thúc dự kiến ${formatClock(slot.endAt)}`}
                    onClick={() => onSelect(slot.startAt)}
                    className={cn(
                      'h-10 min-w-[4.5rem] rounded-[10px] border px-3 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
                      active
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-input bg-white hover:border-primary hover:text-primary',
                    )}
                  >
                    {formatClock(slot.startAt)}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Chọn ngày nhanh (`count` ngày từ `min`) và ô ngày tùy ý; không cho chọn trước hôm nay. */
export function DateStrip({
  id,
  value,
  min,
  onChange,
  count = 7,
  disabled,
}: {
  id: string;
  value: string;
  min: string;
  onChange: (date: string) => void;
  count?: number;
  disabled?: boolean;
}) {
  const quick = Array.from({ length: count }, (_, index) => addDays(min, index));
  return (
    <div className="space-y-3">
      <div role="group" aria-label="Chọn nhanh ngày" className="flex gap-2 overflow-x-auto pb-1">
        {quick.map((date, index) => (
          <button
            key={date}
            type="button"
            disabled={disabled}
            aria-pressed={date === value}
            onClick={() => onChange(date)}
            className={cn(
              'flex h-14 min-w-[4.25rem] shrink-0 flex-col items-center justify-center rounded-[10px] border px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
              date === value
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-input bg-white hover:border-primary',
            )}
          >
            <span className="font-semibold">
              {index === 0
                ? 'Hôm nay'
                : index === 1
                  ? 'Ngày mai'
                  : formatShortDay(date).split(' ')[0]}
            </span>
            <span>{formatShortDay(date).split(' ')[1]}</span>
          </button>
        ))}
      </div>
      <label htmlFor={id} className="flex items-center gap-2 text-sm">
        <CalendarDays className="size-4 text-primary" aria-hidden />
        <span className="shrink-0 font-medium">Ngày khác</span>
        <input
          id={id}
          type="date"
          min={min}
          value={value}
          disabled={disabled}
          onChange={(event) => {
            if (event.target.value && event.target.value >= min) onChange(event.target.value);
          }}
          className={cn(fieldClass, 'h-10 max-w-[12rem]')}
        />
      </label>
    </div>
  );
}

export function Pager({
  page,
  pageSize,
  total,
  onPage,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages === 1) return null;
  return (
    <nav aria-label="Phân trang" className="flex items-center justify-end gap-2 pt-4 text-sm">
      <Button
        variant="outline"
        size="sm"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
        aria-label="Trang trước"
      >
        <ChevronLeft />
      </Button>
      <span className="text-muted-foreground">
        Trang {page}/{pages}
      </span>
      <Button
        variant="outline"
        size="sm"
        disabled={page >= pages}
        onClick={() => onPage(page + 1)}
        aria-label="Trang sau"
      >
        <ChevronRight />
      </Button>
    </nav>
  );
}

export const tableHeadClass =
  'bg-muted/60 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground';

export const textAreaClass = fieldClass;
