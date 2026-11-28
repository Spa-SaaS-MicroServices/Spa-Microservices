// Giữ file này giống hệt ở web-admin và web-client (quầy đổi lịch và khách tự đổi lịch).
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CalendarClock, CircleAlert, Info } from 'lucide-react';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Label } from '../../components/ui/label';
import type { Appointment, Reschedule, SlotList } from './api';
import { describeError, errorText, hasCode } from './errors';
import { formatClock, formatDayLabel, todayVn, vnDate } from './format';
import { useIdempotencyKeys } from './idempotency';
import {
  DateStrip,
  EmptyBlock,
  ErrorBlock,
  FieldError,
  LoadingBlock,
  SlotGrid,
  textAreaClass,
} from './ui';
import { useLoad } from './use-async';

/**
 * BR13: đổi giờ giữ nguyên danh sách dịch vụ và giá đã đặt; slot tính bỏ qua chỗ của chính lịch
 * này. 409 → giữ ngày/lý do, bỏ giờ đã mất và tải lại slot; lịch cũ vẫn nguyên.
 */
export function ReschedulePanel({
  appointment,
  loadSlots,
  submit,
  onDone,
  onCancel,
  onConflict,
  onForbidden,
  today = todayVn(),
}: {
  appointment: Appointment;
  loadSlots: (date: string) => Promise<SlotList>;
  submit: (input: Reschedule, idempotencyKey: string) => Promise<Appointment>;
  onDone: (appointment: Appointment) => void;
  onCancel: () => void;
  /** Lỗi trạng thái (không phải slot): nơi dùng tải lại lịch hẹn. */
  onConflict?: () => void;
  /** Khách vừa qua cửa sổ tự thao tác: nơi dùng tải lại preview. */
  onForbidden?: () => void;
  today?: string;
}) {
  const current = vnDate(appointment.startAt);
  const [date, setDate] = useState(current >= today ? current : today);
  const [startAt, setStartAt] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState('');
  const [failure, setFailure] = useState('');
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const keys = useIdempotencyKeys();
  const slotKey = `${appointment.id}/${appointment.version}/${date}`;
  const slots = useLoad(() => loadSlots(date), slotKey);
  useEffect(() => setStartAt(null), [slotKey]);

  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (busy.current || !startAt) return;
    const text = reason.trim();
    if (text.length < 1 || text.length > 500) {
      setReasonError('Nhập lý do đổi lịch (1–500 ký tự).');
      return;
    }
    setReasonError('');
    const input: Reschedule = {
      date,
      startAt,
      // P0 giữ đúng tập dịch vụ theo thứ tự đã đặt; hệ thống xếp KTV/tài nguyên ở ngày mới.
      items: appointment.items.map((item) => ({ serviceId: item.serviceId })),
      reason: text,
    };
    busy.current = true;
    setPending(true);
    setFailure('');
    try {
      const updated = await submit(
        input,
        keys.keyFor({ id: appointment.id, version: appointment.version, ...input }),
      );
      keys.reset();
      onDone(updated);
    } catch (error) {
      setFailure(errorText(error));
      if (hasCode(error, 'SLOT_TAKEN', 'PLANNING_DAY_NOT_PUBLISHED')) {
        setStartAt(null);
        slots.reload();
      } else if (hasCode(error, 'APPOINTMENT_INVALID_TRANSITION')) onConflict?.();
      else if (hasCode(error, 'CANCELLATION_WINDOW_CLOSED')) onForbidden?.();
      else if (hasCode(error, 'IDEMPOTENCY_CONFLICT')) keys.reset();
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  let slotView;
  if (slots.state.status === 'loading' || slots.state.status === 'idle')
    slotView = <LoadingBlock label="Đang tìm giờ trống…" rows={2} />;
  else if (slots.state.status === 'error')
    slotView = hasCode(slots.state.error, 'PLANNING_DAY_NOT_PUBLISHED') ? (
      <Alert>
        <Info />
        <span>{describeError(slots.state.error).message}</span>
      </Alert>
    ) : (
      <ErrorBlock error={slots.state.error} onRetry={slots.reload} />
    );
  else if (slots.state.data.items.length === 0)
    slotView = <EmptyBlock>Không còn giờ trống trong {formatDayLabel(date)}.</EmptyBlock>;
  else
    slotView = (
      <SlotGrid
        slots={slots.state.data.items}
        selected={startAt}
        disabled={pending}
        onSelect={(value) => {
          setFailure('');
          setStartAt(value);
        }}
      />
    );

  return (
    <form
      onSubmit={confirm}
      noValidate
      aria-label="Đổi lịch hẹn"
      className="space-y-5 rounded-[10px] border border-primary/30 bg-white p-4"
    >
      <div>
        <h3 className="flex items-center gap-2 font-heading text-base font-semibold">
          <CalendarClock className="size-4 text-primary" aria-hidden /> Đổi giờ hẹn
        </h3>
        <p className="text-xs text-muted-foreground">
          Giữ nguyên dịch vụ và đơn giá đã đặt; KTV và tài nguyên có thể thay đổi theo ngày mới.
          Lịch hiện tại: {formatDayLabel(current)} lúc {formatClock(appointment.startAt)}.
        </p>
      </div>
      <DateStrip
        id={`reschedule-date-${appointment.id}`}
        value={date}
        min={today}
        disabled={pending}
        onChange={setDate}
      />
      {slotView}
      <div className="space-y-1.5">
        <Label htmlFor={`reschedule-reason-${appointment.id}`}>Lý do đổi lịch</Label>
        <textarea
          id={`reschedule-reason-${appointment.id}`}
          rows={2}
          maxLength={500}
          value={reason}
          disabled={pending}
          onChange={(event) => setReason(event.target.value)}
          className={textAreaClass}
          aria-invalid={reasonError ? true : undefined}
          aria-describedby={reasonError ? `reschedule-reason-${appointment.id}-error` : undefined}
        />
        <FieldError id={`reschedule-reason-${appointment.id}-error`}>{reasonError}</FieldError>
      </div>
      {failure && (
        <Alert variant="destructive">
          <CircleAlert />
          <span>{failure}</span>
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!startAt || pending}>
          {pending
            ? 'Đang đổi lịch…'
            : startAt
              ? `Đổi sang ${formatClock(startAt)}`
              : 'Chọn giờ mới'}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
          Đóng
        </Button>
      </div>
    </form>
  );
}
