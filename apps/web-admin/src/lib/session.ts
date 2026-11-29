import type { components } from '@spa/contracts/identity';
type User = components['schemas']['User'];
type Tokens = components['schemas']['Tokens'];
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export function createSession(
  base: string,
  portal: 'ADMIN' | 'CUSTOMER',
  transport: typeof fetch,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
) {
  let accessToken: string | null = null,
    user: User | null = null;
  let refreshing: Promise<void> | null = null;
  let generation = 0;
  const storageKey = `spa.refresh.${portal}`;
  const listeners = new Set<() => void>();
  function emit() {
    listeners.forEach((listener) => listener());
  }
  function clear() {
    generation++;
    accessToken = null;
    user = null;
    storage.removeItem(storageKey);
    emit();
  }
  async function raw<T>(
    path: string,
    options: RequestInit & { responseType?: 'blob' } = {},
  ): Promise<T> {
    let response: Response;
    try {
      response = await transport(`${base}${path}`, options);
    } catch {
      throw new ApiError(
        503,
        'DEPENDENCY_UNAVAILABLE',
        'Không thể kết nối máy chủ. Vui lòng thử lại.',
      );
    }
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new ApiError(
        response.status,
        error.code ?? 'REQUEST_FAILED',
        error.message ?? 'Yêu cầu không thể thực hiện',
      );
    }
    if (options.responseType === 'blob') return (await response.blob()) as T;
    return response.status === 204 ? (undefined as T) : response.json();
  }
  function accept(tokens: Tokens, expectedGeneration: number) {
    if (generation !== expectedGeneration)
      throw new ApiError(401, 'SESSION_CHANGED', 'Phiên đăng nhập đã thay đổi');
    if ((portal === 'CUSTOMER') !== (tokens.user.role === 'CUSTOMER')) {
      clear();
      throw new ApiError(403, 'FORBIDDEN', 'Tài khoản không thuộc cổng đăng nhập này');
    }
    accessToken = tokens.accessToken;
    user = tokens.user;
    storage.setItem(storageKey, tokens.refreshToken);
    emit();
  }
  const json = (body: unknown): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  function refresh() {
    if (refreshing) return refreshing;
    const expectedGeneration = generation;
    refreshing = (async () => {
      const refreshToken = storage.getItem(storageKey);
      if (!refreshToken) throw new ApiError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập');
      try {
        accept(
          await raw<Tokens>('/identity/auth/refresh', json({ refreshToken })),
          expectedGeneration,
        );
      } catch (error) {
        if (
          generation === expectedGeneration &&
          error instanceof ApiError &&
          [400, 401, 403].includes(error.status)
        )
          clear();
        throw error;
      }
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }
  async function request<T>(
    path: string,
    options: RequestInit & { responseType?: 'blob' } = {},
  ): Promise<T> {
    const requestGeneration = generation;
    const usedToken = accessToken;
    const send = () => {
      const headers: Record<string, string> = {};
      new Headers(options.headers).forEach((value, key) => {
        headers[key] = value;
      });
      return raw<T>(path, {
        ...options,
        headers: { ...headers, ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
      });
    };
    try {
      return await send();
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      if (generation !== requestGeneration)
        throw new ApiError(401, 'SESSION_CHANGED', 'Phiên đăng nhập đã thay đổi');
      // A late 401 may refer to the old token after another request refreshed it.
      if (accessToken === usedToken) await refresh();
      try {
        return await send();
      } catch (retryError) {
        if (
          generation === requestGeneration &&
          retryError instanceof ApiError &&
          retryError.status === 401
        )
          clear();
        throw retryError;
      }
    }
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => user,
    async restore() {
      if (storage.getItem(storageKey)) await refresh();
    },
    async login(email: string, password: string) {
      const expectedGeneration = ++generation;
      accept(
        await raw<Tokens>('/identity/auth/login', json({ email, password, portal })),
        expectedGeneration,
      );
    },
    async register(body: components['schemas']['Register']) {
      const expectedGeneration = ++generation;
      accept(await raw<Tokens>('/identity/auth/register', json(body)), expectedGeneration);
    },
    async logout() {
      const expectedGeneration = generation;
      const refreshToken = storage.getItem(storageKey);
      try {
        if (refreshToken)
          await request('/identity/auth/logout', {
            ...json({ refreshToken }),
            headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
          });
      } finally {
        if (generation === expectedGeneration) clear();
      }
    },
    request,
  };
}
