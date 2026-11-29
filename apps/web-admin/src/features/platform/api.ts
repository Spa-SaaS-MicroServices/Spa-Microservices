import type { components } from '@spa/contracts/identity';
import { http } from '../../lib/http';
import { useRef } from 'react';
export type S = components['schemas'];
export type Page<T> = { items: T[]; page: number; pageSize: number; total: number };
export const get = <T>(path: string) => http<T>(`/identity/${path}`);
export const write = <T>(
  path: string,
  method: string,
  body: unknown,
  key: string = crypto.randomUUID(),
) =>
  http<T>(`/identity/${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(body),
  });
export const document = (path: string) => http<Blob>(`/identity/${path}`, { responseType: 'blob' });

export async function staffAccount(id: string) {
  for (let page = 1; ; page++) {
    const result = await get<Page<S['StaffAccount']>>(
      `tenant/staff-accounts?page=${page}&pageSize=100`,
    );
    const account = result.items.find((item) => item.id === id);
    if (account) return account;
    if (page * result.pageSize >= result.total || result.items.length === 0)
      throw new Error('Không tìm thấy tài khoản nhân sự trong phạm vi của bạn.');
  }
}

/** A retry of an uncertain request must reuse its key; a changed form starts a new request. */
export function useWrite() {
  const attempt = useRef({ fingerprint: '', key: '' });
  const pending = useRef<Promise<unknown> | null>(null);
  return <T>(path: string, method: string, body: unknown): Promise<T> => {
    const fingerprint = JSON.stringify({ path, method, body });
    if (pending.current) {
      if (attempt.current.fingerprint === fingerprint) return pending.current as Promise<T>;
      return Promise.reject(new Error('Vui lòng chờ thao tác hiện tại hoàn tất.'));
    }
    if (attempt.current.fingerprint !== fingerprint)
      attempt.current = { fingerprint, key: crypto.randomUUID() };
    const request = write<T>(path, method, body, attempt.current.key)
      .then((value) => {
        attempt.current = { fingerprint: '', key: '' };
        return value;
      })
      .finally(() => {
        pending.current = null;
      });
    pending.current = request;
    return request;
  };
}
