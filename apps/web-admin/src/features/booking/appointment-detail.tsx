import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  ArrowLeft,
  Ban,
  CalendarClock,
  CircleAlert,
  CircleCheck,
  History as HistoryIcon,
  LogIn,
  ReceiptText,
  RotateCw,
  UserX,
} from 'lucide-react';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Label } from '../../components/ui/label';
import { Skeleton } from '../../components/ui/skeleton';
import { navigate } from '../../lib/auth';
import { bookingAdminApi, type Appointment, type Cancellation } from './api';
import { describeError, errorText, hasCode, isConflict, isRetryable } from './errors';
import {
  formatDateTime,
  formatDayLabel,
  formatTimeRange,
  formatVnd,
  isDateKey,
  isUuid,
  shortId,
  todayVn,
  vnDate,
} from './format';
import { useIdempotencyKeys } from './idempotency';
import { ItemStatusControl } from './item-status';
import { causeLabels, historyStatusLabel, type CancellationCause } from './labels';
import { ReschedulePanel } from './reschedule-panel';
import {
  AppLink,
  EmptyBlock,
  ErrorBlock,
  FieldError,
  ItemStatusBadge,
  LoadingBlock,
  Pager,
  StatusBadge,
  tableHeadClass,
  textAreaClass,
} from './ui';
import { useLoad } from './use-async';

type Panel = 'reschedule' | 'cancel' | 'no-show' | null;
type Notice = { tone: 'success' | 'error'; text: string } | null;

export const checkoutHref = (appointmentId: string) =>
  `/checkout?appointmentId=${encodeURIComponent(appointmentId)}`;

/** BR12: checkout khi đang phục vụ, có ≥1 item không hủy và mọi item không hủy đã DONE. */
export function canCheckOut(appointment: Appointment): boolean {
  const active = appointment.items.filter((item) => item.status !== 'CANCELLED');
  return (
    appointment.status === 'IN_PROGRESS' &&
    active.length > 0 &&
    active.every((item) => item.status === 'DONE')
  );
}

function readCreated() {
  return new URLSearchParams(location.search).get('created') === '1';
}

export function AppointmentDetail({
  branchId,
  appointmentId,
}: {
  branchId: string;
  appointmentId: string;
}) {
  if (!isUuid(appointmentId))
    return (
      <Alert variant="destructive">
        <CircleAlert />
        <span>
          Mã lịch hẹn không hợp lệ. <AppLink href="/booking/calendar">Về lịch hẹn</AppLink>
        </span>
      </Alert>
    );
  return (
    <AppointmentView
      key={`${branchId}/${appointmentId}`}
      branchId={branchId}
      appointmentId={appointmentId}
    />
  );
}

