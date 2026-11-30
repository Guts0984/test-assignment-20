import { applyDecorators } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { errorResponseSchema } from '@docs/shared/errors/error-response';

export class ErrorResponseDto extends createZodDto(errorResponseSchema) {}

const DESCRIPTIONS: Readonly<Record<number, string>> = {
  400: 'Invalid input (VALIDATION_FAILED, MALFORMED_BODY, ...)',
  401: 'Not authenticated',
  403: 'Not allowed',
  404: 'Not found',
  409: 'Conflict with the current state',
  413: 'Body too large',
  415: 'Unsupported content type',
  429: 'Rate limited (see Retry-After)',
  500: 'Unexpected server error',
  503: 'The document is changing owner: retry shortly',
};

/** Declares the shared error body for every failure status on a route, as the assignment requires for OpenAPI. */
export const ApiErrors = (...statuses: readonly number[]) =>
  applyDecorators(
    ...[...new Set([400, 413, 415, 429, 500, ...statuses])]
      .sort((a, b) => a - b)
      .map((status) => ApiResponse({ status, description: DESCRIPTIONS[status] ?? 'Error', type: ErrorResponseDto })),
  );
