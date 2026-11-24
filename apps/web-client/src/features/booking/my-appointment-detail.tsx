import { useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  Ban,
  CalendarClock,
  CircleAlert,
  CircleCheck,
  MapPin,
  PhoneCall,
} from 'lucide-react';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Label } from '../../components/ui/label';
import { Skeleton } from '../../components/ui/skeleton';
import { bookingApi, bookingCatalogApi, type Appointment, type PublicBranch } from './api';
import { errorText, hasCode, isConflict } from './errors';
import { formatDayLabel, formatTimeRange, formatVnd, isUuid, todayVn, vnDate } from './format';
import { useIdempotencyKeys } from './idempotency';
import { ReschedulePanel } from './reschedule-panel';
import { AppLink, ErrorBlock, FieldError, ItemStatusBadge, StatusBadge, textAreaClass } from './ui';
import { loadAllPages, useLoad } from './use-async';

type Notice = { tone: 'success' | 'error'; text: string } | null;

export function MyAppointmentDetail({ appointmentId }: { appointmentId: string }) {
  if (!isUuid(appointmentId))
    return (
      <Alert variant="destructive">
        <CircleAlert />
        <span>
          Mã lịch hẹn không hợp lệ.{' '}
          <AppLink href="/booking/appointments">Về lịch hẹn của tôi</AppLink>
        </span>
      </Alert>
    );
  return <DetailView appointmentId={appointmentId} />;
}

function DetailView({ appointmentId }: { appointmentId: string }) {
  const { state, reload, setData } = useLoad(
    () => bookingApi.myAppointment(appointmentId),
    appointmentId,
  );
  const [notice, setNotice] = useState<Notice>(null);
  const appointment = state.status === 'ready' ? state.data : null;
  const branch = useLoad(
    () =>
      loadAllPages((page) => bookingCatalogApi.branches(appointment!.tenantId, page)).then(
        (result) => result.items.find((item) => item.id === appointment!.branchId) ?? null,
      ),
    appointment ? `${appointment.tenantId}/${appointment.branchId}` : null,
  );

  if (state.status === 'loading' || state.status === 'idle')
    return (
      <div role="status" className="mx-auto max-w-3xl space-y-4">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-48 w-full" />
        <span className="sr-only">Đang tải lịch hẹn…</span>
      </div>
    );
  if (state.status === 'error')
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <BackLink />
        <ErrorBlock error={state.error} onRetry={reload} />
      </div>
    );
  const current = state.data;
  const branchInfo = branch.state.status === 'ready' ? branch.state.data : null;
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <BackLink />
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Lịch hẹn {current.code}
          </p>
          <h1 className="font-heading text-2xl font-semibold tracking-tight">
            {formatDayLabel(vnDate(current.startAt))}
          </h1>
          <p className="text-sm text-muted-foreground">
            {formatTimeRange(current.startAt, current.endAt)}
          </p>
          {branchInfo && (
            <p className="flex items-start gap-1 text-sm text-muted-foreground">
              <MapPin className="mt-0.5 size-4 shrink-0" aria-hidden />
              {branchInfo.name} — {branchInfo.address}
            </p>
          )}
        </div>
        <StatusBadge status={current.status} className="self-start px-3 py-1 text-xs" />
      </header>
      {notice && (
        <Alert variant={notice.tone === 'success' ? 'success' : 'destructive'}>
          {notice.tone === 'success' ? <CircleCheck /> : <CircleAlert />}
          <span>{notice.text}</span>
        </Alert>
      )}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">Dịch vụ</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="divide-y divide-border">
            {current.items.map((item) => (
              <li
                key={item.id}
                className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <p className="font-medium">{item.serviceName}</p>
                  <p className="text-xs text-muted-foreground">
                    {formatTimeRange(item.startAt, item.endAt)} · {item.staffName}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-sm font-semibold">{formatVnd(item.unitPrice)}</span>
                  <ItemStatusBadge status={item.status} />
                </div>
              </li>
            ))}
          </ul>
          {current.note && (
            <p className="mt-3 rounded-[10px] bg-muted/40 p-3 text-sm">
              <span className="font-semibold">Ghi chú: </span>
              {current.note}
            </p>
          )}
        </CardContent>
      </Card>
      {current.status === 'CONFIRMED' ? (
        <SelfService
          key={current.version}
          appointment={current}
          branch={branchInfo}
          onChanged={(next, message) => {
            setData(next);
            setNotice({ tone: 'success', text: message });
          }}
          onNotice={setNotice}
          onConflict={reload}
        />
      ) : current.status === 'COMPLETED' ? (
        <Button asChild variant="outline">
          <AppLink href={`/checkout/invoices?appointmentId=${encodeURIComponent(current.id)}`}>
            Xem hóa đơn của tôi
          </AppLink>
        </Button>
      ) : (
        <p className="text-sm text-muted-foreground">
          {current.status === 'IN_PROGRESS'
            ? 'Lịch hẹn đang được phục vụ tại spa.'
            : 'Lịch hẹn đã kết thúc, không còn thao tác.'}
        </p>
      )}
    </div>
  );
}

function BackLink() {
  return (
    <AppLink
      href="/booking/appointments"
      className="inline-flex items-center gap-1 text-sm font-medium text-primary"
    >
      <ArrowLeft className="size-4" aria-hidden /> Lịch hẹn của tôi
    </AppLink>
  );
}

