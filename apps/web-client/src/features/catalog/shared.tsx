import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, CircleAlert, RotateCw } from 'lucide-react';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Skeleton } from '../../components/ui/skeleton';
import { ApiError } from '../../lib/session';
import type { OpeningWindow } from './api';

const TIME_ZONE = 'Asia/Ho_Chi_Minh';
const NUMBER = new Intl.NumberFormat('vi-VN');
const DATE_PARTS = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const DATE_TIME = new Intl.DateTimeFormat('vi-VN', {
  timeZone: TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour12: false,
});

/** Integer VND from the server; the client never recomputes prices. */
export const formatVnd = (amount: number) => `${NUMBER.format(amount)} đ`;
export const todayInVietnam = (now = new Date()) => DATE_PARTS.format(now);
export function addDays(date: string, days: number) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
export function formatDateTime(value: string | null): string {
  if (!value) return '—';
  const p = Object.fromEntries(
    DATE_TIME.formatToParts(new Date(value)).map((x) => [x.type, x.value]),
  );
  return `${p.hour}:${p.minute} ${p.day}/${p.month}/${p.year}`;
}
export function formatDate(value: string): string {
  const [y, m, d] = value.split('-');
  return `${d}/${m}/${y}`;
}
/** dayOfWeek 0 = Chủ nhật … 6 = Thứ bảy (contract OpeningWindow). */
export const WEEKDAYS = [
  'Chủ nhật',
  'Thứ hai',
  'Thứ ba',
  'Thứ tư',
  'Thứ năm',
  'Thứ sáu',
  'Thứ bảy',
];

