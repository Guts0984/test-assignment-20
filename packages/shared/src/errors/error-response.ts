import { z } from 'zod';
import { ERROR_CODE_LIST, type ErrorCode } from './codes';

const codeSchema = z.enum(ERROR_CODE_LIST as [ErrorCode, ...ErrorCode[]]);

export const fieldErrorSchema = z.object({
  field: z.string(),
  code: codeSchema,
  message: z.string(),
});

/** The one error shape used by every REST endpoint and every socket ack. */
export const errorResponseSchema = z.object({
  error: z.object({
    code: codeSchema,
    message: z.string(),
    status: z.number().int(),
    details: z.array(fieldErrorSchema).optional(),
    retryAfterMs: z.number().int().nonnegative().optional(),
    requestId: z.string().optional(),
  }),
});

export type FieldError = z.infer<typeof fieldErrorSchema>;
export type ErrorResponse = z.infer<typeof errorResponseSchema>;
