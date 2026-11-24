import { useRef, useState } from 'react';
import { CircleCheck, Play } from 'lucide-react';
import { Button } from '../../components/ui/button';
import type { Appointment, ItemStatus } from './api';
import { errorText, hasCode, isConflict, isRetryable } from './errors';
import { useIdempotencyKeys } from './idempotency';
import type { AppointmentStatus, ItemStatus as AnyItemStatus } from './labels';

/**
 * BR12: item PENDING → IN_PROGRESS → DONE, chỉ khi lịch đang IN_PROGRESS (sau check-in). Đây là
 * nguồn duy nhất của luồng item ở UI: quầy (BM/RC) và màn /my-schedule của KTV (feature
 * workforce, Member-3) cùng dùng, không chép lại state machine. Server vẫn kiểm lại dưới khóa.
 */
export function nextItemStatus(
  item: { status: AnyItemStatus },
  appointmentStatus: AppointmentStatus,
): ItemStatus | null {
  if (appointmentStatus !== 'IN_PROGRESS') return null;
  if (item.status === 'PENDING') return 'IN_PROGRESS';
  if (item.status === 'IN_PROGRESS') return 'DONE';
  return null;
}

export const itemActionLabels: Record<ItemStatus, string> = {
  IN_PROGRESS: 'Bắt đầu',
  DONE: 'Hoàn tất',
};

export interface ItemStatusControlProps {
  item: { id: string; status: AnyItemStatus; serviceName: string };
  appointmentStatus: AppointmentStatus;
  /** Gửi lệnh với Idempotency-Key do control quản lý (bấm lặp dùng lại cùng key). */
  send: (status: ItemStatus, idempotencyKey: string) => Promise<Appointment>;
  onChanged: (appointment: Appointment) => void;
  /** 409 (trạng thái đã đổi ở nơi khác): nơi dùng tải lại dữ liệu. */
  onConflict?: () => void;
  size?: 'sm' | 'default';
}

/** Nút chuyển bước kế tiếp của một item; không hiện gì khi item không còn bước hợp lệ. */
export function ItemStatusControl({
  item,
  appointmentStatus,
  send,
  onChanged,
  onConflict,
  size = 'sm',
}: ItemStatusControlProps) {
  const keys = useIdempotencyKeys();
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const next = nextItemStatus(item, appointmentStatus);
  if (!next) return null;
  const target = next;
  async function run() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError('');
    const key = keys.keyFor({ itemId: item.id, from: item.status, to: target });
    try {
      const appointment = await send(target, key);
      keys.reset();
      onChanged(appointment);
    } catch (cause) {
      setError(errorText(cause));
      if (hasCode(cause, 'IDEMPOTENCY_CONFLICT')) keys.reset();
      if (isConflict(cause) && !isRetryable(cause)) await onConflict?.();
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  const Icon = target === 'DONE' ? CircleCheck : Play;
  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        size={size}
        variant={target === 'DONE' ? 'default' : 'secondary'}
        disabled={pending}
        onClick={run}
        aria-label={`${itemActionLabels[target]} ${item.serviceName}`}
      >
        <Icon /> {pending ? 'Đang lưu…' : itemActionLabels[target]}
      </Button>
      {error && (
        <p role="alert" className="max-w-[16rem] text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
