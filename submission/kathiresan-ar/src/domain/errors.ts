export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNKNOWN_PLAN'
  | 'UNKNOWN_CUSTOMER'
  | 'INVALID_PAYMENT_METHOD'
  | 'NOT_FOUND'
  | 'INVALID_TRANSITION'
  | 'PAYMENT_DECLINED'
  | 'PROVIDER_TIMEOUT';

export class DomainError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}
