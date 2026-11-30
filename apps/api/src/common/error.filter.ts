import { Catch, Logger, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { mapException } from './error-mapping';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Http');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const mapped = mapException(exception);
    if (mapped.fault !== undefined) {
      // Only the error class and message: never request bodies, headers or tokens.
      const f = mapped.fault;
      this.logger.error(f instanceof Error ? `${f.name}: ${f.message}` : 'Unknown fault');
    }
    if (res.headersSent) return;
    if (mapped.retryAfterSec !== undefined) res.setHeader('Retry-After', String(mapped.retryAfterSec));
    res.status(mapped.status).json(mapped.body);
  }
}
