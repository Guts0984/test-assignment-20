import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { idSchema } from '@docs/shared/schemas/common';
import { createPageSchema, movePageSchema, updatePageSchema, type CreatePage } from '@docs/shared/schemas/page';
import { ApiErrors } from '../../common/api-errors';
import { CurrentUser } from '../../common/decorators';
import { unwrap } from '../../common/errors';
import type { AuthUser } from '../../common/request';
import { TOKENS } from '../../common/tokens';
import { zod } from '../../common/zod.pipe';
import type { PagesService } from './domain/pages-service';
import { CreatePageDto, MovePageDto, PageContentDto, PageDto, UpdatePageDto } from './dto/pages.dto';

@ApiBearerAuth()
@ApiTags('pages')
@Controller()
export class PagesController {
  constructor(@Inject(TOKENS.PAGES) private readonly pages: PagesService) {}

  @Get('teams/:teamId/pages')
  @ApiOkResponse({ type: PageDto, isArray: true })
  @ApiErrors(401, 404)
  async list(@CurrentUser() user: AuthUser, @Param('teamId', zod(idSchema)) teamId: string) {
    return unwrap(await this.pages.list(user, teamId));
  }

  @Post('teams/:teamId/pages')
  @ApiBody({ type: CreatePageDto })
  @ApiCreatedResponse({ type: PageDto })
  @ApiErrors(401, 403, 404, 409)
  async create(@CurrentUser() user: AuthUser, @Param('teamId', zod(idSchema)) teamId: string, @Body(zod(createPageSchema)) body: CreatePage) {
    return unwrap(await this.pages.create(user, teamId, body));
  }

  @Get('teams/:teamId/trash')
  @ApiOkResponse({ type: PageDto, isArray: true })
  @ApiErrors(401, 404)
  async trashed(@CurrentUser() user: AuthUser, @Param('teamId', zod(idSchema)) teamId: string) {
    return unwrap(await this.pages.listTrash(user, teamId));
  }

  @Get('pages/:id')
  @ApiOkResponse({ type: PageDto })
  @ApiErrors(401, 404)
  async get(@CurrentUser() user: AuthUser, @Param('id', zod(idSchema)) id: string) {
    return unwrap(await this.pages.get(user, id));
  }

  @Patch('pages/:id')
  @ApiBody({ type: UpdatePageDto })
  @ApiOkResponse({ type: PageDto })
  @ApiErrors(401, 403, 404)
  async update(@CurrentUser() user: AuthUser, @Param('id', zod(idSchema)) id: string, @Body(zod(updatePageSchema)) body: { title?: string; directEditBanned?: boolean }) {
    return unwrap(await this.pages.update(user, id, body));
  }

  @Post('pages/:id/move')
  @HttpCode(200)
  @ApiBody({ type: MovePageDto })
  @ApiOkResponse({ type: PageDto })
  @ApiErrors(401, 403, 404, 409)
  async move(@CurrentUser() user: AuthUser, @Param('id', zod(idSchema)) id: string, @Body(zod(movePageSchema)) body: { parentId: string | null; position: number }) {
    return unwrap(await this.pages.move(user, id, body));
  }

  @Delete('pages/:id')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiErrors(401, 403, 404)
  async trash(@CurrentUser() user: AuthUser, @Param('id', zod(idSchema)) id: string): Promise<void> {
    unwrap(await this.pages.trash(user, id));
  }

  @Post('pages/:id/restore')
  @HttpCode(200)
  @ApiOkResponse({ type: PageDto })
  @ApiErrors(401, 403, 404, 410)
  async restore(@CurrentUser() user: AuthUser, @Param('id', zod(idSchema)) id: string) {
    return unwrap(await this.pages.restore(user, id));
  }

  @Get('pages/:id/content')
  @ApiOkResponse({ type: PageContentDto })
  @ApiErrors(401, 404)
  async content(@CurrentUser() user: AuthUser, @Param('id', zod(idSchema)) id: string) {
    return unwrap(await this.pages.content(user, id));
  }
}
