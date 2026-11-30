import { Injectable, type PipeTransform } from '@nestjs/common';
import type { ZodType } from 'zod';
import { AppHttpException } from './errors';
import { zodDetails } from './error-mapping';

/** Validates one input (body, query or param) with a shared schema; failures become VALIDATION_FAILED with field details. */
@Injectable()
export class ZodPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    const r = this.schema.safeParse(value);
    if (r.success) return r.data;
    throw new AppHttpException({ code: 'VALIDATION_FAILED', message: 'The request is invalid', details: zodDetails(r.error) });
  }
}

export const zod = <T>(schema: ZodType<T>): ZodPipe<T> => new ZodPipe(schema);
