import { HttpException } from '@nestjs/common';
import { ZodError } from 'zod';
import type { ErrorCode } from '@docs/shared/errors/codes';
import { statusOf } from '@docs/shared/errors/codes';
import type { ErrorResponse, FieldError } from '@docs/shared/errors/error-response';
import { AppHttpException, toErrorResponse } from './errors';

export type MappedError = {
  readonly status: number;
  readonly body: ErrorResponse;
  readonly retryAfterSec: number | undefined;
  /** Set only for genuine server faults, so they can be logged. Never sent to the client. */
  readonly fault: unknown;
};

const GENERIC: Readonly<Record<number, { code: ErrorCode; message: string }>> = {
  400: { code: 'VALIDATION_FAILED', message: 'The request is invalid' },
  401: { code: 'UNAUTHENTICATED', message: 'Authentication is required' },
  403: { code: 'FORBIDDEN', message: 'You do not have access to this resource' },
  404: { code: 'NOT_FOUND', message: 'Resource not found' },
  405: { code: 'METHOD_NOT_ALLOWED', message: 'This method is not allowed here' },
  409: { code: 'CONFLICT', message: 'The request conflicts with the current state' },
  413: { code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large' },
  415: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Send the body as application/json' },
  429: { code: 'RATE_LIMITED', message: 'Too many requests' },
};

const build = (code: ErrorCode, message: string, extra: { details?: FieldError[]; retryAfterMs?: number } = {}): MappedError => ({
  status: statusOf(code),
  body: toErrorResponse({ code, message, ...extra }),
  retryAfterSec: extra.retryAfterMs !== undefined ? Math.max(1, Math.ceil(extra.retryAfterMs / 1000)) : undefined,
  fault: undefined,
});

export const zodDetails = (e: ZodError): FieldError[] =>
  e.issues.map((i) => ({ field: i.path.join('.') || '_', code: 'VALIDATION_FAILED' as const, message: i.message }));

type BodyParserError = { readonly type?: unknown; readonly status?: unknown; readonly statusCode?: unknown };

/** Turns anything thrown while handling a request into the single public error shape. Never a stack, SQL or internal text. */
export const mapException = (e: unknown): MappedError => {
  if (e instanceof AppHttpException) return build(e.appError.code, e.appError.message, { ...(e.appError.details ? { details: [...e.appError.details] } : {}), ...(e.appError.retryAfterMs !== undefined ? { retryAfterMs: e.appError.retryAfterMs } : {}) });
  if (e instanceof ZodError) return build('VALIDATION_FAILED', 'The request is invalid', { details: zodDetails(e) });

  const bp = (typeof e === 'object' && e !== null ? e : {}) as BodyParserError;
  if (bp.type === 'entity.parse.failed') return build('MALFORMED_BODY', 'The request body is not valid JSON');
  if (bp.type === 'entity.too.large') return build('PAYLOAD_TOO_LARGE', 'The request body is too large');
  if (bp.type === 'charset.unsupported' || bp.type === 'encoding.unsupported') return build('UNSUPPORTED_MEDIA_TYPE', 'Unsupported body encoding');

  const status = e instanceof HttpException ? e.getStatus() : typeof bp.status === 'number' ? bp.status : typeof bp.statusCode === 'number' ? bp.statusCode : undefined;
  if (status !== undefined && status >= 400 && status < 500) {
    const g = GENERIC[status] ?? GENERIC[400];
    if (g) return build(g.code, g.message);
  }
  return { ...build('INTERNAL', 'Something went wrong on our side'), fault: e };
};
