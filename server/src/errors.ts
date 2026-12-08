import type { ErrorCode } from '@shortline/shared';

export const STATUS_BY_CODE: Record<ErrorCode, number> = {
  unauthenticated: 401,
  email_unverified: 403,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  invalid: 422,
  rate_limited: 429,
  busy: 503,
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly fields?: Record<string, string>;

  constructor(code: ErrorCode, message: string, fields?: Record<string, string>) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    if (fields) this.fields = fields;
  }

  get status(): number {
    return STATUS_BY_CODE[this.code];
  }
}

/** A body or file over its limit: code `invalid`, answered with status 413 as Fastify's own too-large answer is. */
export class TooLargeError extends AppError {
  constructor(message: string) {
    super('invalid', message);
    this.name = 'TooLargeError';
  }

  override get status(): number {
    return 413;
  }
}

/** A request that is not what the route reads, such as a delivery that is not the payment provider's: code `invalid`, answered with status 400. */
export class BadRequestError extends AppError {
  constructor(message: string) {
    super('invalid', message);
    this.name = 'BadRequestError';
  }

  override get status(): number {
    return 400;
  }
}
