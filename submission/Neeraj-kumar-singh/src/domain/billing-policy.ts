/** Failed charges tolerated before past_due moves to canceled. The failing charge that reaches this count is included. */
export const MAX_PAYMENT_FAILURES = 3;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}
