import { Body, Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { z } from 'zod';
import { idSchema } from '@docs/shared/schemas/common';
import { Public } from '../../common/decorators';
import { TOKENS } from '../../common/tokens';
import { zod } from '../../common/zod.pipe';
import type { TestHooks } from './domain/test-hooks';

const advanceSchema = z.object({ ms: z.number().int().min(-31_536_000_000).max(31_536_000_000) });

/** Registered only when TEST_HOOKS=1 (never in production). Lets acceptance tests move the shared clock and read the server's document. */
@Public()
@ApiExcludeController()
@Controller('test')
export class TestHooksController {
  constructor(@Inject(TOKENS.TEST_HOOKS) private readonly hooks: TestHooks) {}

  @Post('clock/advance')
  @HttpCode(200)
  advance(@Body(zod(advanceSchema)) body: { ms: number }) {
    return this.hooks.advance(body.ms);
  }

  @Get('doc/:id')
  doc(@Param('id', zod(idSchema)) id: string) {
    return this.hooks.doc(id);
  }
}