/** BR11: tự đổi/hủy khi còn ≥ cửa sổ của spa; ít hơn → hướng dẫn liên hệ chi nhánh. */
function SelfService({
  appointment,
  branch,
  onChanged,
  onNotice,
  onConflict,
}: {
  appointment: Appointment;
  branch: PublicBranch | null;
  onChanged: (appointment: Appointment, message: string) => void;
  onNotice: (notice: Notice) => void;
  onConflict: () => void;
}) {
  const [round, setRound] = useState(0);
  const [panel, setPanel] = useState<'reschedule' | 'cancel' | null>(null);
  const preview = useLoad(
    () => bookingApi.cancellationPreview(appointment.id),
    `${appointment.id}/${appointment.version}/${round}`,
  );
  const reloadPreview = () => {
    setPanel(null);
    setRound((value) => value + 1);
  };
  let body;
  if (preview.state.status === 'loading' || preview.state.status === 'idle')
    body = <Skeleton className="h-11 w-64" />;
  else if (preview.state.status === 'error')
    body = <ErrorBlock error={preview.state.error} onRetry={preview.reload} />;
  else if (!preview.state.data.canSelfCancel)
    body = (
      <Alert>
        <PhoneCall />
        <span>
          Lịch hẹn còn khoảng{' '}
          {Math.max(0, preview.state.data.hoursUntilStart).toLocaleString('vi-VN')} giờ nữa — đã quá
          thời hạn tự đổi hoặc hủy trực tuyến theo chính sách của spa. Vui lòng liên hệ{' '}
          {branch ? `${branch.name} (${branch.address})` : 'chi nhánh'} để được hỗ trợ.
        </span>
      </Alert>
    );
  else
    body = (
      <div className="space-y-4">
        {panel === null && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setPanel('reschedule')}>
              <CalendarClock /> Đổi giờ
            </Button>
            <Button variant="outline" onClick={() => setPanel('cancel')}>
              <Ban /> Hủy lịch
            </Button>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Phí hủy {formatVnd(preview.state.data.feeAmount)} · Hoàn{' '}
          {formatVnd(preview.state.data.refundAmount)}. Đổi giờ giữ nguyên dịch vụ và giá đã đặt.
        </p>
        {panel === 'reschedule' && (
          <ReschedulePanel
            appointment={appointment}
            loadSlots={(date) => bookingApi.rescheduleSlots(appointment.id, date)}
            submit={(input, key) => bookingApi.reschedule(appointment.id, input, key)}
            onDone={(next) => onChanged(next, 'Đã đổi giờ hẹn.')}
            onCancel={() => setPanel(null)}
            onConflict={onConflict}
            onForbidden={reloadPreview}
            today={todayVn()}
          />
        )}
        {panel === 'cancel' && (
          <CancelMine
            appointment={appointment}
            onCancel={() => setPanel(null)}
            onDone={(next) => onChanged(next, 'Đã hủy lịch hẹn.')}
            onRejected={(message, conflict) => {
              onNotice({ tone: 'error', text: message });
              if (conflict) onConflict();
              else reloadPreview();
            }}
          />
        )}
      </div>
    );
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-lg">Đổi hoặc hủy lịch</CardTitle>
      </CardHeader>
      <CardContent>{body}</CardContent>
    </Card>
  );
}

function CancelMine({
  appointment,
  onCancel,
  onDone,
  onRejected,
}: {
  appointment: Appointment;
  onCancel: () => void;
  onDone: (appointment: Appointment) => void;
  onRejected: (message: string, conflict: boolean) => void;
}) {
  const keys = useIdempotencyKeys();
  const busy = useRef(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy.current) return;
    const text = reason.trim();
    if (text.length < 1 || text.length > 500) {
      setError('Nhập lý do hủy (1–500 ký tự).');
      return;
    }
    setError('');
    busy.current = true;
    setPending(true);
    try {
      const next = await bookingApi.cancel(
        appointment.id,
        text,
        keys.keyFor({ id: appointment.id, version: appointment.version, reason: text }),
      );
      keys.reset();
      onDone(next);
    } catch (failure) {
      if (hasCode(failure, 'IDEMPOTENCY_CONFLICT')) keys.reset();
      if (hasCode(failure, 'APPOINTMENT_INVALID_TRANSITION', 'CANCELLATION_WINDOW_CLOSED'))
        onRejected(errorText(failure), isConflict(failure));
      else setError(errorText(failure));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return (
    <form
      onSubmit={submit}
      noValidate
      aria-label="Hủy lịch hẹn"
      className="space-y-3 rounded-[10px] border border-rose-200 bg-rose-50/60 p-4"
    >
      <div className="space-y-1.5">
        <Label htmlFor="cancel-mine-reason">Lý do hủy</Label>
        <textarea
          id="cancel-mine-reason"
          rows={2}
          maxLength={500}
          value={reason}
          disabled={pending}
          onChange={(event) => setReason(event.target.value)}
          className={textAreaClass}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'cancel-mine-reason-error' : undefined}
        />
        <FieldError id="cancel-mine-reason-error">{error}</FieldError>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="destructive" disabled={pending}>
          {pending ? 'Đang hủy…' : 'Xác nhận hủy lịch'}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
          Giữ lịch
        </Button>
      </div>
    </form>
  );
}
