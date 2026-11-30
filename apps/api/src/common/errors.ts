import { HttpException } from '@nestjs/common';
import { statusOf, type ErrorCode } from '@docs/shared/errors/codes';
import type { ErrorResponse, FieldError } from '@docs/shared/errors/error-response';
import { err, ok, type Result } from '@docs/shared/result/result';

/** An expected failure, carried as a value through domain code. */
export type AppError = {
  readonly code: ErrorCode;
  readonly message: string;
  readonly details?: readonly FieldError[];
  readonly retryAfterMs?: number;
};

export const appError = (code: ErrorCode, message: string, extra: Partial<Pick<AppError, 'details' | 'retryAfterMs'>> = {}): AppError => ({
  code,
  message,
  ...extra,
});

export const fail = (code: ErrorCode, message: string, extra: Partial<Pick<AppError, 'details' | 'retryAfterMs'>> = {}) =>
  err(appError(code, message, extra));

export type Outcome<T> = Result<T, AppError>;

export const toErrorResponse = (e: AppError): ErrorResponse => ({
  error: {
    code: e.code,
    message: e.message,
    status: statusOf(e.code),
    ...(e.details ? { details: [...e.details] } : {}),
    ...(e.retryAfterMs !== undefined ? { retryAfterMs: e.retryAfterMs } : {}),
  },
});

/** Thrown at the controller edge only, to turn a failed Outcome into the shared error response. */
export class AppHttpException extends HttpException {
  readonly appError: AppError;

  constructor(e: AppError) {
    super(toErrorResponse(e), statusOf(e.code));
    this.appError = e;
  }
}

export const unwrap = <T>(r: Outcome<T>): T => {
  if (!r.ok) throw new AppHttpException(r.error);
  return r.value;
};

export { ok };
