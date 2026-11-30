import { Controller, Delete, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { idSchema } from '@docs/shared/schemas/common';
import { z } from 'zod';
import { ApiErrors } from '../../common/api-errors';
import { CurrentUser, Public } from '../../common/decorators';
import { unwrap } from '../../common/errors';
import type { AuthUser } from '../../common/request';
import { TOKENS } from '../../common/tokens';
import { zod } from '../../common/zod.pipe';
import { PublicLinkDto, PublicPageDto } from '../pages/dto/pages.dto';
import type { PublicLinksService } from './domain/public-links-service';

const tokenSchema = z.string().min(20).max(200).regex(/^[A-Za-z0-9_-]+$/);

@ApiTags('sharing')
@Controller()
export class PublicLinksController {
  constructor(@Inject(TOKENS.PUBLIC_LINKS) private readonly links: PublicLinksService) {}

  @ApiBearerAuth()
  @Post('pages/:id/public-link')
  @ApiCreatedResponse({ type: PublicLinkDto })
  @ApiErrors(401, 403, 404)
  async create(@CurrentUser() user: AuthUser, @Param('id', zod(idSchema)) id: string) {
    return unwrap(await this.links.create(user, id));
  }

  @ApiBearerAuth()
  @Delete('pages/:id/public-link')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiErrors(401, 403, 404)
  async revoke(@CurrentUser() user: AuthUser, @Param('id', zod(idSchema)) id: string): Promise<void> {
    unwrap(await this.links.revokeAll(user, id));
  }

  /** Read-only view of exactly one page. */
  @Public()
  @Get('public/:token')
  @ApiOkResponse({ type: PublicPageDto })
  @ApiErrors(404)
  async read(@Param('token', zod(tokenSchema)) token: string) {
    return unwrap(await this.links.read(token));
  }
}
