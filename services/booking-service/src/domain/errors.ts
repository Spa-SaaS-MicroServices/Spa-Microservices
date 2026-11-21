/** Lỗi nghiệp vụ booking: status/code theo docs/contracts/README.md và booking OpenAPI 1.0.1. */
export class BookingError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: readonly { field: string; message: string }[],
  ) {
    super(message);
    this.name = 'BookingError';
  }
}

export function fail(
  status: number,
  code: string,
  message: string,
  details?: readonly { field: string; message: string }[],
): never {
  throw new BookingError(status, code, message, details);
}

export function invalid(field: string, message: string): never {
  return fail(400, 'VALIDATION_ERROR', message, [{ field, message }]);
}
