import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../lib/session';

export type LoadState<T> =
  { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; error: unknown };

export function useResource<T>(key: string, load: () => Promise<T>) {
  const [version, setVersion] = useState(0);
  const request = JSON.stringify([key, version]);
  const [result, setResult] = useState<{ request: string; state: LoadState<T> }>();
  useEffect(() => {
    let active = true;
    load().then(
      (data) => {
        if (active) setResult({ request, state: { status: 'ready', data } });
      },
      (error: unknown) => {
        if (active) setResult({ request, state: { status: 'error', error } });
      },
    );
    return () => {
      active = false;
    };
  }, [request]);
  const state: LoadState<T> = result?.request === request ? result.state : { status: 'loading' };
  return { state, reload: () => setVersion((value) => value + 1) };
}

const messages: Record<string, string> = {
  SHIFT_OVERLAP: 'Ca làm trùng với ca đã xếp. Hãy chọn giờ khác.',
  PLANNING_DAY_PUBLISHED: 'Lịch đã công bố. Ca có trong ngày đã chốt không thể thay đổi.',
  COMMISSION_ADJUSTMENT_EXCEEDS: 'Mức giảm vượt quá số dư hoa hồng còn lại.',
  COMMISSION_ADJUSTMENT_ALREADY_REVERSED: 'Khoản điều chỉnh này đã được hoàn.',
  APPOINTMENT_INVALID_TRANSITION: 'Trạng thái lịch hẹn đã thay đổi. Hãy tải lại danh sách.',
  REQUEST_IN_PROGRESS: 'Yêu cầu đang xử lý. Hãy thử lại sau.',
};

export function errorText(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 403) return 'Bạn không có quyền thực hiện thao tác này.';
    if (error.status === 401) return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
    return messages[error.code] ?? error.message;
  }
  return 'Đã có lỗi xảy ra. Vui lòng thử lại.';
}

export function useMutation() {
  const last = useRef<{ fingerprint: string; key: string } | undefined>(undefined);
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  async function run(
    fingerprint: unknown,
    send: (key: string) => Promise<unknown>,
    done: () => void,
  ) {
    if (inFlight.current) return;
    const signature = JSON.stringify(fingerprint);
    if (last.current?.fingerprint !== signature) {
      last.current = { fingerprint: signature, key: crypto.randomUUID() };
    }
    inFlight.current = true;
    setPending(true);
    setError(undefined);
    try {
      await send(last.current.key);
      last.current = undefined;
      done();
    } catch (error) {
      setError(errorText(error));
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return { run, pending, error };
}