function AppointmentView({ branchId, appointmentId }: { branchId: string; appointmentId: string }) {
  const { state, reload, setData } = useLoad(
    () => bookingAdminApi.appointment(branchId, appointmentId),
    `${branchId}/${appointmentId}`,
  );
  const [historyRound, setHistoryRound] = useState(0);
  const latestVersion = useRef(0);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<Notice>(() =>
    readCreated() ? { tone: 'success', text: 'Đã đặt lịch và xác nhận cho khách.' } : null,
  );
  useEffect(() => {
    if (readCreated()) history.replaceState(null, '', location.pathname);
  }, []);

  if (state.status === 'loading' || state.status === 'idle')
    return (
      <div role="status" className="space-y-4">
        <Skeleton className="h-10 w-80" />
        <Skeleton className="h-48 w-full" />
        <span className="sr-only">Đang tải lịch hẹn…</span>
      </div>
    );
  if (state.status === 'error')
    return (
      <div className="space-y-4">
        <BackLink />
        <ErrorBlock error={state.error} onRetry={reload} />
      </div>
    );
  const appointment = state.data;
  function changed(next: Appointment, message?: string) {
    // Hai KTV có thể hoàn tất hai item cùng lúc; thứ tự HTTP trả về có thể khác thứ tự commit.
    if (next.version < Math.max(appointment.version, latestVersion.current)) return;
    latestVersion.current = next.version;
    setData(next);
    setHistoryRound((value) => value + 1);
    if (message) setNotice({ tone: 'success', text: message });
  }
  async function refresh() {
    setRefreshing(true);
    try {
      changed(await bookingAdminApi.appointment(branchId, appointmentId));
    } catch (error) {
      const { status, message } = describeError(error);
      if (status === 401 || status === 403 || status === 404) reload();
      else setNotice({ tone: 'error', text: message });
    } finally {
      setRefreshing(false);
    }
  }
  return (
    <div className="space-y-6">
      <BackLink date={vnDate(appointment.startAt)} />
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Lịch hẹn {appointment.code}
          </p>
          <h1 className="font-heading text-2xl font-semibold tracking-tight">
            {appointment.customerName}
          </h1>
          <p className="text-sm text-muted-foreground">
            {formatDayLabel(vnDate(appointment.startAt))} ·{' '}
            {formatTimeRange(appointment.startAt, appointment.endAt)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge status={appointment.status} className="px-3 py-1 text-xs" />
          <Button
            variant="ghost"
            size="sm"
            disabled={refreshing}
            onClick={() => {
              setNotice(null);
              void refresh();
            }}
            aria-label="Tải lại chi tiết lịch hẹn"
          >
            <RotateCw aria-hidden />
          </Button>
        </div>
      </header>
      {notice && (
        <Alert variant={notice.tone === 'success' ? 'success' : 'destructive'}>
          {notice.tone === 'success' ? <CircleCheck /> : <CircleAlert />}
          <span>{notice.text}</span>
        </Alert>
      )}
      <Lifecycle
        key={appointment.status}
        branchId={branchId}
        appointment={appointment}
        onChanged={changed}
        onConflict={refresh}
        onNotice={setNotice}
      />
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">Dịch vụ</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead>
                <tr className={tableHeadClass}>
                  <th scope="col" className="rounded-l-lg px-3 py-3">
                    Dịch vụ
                  </th>
                  <th scope="col" className="px-3 py-3">
                    KTV
                  </th>
                  <th scope="col" className="px-3 py-3">
                    Thời gian
                  </th>
                  <th scope="col" className="px-3 py-3 text-right">
                    Đơn giá
                  </th>
                  <th scope="col" className="px-3 py-3">
                    Trạng thái
                  </th>
                  <th scope="col" className="rounded-r-lg px-3 py-3">
                    <span className="sr-only">Thao tác</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {appointment.items.map((item) => (
                  <tr key={item.id} className="border-b border-border/60 last:border-0">
                    <td className="px-3 py-3 font-medium">{item.serviceName}</td>
                    <td className="px-3 py-3">{item.staffName}</td>
                    <td className="px-3 py-3">{formatTimeRange(item.startAt, item.endAt)}</td>
                    <td className="px-3 py-3 text-right">{formatVnd(item.unitPrice)}</td>
                    <td className="px-3 py-3">
                      <ItemStatusBadge status={item.status} />
                    </td>
                    <td className="px-3 py-3">
                      <ItemStatusControl
                        key={item.status}
                        item={item}
                        appointmentStatus={appointment.status}
                        send={(status, key) =>
                          bookingAdminApi.setItemStatus(
                            branchId,
                            appointment.id,
                            item.id,
                            status,
                            key,
                          )
                        }
                        onChanged={(next) => changed(next)}
                        onConflict={refresh}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {appointment.note && (
            <p className="mt-4 rounded-[10px] bg-muted/40 p-3 text-sm">
              <span className="font-semibold">Ghi chú: </span>
              {appointment.note}
            </p>
          )}
          <p className="mt-3 text-xs text-muted-foreground">
            Đơn giá đã chốt lúc đặt lịch. Hóa đơn (kèm VAT) do hệ thống thu ngân lập sau khi hoàn
            tất.
          </p>
        </CardContent>
      </Card>
      <HistorySection branchId={branchId} appointmentId={appointment.id} round={historyRound} />
    </div>
  );
}

function BackLink({ date }: { date?: string }) {
  const origin = new URLSearchParams(location.search);
  const originDate = origin.get('date');
  const hasOrigin = isDateKey(originDate);
  const day = hasOrigin ? originDate : date;
  const view = hasOrigin && origin.get('view') === 'week' ? 'week' : 'day';
  return (
    <AppLink
      href={day ? `/booking/calendar?view=${view}&date=${day}` : '/booking/calendar'}
      className="inline-flex items-center gap-1 text-sm font-medium text-primary"
    >
      <ArrowLeft className="size-4" aria-hidden /> Lịch hẹn chi nhánh
    </AppLink>
  );
}

function Lifecycle({
  branchId,
  appointment,
  onChanged,
  onConflict,
  onNotice,
}: {
  branchId: string;
  appointment: Appointment;
  onChanged: (appointment: Appointment, message?: string) => void;
  onConflict: () => Promise<void>;
  onNotice: (notice: Notice) => void;
}) {
  const keys = useIdempotencyKeys();
  const busy = useRef(false);
  const [running, setRunning] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const reference = { id: appointment.id, branchId };
  const started = useStartReached(appointment.startAt);

  async function reportError(error: unknown) {
    onNotice({ tone: 'error', text: errorText(error) });
    if (hasCode(error, 'IDEMPOTENCY_CONFLICT')) keys.reset();
    if (isConflict(error) && !isRetryable(error)) await onConflict();
  }

  async function run(
    name: string,
    body: object,
    call: (key: string) => Promise<Appointment>,
    success: string,
  ): Promise<boolean> {
    if (busy.current) return false;
    busy.current = true;
    setRunning(name);
    onNotice(null);
    try {
      const next = await call(keys.keyFor({ name, ...reference, ...body }));
      keys.reset();
      onChanged(next, success);
      return true;
    } catch (error) {
      await reportError(error);
      return false;
    } finally {
      busy.current = false;
      setRunning(null);
    }
  }

  async function checkOut() {
    if (busy.current) return;
    busy.current = true;
    setRunning('check-out');
    onNotice(null);
    try {
      await bookingAdminApi.checkOut(
        branchId,
        appointment.id,
        keys.keyFor({ name: 'check-out', ...reference }),
      );
      keys.reset();
      // 202: hóa đơn tạo bất đồng bộ; màn thu ngân poll theo appointmentId (Member-5).
      navigate(checkoutHref(appointment.id));
    } catch (error) {
      await reportError(error);
    } finally {
      busy.current = false;
      setRunning(null);
    }
  }

  let actions: ReactNode = null;
  if (appointment.status === 'CONFIRMED')
    actions = (
      <>
        <Button
          disabled={running !== null}
          onClick={() =>
            run(
              'check-in',
              {},
              (key) => bookingAdminApi.checkIn(branchId, appointment.id, key),
              'Đã check-in. Bắt đầu cập nhật từng dịch vụ khi thực hiện.',
            )
          }
        >
          <LogIn /> {running === 'check-in' ? 'Đang check-in…' : 'Check-in'}
        </Button>
        <Button
          variant="outline"
          disabled={running !== null}
          onClick={() => setPanel('reschedule')}
        >
          <CalendarClock /> Đổi giờ
        </Button>
        <Button variant="outline" disabled={running !== null} onClick={() => setPanel('cancel')}>
          <Ban /> Hủy lịch
        </Button>
        <Button
          variant="ghost"
          disabled={running !== null || !started}
          title={started ? undefined : 'Chỉ đánh dấu khi đã tới giờ hẹn'}
          onClick={() => setPanel('no-show')}
        >
          <UserX /> Khách không đến
        </Button>
      </>
    );
  else if (appointment.status === 'IN_PROGRESS') {
    const ready = canCheckOut(appointment);
    actions = (
      <div className="space-y-2">
        <Button disabled={!ready || running !== null} onClick={checkOut}>
          <ReceiptText />{' '}
          {running === 'check-out' ? 'Đang hoàn tất…' : 'Hoàn tất và chuyển thu ngân'}
        </Button>
        {!ready && (
          <p className="text-xs text-muted-foreground">
            Cần chuyển mọi dịch vụ sang “Đã xong” trước khi hoàn tất lịch hẹn.
          </p>
        )}
      </div>
    );
  } else if (appointment.status === 'COMPLETED')
    actions = (
      <Button asChild>
        <AppLink href={checkoutHref(appointment.id)}>
          <ReceiptText /> Mở thu ngân
        </AppLink>
      </Button>
    );
  else
    actions = (
      <p className="text-sm text-muted-foreground">
        Lịch hẹn đã kết thúc ({appointment.status === 'NO_SHOW' ? 'khách không đến' : 'đã hủy'}),
        không còn thao tác.
      </p>
    );

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-lg">Thao tác</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {!panel && <div className="flex flex-wrap gap-2">{actions}</div>}
        {panel === 'reschedule' && appointment.status === 'CONFIRMED' && (
          <ReschedulePanel
            appointment={appointment}
            loadSlots={(date) => bookingAdminApi.rescheduleSlots(branchId, appointment.id, date)}
            submit={(input, key) =>
              bookingAdminApi.reschedule(branchId, appointment.id, input, key)
            }
            onDone={(next) => {
              setPanel(null);
              onChanged(next, 'Đã đổi giờ hẹn.');
            }}
            onCancel={() => setPanel(null)}
            onConflict={onConflict}
            today={todayVn()}
          />
        )}
        {panel === 'cancel' && appointment.status === 'CONFIRMED' && (
          <CancelForm
            pending={running === 'cancel'}
            onCancel={() => setPanel(null)}
            onSubmit={async (input) => {
              const ok = await run(
                'cancel',
                input,
                (key) => bookingAdminApi.cancel(branchId, appointment.id, input, key),
                'Đã hủy lịch hẹn và nhả chỗ.',
              );
              if (ok) setPanel(null);
            }}
          />
        )}
        {panel === 'no-show' && appointment.status === 'CONFIRMED' && (
          <div
            role="group"
            aria-label="Xác nhận khách không đến"
            className="space-y-3 rounded-[10px] border border-rose-200 bg-rose-50/60 p-4"
          >
            <p className="text-sm">
              Đánh dấu khách không đến? Lịch kết thúc, các dịch vụ chưa làm bị hủy và chỗ được nhả.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="destructive"
                disabled={running !== null}
                onClick={async () => {
                  const ok = await run(
                    'no-show',
                    {},
                    (key) => bookingAdminApi.noShow(branchId, appointment.id, key),
                    'Đã ghi nhận khách không đến.',
                  );
                  if (ok) setPanel(null);
                }}
              >
                {running === 'no-show' ? 'Đang lưu…' : 'Xác nhận khách không đến'}
              </Button>
              <Button variant="ghost" disabled={running !== null} onClick={() => setPanel(null)}>
                Thôi
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function useStartReached(startAt: string) {
  const [now, setNow] = useState(Date.now);
  const remaining = Date.parse(startAt) - now;
  useEffect(() => {
    if (remaining <= 0) return;
    // Kiểm tra lại sau tối đa một ngày để không vượt giới hạn timer của trình duyệt.
    const delay = Math.min(Math.max(0, Date.parse(startAt) - Date.now()), 86_400_000);
    const timer = window.setTimeout(() => setNow(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [startAt, remaining]);
  return remaining <= 0;
}

function CancelForm({
  pending,
  onSubmit,
  onCancel,
}: {
  pending: boolean;
  onSubmit: (input: Cancellation) => void;
  onCancel: () => void;
}) {
  const [cause, setCause] = useState<CancellationCause | null>(null);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<{ cause?: string; reason?: string }>({});
  function submit(event: FormEvent) {
    event.preventDefault();
    const text = reason.trim();
    const next = {
      cause: cause ? undefined : 'Chọn nguyên nhân hủy.',
      reason: text.length >= 1 && text.length <= 500 ? undefined : 'Nhập lý do hủy (1–500 ký tự).',
    };
    setErrors(next);
    if (next.cause || next.reason || !cause) return;
    onSubmit({ cause, reason: text });
  }
  return (
    <form
      onSubmit={submit}
      noValidate
      aria-label="Hủy lịch hẹn"
      className="space-y-4 rounded-[10px] border border-rose-200 bg-rose-50/60 p-4"
    >
      <fieldset
        disabled={pending}
        className="space-y-2"
        aria-describedby={errors.cause ? 'cancel-cause-error' : undefined}
      >
        <legend className="text-xs font-semibold">Nguyên nhân hủy</legend>
        <div className="flex flex-wrap gap-4">
          {(Object.keys(causeLabels) as CancellationCause[]).map((value) => (
            <label key={value} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="cancel-cause"
                value={value}
                checked={cause === value}
                onChange={() => setCause(value)}
                className="size-4 accent-[var(--color-primary)]"
              />
              {causeLabels[value]}
            </label>
          ))}
        </div>
        <FieldError id="cancel-cause-error">{errors.cause}</FieldError>
        {cause === 'BRANCH' && (
          <p className="text-xs text-muted-foreground">
            Lỗi từ phía chi nhánh (ví dụ KTV nghỉ đột xuất) không tính phí cho khách.
          </p>
        )}
      </fieldset>
      <div className="space-y-1.5">
        <Label htmlFor="cancel-reason">Lý do</Label>
        <textarea
          id="cancel-reason"
          rows={2}
          maxLength={500}
          disabled={pending}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          className={textAreaClass}
          aria-invalid={errors.reason ? true : undefined}
          aria-describedby={errors.reason ? 'cancel-reason-error' : undefined}
        />
        <FieldError id="cancel-reason-error">{errors.reason}</FieldError>
      </div>
      <p className="text-xs text-muted-foreground">
        Phí hủy và tiền hoàn: 0 đ (chưa áp dụng đặt cọc).
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="destructive" disabled={pending}>
          {pending ? 'Đang hủy…' : 'Xác nhận hủy lịch'}
        </Button>
        <Button type="button" variant="ghost" disabled={pending} onClick={onCancel}>
          Thôi
        </Button>
      </div>
    </form>
  );
}

function HistorySection({
  branchId,
  appointmentId,
  round,
}: {
  branchId: string;
  appointmentId: string;
  round: number;
}) {
  const [page, setPage] = useState(1);
  const { state, reload } = useLoad(
    () => bookingAdminApi.history(branchId, appointmentId, { page, pageSize: 50 }),
    `${branchId}/${appointmentId}/${round}/${page}`,
  );
  let body;
  if (state.status === 'loading' || state.status === 'idle')
    body = <LoadingBlock label="Đang tải lịch sử…" rows={2} />;
  else if (state.status === 'error') body = <ErrorBlock error={state.error} onRetry={reload} />;
  else if (state.data.items.length === 0)
    body = <EmptyBlock>Chưa có lịch sử trạng thái.</EmptyBlock>;
  else
    body = (
      <ol className="space-y-3">
        {state.data.items.map((entry) => (
          <li key={entry.id} className="flex gap-3 text-sm">
            <span className="mt-1.5 size-2 shrink-0 rounded-full bg-primary" aria-hidden />
            <div>
              <p className="font-medium">
                {historyStatusLabel(entry.fromStatus)} → {historyStatusLabel(entry.toStatus)}
              </p>
              <p className="text-xs text-muted-foreground">
                {formatDateTime(entry.changedAt)} · Người thao tác{' '}
                <span className="font-mono" title={entry.changedBy}>
                  {shortId(entry.changedBy)}
                </span>
              </p>
              {entry.reason && <p className="text-xs">Lý do: {entry.reason}</p>}
            </div>
          </li>
        ))}
      </ol>
    );
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-lg">
          <HistoryIcon className="size-5 text-primary" aria-hidden /> Lịch sử trạng thái
        </CardTitle>
      </CardHeader>
      <CardContent>
        {body}
        {state.status === 'ready' && (
          <Pager
            page={state.data.page}
            pageSize={state.data.pageSize}
            total={state.data.total}
            onPage={setPage}
          />
        )}
      </CardContent>
    </Card>
  );
}
