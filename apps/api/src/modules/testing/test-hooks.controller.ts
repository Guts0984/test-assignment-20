import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { z } from 'zod';
import { emailSchema, idSchema } from '@docs/shared/schemas/common';
import { Public } from '../../common/decorators';
import { unwrap } from '../../common/errors';
import { TOKENS } from '../../common/tokens';
import { zod } from '../../common/zod.pipe';
import type { TestClock, TestHooks } from './domain/test-hooks';

const advanceSchema = z.object({ ms: z.number().int().min(-31_536_000_000).max(31_536_000_000) });
const addressQuery = z.object({ email: emailSchema });

/** Registered only when TEST_HOOKS=1 (never in production): reads the server's document and the mailed verification token. */
@Public()
@ApiExcludeController()
@Controller('test')
export class TestHooksController {
  constructor(@Inject(TOKENS.TEST_HOOKS) private readonly hooks: TestHooks) {}

  @Get('doc/:id')
  doc(@Param('id', zod(idSchema)) id: string) {
    return this.hooks.doc(id);
  }

  @Get('verification-token')
  async verificationToken(@Query(zod(addressQuery)) query: { email: string }) {
    return unwrap(await this.hooks.verificationToken(query.email));
  }
}

/** Registered only when TEST_HOOKS=1 and CLOCK_MODE=controlled: lets acceptance tests move the shared clock. */
@Public()
@ApiExcludeController()
@Controller('test')
export class TestClockController {
  constructor(@Inject(TOKENS.TEST_CLOCK) private readonly clock: TestClock) {}

  @Post('clock/advance')
  @HttpCode(200)
  advance(@Body(zod(advanceSchema)) body: { ms: number }) {
    return this.clock.advance(body.ms);
  }
}
