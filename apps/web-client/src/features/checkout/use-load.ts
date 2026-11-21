import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../../lib/session';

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
      (data) => {
        if (active) setState({ status: 'ready', data });
      },
      (error: unknown) => {
        if (active) setState({ status: 'error', error: asError(error) });
      },
    );
    return () => {
      active = false;
    };
    // `load` is recreated every render on purpose; `key` names everything it depends on.
  }, [key, nonce]);
  const reload = useCallback(() => setNonce((value) => value + 1), []);
  return { state, reload };
}

export function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error('Đã có lỗi xảy ra. Vui lòng thử lại.');
}

export function errorMessage(error: Error): string {
  if (error instanceof ApiError && error.status === 403)
    return 'Bạn không có quyền xem hoặc thao tác dữ liệu này.';
  return error.message || 'Đã có lỗi xảy ra. Vui lòng thử lại.';
}
