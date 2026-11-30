import fc from 'fast-check';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { errorResponseSchema } from '@docs/shared/errors/error-response';
import { appError, AppHttpException } from './errors';
import { mapException } from './error-mapping';

const valid = (e: unknown) => {
  const m = mapException(e);
  expect(errorResponseSchema.safeParse(m.body).success).toBe(true);
  expect(m.body.error.status).toBe(m.status);
  return m;
};

describe('exception mapping', () => {
  it('passes application errors through with their code and retry hint', () => {
    const m = valid(new AppHttpException(appError('RATE_LIMITED', 'slow down', { retryAfterMs: 2500 })));
    expect([m.status, m.body.error.code, m.retryAfterSec]).toEqual([429, 'RATE_LIMITED', 3]);
  });

  it('turns zod failures into field errors', () => {
    const r = z.strictObject({ email: z.email() }).safeParse({ email: 'x', extra: 1 });
    expect(r.success).toBe(false);
    const m = valid(r.error);
    expect(m.status).toBe(400);
    expect(m.body.error.details?.map((d) => d.field).sort()).toEqual(['_', 'email']);
  });

  it('maps framework and body-parser errors to stable codes', () => {
    expect(valid(new NotFoundException('Cannot GET /x')).body.error.code).toBe('NOT_FOUND');
    expect(valid(new ForbiddenException()).body.error.code).toBe('FORBIDDEN');
    expect(valid(new BadRequestException('Unexpected token')).body.error.code).toBe('VALIDATION_FAILED');
    expect(valid({ type: 'entity.parse.failed', status: 400, message: 'Unexpected token } in JSON' }).body.error.code).toBe('MALFORMED_BODY');
    expect(valid({ type: 'entity.too.large', status: 413 }).body.error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(valid({ type: 'charset.unsupported', status: 415 }).body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('never leaks internals: an unknown fault is a generic INTERNAL with the fault kept aside for logging', () => {
    const boom = new Error('connection to postgres://u:secret@db failed: SELECT * FROM users');
    const m = valid(boom);
    expect(m.status).toBe(500);
    expect(JSON.stringify(m.body)).not.toMatch(/postgres|secret|SELECT|users|Error/);
    expect(m.fault).toBe(boom);
  });

  it('every thrown value yields a valid public error body (property)', () => {
    fc.assert(fc.property(fc.anything(), (x) => void valid(x)));
  });
});
