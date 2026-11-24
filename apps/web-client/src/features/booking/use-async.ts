// Giữ file này giống hệt ở web-admin và web-client.
import { useCallback, useEffect, useRef, useState } from 'react';

export type LoadState<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'error'; error: unknown };

/**
 * Tải khi mount và mỗi khi `key` đổi; `key = null` để chờ đủ điều kiện. Phản hồi cũ (key
 * trước đó) bị bỏ qua. `setData` cập nhật tại chỗ sau mutation mà không gọi lại server.
 */
export function useLoad<T>(load: () => Promise<T>, key: string | null) {
  const [state, setState] = useState<LoadState<T>>(
    key === null ? { status: 'idle' } : { status: 'loading' },
  );
  const [nonce, setNonce] = useState(0);
  const loader = useRef(load);
  loader.current = load;
  useEffect(() => {
    if (key === null) {
      setState({ status: 'idle' });
      return;
    }
    let active = true;
    setState({ status: 'loading' });
    loader.current().then(
      (data) => {
        if (active) setState({ status: 'ready', data });
      },
      (error: unknown) => {
        if (active) setState({ status: 'error', error });
      },
    );
    return () => {
      active = false;
    };
  }, [key, nonce]);
  const reload = useCallback(() => setNonce((value) => value + 1), []);
  const setData = useCallback((data: T) => setState({ status: 'ready', data }), []);
  return { state, reload, setData };
}

interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

/**
 * Số trang lấy từ phản hồi đầu, để kết thúc cả khi dữ liệu tiếp tục tăng trong lúc đọc.
 */
export async function loadAllPages<T>(
  loadPage: (page: number) => Promise<Page<T>>,
  maxPages = Infinity,
): Promise<{ items: T[]; total: number; truncated: boolean }> {
  const first = await loadPage(1);
  const items = [...first.items];
  let total = first.total;
  const lastPage = Math.min(maxPages, Math.ceil(total / first.pageSize));
  for (let page = 2; page <= lastPage && items.length < total; page++) {
    const result = await loadPage(page);
    items.push(...result.items);
    total = result.total;
    if (result.items.length === 0) break;
  }
  return { items, total, truncated: items.length < total };
}
