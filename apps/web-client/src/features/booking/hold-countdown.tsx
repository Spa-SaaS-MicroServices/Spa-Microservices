import { useEffect, useState } from 'react';
import { Timer } from 'lucide-react';
import { cn } from '../../lib/utils';

/** BR09: hold giữ KTV + tài nguyên 10 phút kể từ lúc server tạo. */
export const HOLD_TTL_MS = 10 * 60_000;

/**
 * Hạn giữ chỗ quy về đồng hồ máy khách (docs/03 mục 4): đếm theo `expiresAt` của server và bù
 * lệch đồng hồ bằng giờ server lúc nhận phản hồi. Khi thiếu header Date, hold của key mới
 * được tạo lúc expiresAt − TTL, sớm nhất khi gửi lần đầu. Tính cả thời gian chờ/retry của
 * cùng key để không cộng lại 10 phút khi server trả hold cũ.
 * Server vẫn là authority: xác nhận sau hạn thật trả 409 SLOT_HOLD_EXPIRED và UI quay về chọn giờ.
 */
export function holdDeadline(
  expiresAt: string,
  firstSentAt: number,
  receivedAt: number,
  serverNowAtReceipt?: number,
): number {
  const remaining =
    serverNowAtReceipt === undefined
      ? HOLD_TTL_MS - (receivedAt - firstSentAt)
      : Date.parse(expiresAt) - serverNowAtReceipt;
  return receivedAt + Math.max(0, Math.min(remaining, HOLD_TTL_MS));
}

export function formatRemaining(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

export function useRemaining(deadline: number) {
  const [remaining, setRemaining] = useState(() => deadline - Date.now());
  useEffect(() => {
    setRemaining(deadline - Date.now());
    const timer = setInterval(() => setRemaining(deadline - Date.now()), 500);
    return () => clearInterval(timer);
  }, [deadline]);
  return Math.max(0, remaining);
}

export function HoldCountdown({ remaining }: { remaining: number }) {
  const expired = remaining <= 0;
  const urgent = remaining < 60_000;
  return (
    <div
      className={cn(
        'flex items-center gap-3 rounded-[10px] border px-4 py-3',
        expired
          ? 'border-destructive/30 bg-destructive/5 text-destructive'
          : urgent
            ? 'border-amber-300 bg-amber-50 text-amber-900'
            : 'border-primary/20 bg-secondary/40 text-secondary-foreground',
      )}
    >
      <Timer className="size-5 shrink-0" aria-hidden />
      <div className="flex-1 text-sm">
        {expired ? (
          <p className="font-semibold">Đã hết thời gian giữ chỗ.</p>
        ) : (
          <p>
            Đang giữ chỗ cho bạn, còn{' '}
            <span className="font-heading text-base font-semibold tabular-nums" aria-hidden>
              {formatRemaining(remaining)}
            </span>
            <span className="sr-only">{Math.ceil(remaining / 60_000)} phút</span>
          </p>
        )}
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/70" aria-hidden>
          <div
            className={cn('h-full rounded-full', urgent ? 'bg-amber-500' : 'bg-primary')}
            style={{ width: `${Math.min(100, (remaining / HOLD_TTL_MS) * 100)}%` }}
          />
        </div>
      </div>
    </div>
  );
}
