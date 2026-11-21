/** HTTP-facing business error, same shape as identity/payment. */
export class NotificationError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function fail(status: number, code: string, message: string): never {
  throw new NotificationError(status, code, message);
}
