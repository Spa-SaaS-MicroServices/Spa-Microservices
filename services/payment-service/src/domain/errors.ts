/** HTTP-facing business error, same shape as identity's IdentityError. */
export class PaymentError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function fail(status: number, code: string, message: string): never {
  throw new PaymentError(status, code, message);
}
