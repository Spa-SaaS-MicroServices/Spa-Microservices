// Giữ file này giống hệt ở web-admin và web-client.
import { useRef } from 'react';

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

/**
 * docs/03-web-apps.md mục 4: bấm lặp/thử lại cùng nội dung dùng lại đúng Idempotency-Key;
 * sửa form sinh key mới. Sau kết quả dứt khoát (thành công) phải `reset()` để lần sau, dù
 * cùng nội dung (ví dụ giữ lại đúng giờ đã nhả), không nhận lại phản hồi cũ của server.
 */
export function createIdempotencyKeys(generate: () => string = () => crypto.randomUUID()) {
  let current: { fingerprint: string; key: string } | null = null;
  return {
    keyFor(payload: unknown): string {
      const fingerprint = stable(payload);
      if (!current || current.fingerprint !== fingerprint)
        current = { fingerprint, key: generate() };
      return current.key;
    },
    reset() {
      current = null;
    },
  };
}

export type IdempotencyKeys = ReturnType<typeof createIdempotencyKeys>;

/** Một bộ key cho mỗi form/thao tác, sống cùng component. */
export function useIdempotencyKeys(): IdempotencyKeys {
  const ref = useRef<IdempotencyKeys | null>(null);
  if (!ref.current) ref.current = createIdempotencyKeys();
  return ref.current;
}