export function WeeklyHours({
  hours,
  emptyLabel = 'Chưa cấu hình',
}: {
  hours: OpeningWindow[];
  emptyLabel?: string;
}) {
  if (hours.length === 0) return <p className="text-xs text-muted-foreground">{emptyLabel}</p>;

  const hoursByDay = new Map(hours.map((window) => [window.dayOfWeek, window]));
  return (
    <dl className="w-full max-w-64 divide-y divide-border rounded-lg border border-border bg-background text-xs">
      {[1, 2, 3, 4, 5, 6, 0].map((day) => {
        const window = hoursByDay.get(day);
        return (
          <div key={day} className="flex items-center justify-between gap-3 px-3 py-1.5">
            <dt className="font-medium">{WEEKDAYS[day]}</dt>
            <dd className="whitespace-nowrap tabular-nums">
              {window ? (
                `${window.open}–${window.close}`
              ) : (
                <span className="text-muted-foreground">Đóng cửa</span>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export const resourceStatusLabels = { AVAILABLE: 'Sẵn sàng', MAINTENANCE: 'Bảo trì' } as const;

export type LoadState<T> =
  { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; error: Error };

/** Loads on mount and whenever `key` changes; stale responses are ignored. */
export function useLoad<T>(load: () => Promise<T>, key: string) {
  const [state, setState] = useState<LoadState<T>>({ status: 'loading' });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let active = true;
    setState({ status: 'loading' });
    load().then(
      (data) => active && setState({ status: 'ready', data }),
      (error: unknown) => active && setState({ status: 'error', error: asError(error) }),
    );
    return () => {
      active = false;
    };
    // `key` names everything `load` depends on.
  }, [key, nonce]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { state, reload };
}

export const asError = (error: unknown) =>
  error instanceof Error ? error : new Error('Đã có lỗi xảy ra. Vui lòng thử lại.');

/** Vietnamese message per contract status; 409 keeps the form, 503 invites a retry. */
export function errorMessage(error: Error): string {
  if (error instanceof ApiError) {
    if (error.code === 'TENANT_SUSPENDED')
      return 'Spa đang tạm ngừng hoạt động nên không thể thay đổi dữ liệu.';
    if (error.code === 'PLANNING_DAY_PUBLISHED')
      return 'Ngày này đã được công bố trước đó; snapshot không thể sửa.';
    if (error.status === 403) return 'Bạn không có quyền xem hoặc thao tác dữ liệu này.';
    if (error.status === 404)
      return 'Không tìm thấy dữ liệu hoặc dữ liệu nằm ngoài phạm vi của bạn.';
    if (error.status === 409)
      return error.message || 'Dữ liệu bị trùng hoặc vừa thay đổi. Vui lòng kiểm tra lại.';
    if (error.status === 503)
      return 'Dịch vụ tạm thời gián đoạn. Dữ liệu bạn nhập vẫn được giữ, hãy thử lại.';
  }
  return error.message || 'Đã có lỗi xảy ra. Vui lòng thử lại.';
}

/**
 * Idempotency-Key for one form submission: stable while the payload is unchanged (double click
 * or retry after 503 reuses it), new as soon as the user edits the form.
 */
export function useIdempotencyKey(payload: unknown) {
  const signature = JSON.stringify(payload);
  return useMemo(() => crypto.randomUUID(), [signature]);
}

export function ListLoading({ label }: { label: string }) {
  return (
    <div role="status" className="space-y-2">
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-2/3" />
      <span className="sr-only">{label}</span>
    </div>
  );
}
export function ListError({ error, onRetry }: { error: Error; onRetry: () => void }) {
  return (
    <div className="space-y-3">
      <ErrorAlert error={error} />
      <Button variant="outline" size="sm" onClick={onRetry}>
        <RotateCw /> Tải lại
      </Button>
    </div>
  );
}
export function ErrorAlert({ error }: { error: Error | string }) {
  return (
    <Alert variant="destructive">
      <CircleAlert />
      <span>{typeof error === 'string' ? error : errorMessage(error)}</span>
    </Alert>
  );
}
export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-[10px] bg-muted/50 px-4 py-8 text-center text-sm text-muted-foreground">
      {children}
    </p>
  );
}
export const tableHeadClass =
  'bg-muted/60 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground';
export const selectClass =
  'h-11 w-full rounded-[10px] border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function Pager(props: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(props.total / props.pageSize));
  if (pages === 1) return null;
  return (
    <nav aria-label="Phân trang" className="flex items-center justify-end gap-2 pt-4 text-sm">
      <Button
        variant="outline"
        size="sm"
        disabled={props.page <= 1}
        onClick={() => props.onPage(props.page - 1)}
        aria-label="Trang trước"
      >
        <ChevronLeft />
      </Button>
      <span className="text-muted-foreground">
        Trang {props.page}/{pages}
      </span>
      <Button
        variant="outline"
        size="sm"
        disabled={props.page >= pages}
        onClick={() => props.onPage(props.page + 1)}
        aria-label="Trang sau"
      >
        <ChevronRight />
      </Button>
    </nav>
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="space-y-1">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      {actions}
    </header>
  );
}

/** Accepts "540000", "540.000" or "540 000" (VN grouping) → digits only. */
export const vndDigits = (raw: string) =>
  /^\d{1,3}([.\s]\d{3})+$/.test(raw) ? raw.replace(/[.\s]/g, '') : raw;
/** Query string with encoded values (ids from the URL are never trusted raw). */
export const query = (values: Record<string, string>) => new URLSearchParams(values).toString();

/** Runs one mutation at a time; exposes the last error so forms stay filled on 409/503. */
export function useSubmit(onConflict?: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const run = useCallback(async <T,>(work: () => Promise<T>): Promise<T | null> => {
    setBusy(true);
    setError(null);
    try {
      return await work();
    } catch (failure) {
      setError(asError(failure));
      // 409: keep the form as typed and refresh the affected list/state (docs/03 §4).
      if (failure instanceof ApiError && failure.status === 409) onConflict?.();
      return null;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run, clear: () => setError(null) };
}

/**
 * Absolute toggle (active/status) with an Idempotency-Key stable per target state, so a retry
 * after 503 or a double click reuses it (docs/03 §4). Disabled while busy.
 */
export function ToggleButton<T>({
  id,
  target,
  label,
  icon,
  action,
  onDone,
}: {
  id: string;
  target: unknown;
  label: string;
  icon?: ReactNode;
  action: (key: string) => Promise<T>;
  onDone: () => void;
}) {
  const submit = useSubmit(onDone);
  const key = useIdempotencyKey({ id, target });
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Button
        variant="outline"
        size="sm"
        disabled={submit.busy}
        onClick={async () => {
          if (await submit.run(() => action(key))) onDone();
        }}
      >
        {icon} {label}
      </Button>
      {submit.error && <ErrorAlert error={submit.error} />}
    </span>
  );
}
