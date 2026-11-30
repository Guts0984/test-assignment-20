import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';
import { createThreadSchema, createVersionSchema, decisionSchema, diffQuery, protectSchema, replySchema, setEditorsSchema, suggestionStateQuery, versionQuery } from '@docs/shared/schemas/collab';
import { idSchema } from '@docs/shared/schemas/common';
import { ApiErrors } from '../../common/api-errors';
import { CurrentUser } from '../../common/decorators';
import { unwrap } from '../../common/errors';
import type { AuthUser } from '../../common/request';
import { TOKENS } from '../../common/tokens';
import { zod } from '../../common/zod.pipe';
import type { CollabService } from './domain/collab-service';
import {
  AuthorRunDto, ChangeDto, CommentDto, CreateThreadDto, CreateVersionDto, DecisionDto, DecisionResultDto, ProtectDto, ProtectionDto, ReplyDto, RestoreResultDto, SectionCreatedDto, SetEditorsDto,
  SuggestionDto, ThreadDto, VersionContentDto, VersionDto,
} from './dto/collab.dto';

const id = zod(idSchema);

@ApiBearerAuth()
@ApiTags('protections')
@Controller('pages/:id/protections')
export class ProtectionsController {
  constructor(@Inject(TOKENS.COLLAB) private readonly collab: CollabService) {}

  @Get()
  @ApiOkResponse({ type: ProtectionDto, isArray: true })
  @ApiErrors(401, 404)
  async list(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string) {
    return unwrap(await this.collab.protections(u, pageId));
  }

  @Post()
  @ApiBody({ type: ProtectDto })
  @ApiCreatedResponse({ type: SectionCreatedDto })
  @ApiErrors(401, 403, 404, 409, 503)
  async protect(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string, @Body(zod(protectSchema)) body: { blockIds: string[]; allowedUserIds: string[] }) {
    return unwrap(await this.collab.protect(u, pageId, body));
  }

  @Delete(':sectionId')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiErrors(401, 403, 404, 503)
  async unprotect(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string, @Param('sectionId', id) sectionId: string): Promise<void> {
    unwrap(await this.collab.unprotect(u, pageId, sectionId));
  }

  @Put(':sectionId/editors')
  @HttpCode(204)
  @ApiBody({ type: SetEditorsDto })
  @ApiNoContentResponse()
  @ApiErrors(401, 403, 404)
  async editors(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string, @Param('sectionId', id) sectionId: string, @Body(zod(setEditorsSchema)) body: { userIds: string[] }): Promise<void> {
    unwrap(await this.collab.setEditors(u, pageId, sectionId, body.userIds));
  }
}

@ApiBearerAuth()
@ApiTags('suggestions')
@Controller('pages/:id/suggestions')
export class SuggestionsController {
  constructor(@Inject(TOKENS.COLLAB) private readonly collab: CollabService) {}

  @Get()
  @ApiQuery({ name: 'state', required: false, enum: ['open', 'accepted', 'rejected'] })
  @ApiOkResponse({ type: SuggestionDto, isArray: true })
  @ApiErrors(401, 404)
  async list(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string, @Query(zod(suggestionStateQuery)) q: { state?: string }) {
    return unwrap(await this.collab.suggestions(u, pageId, q.state));
  }

  /** Of any number of simultaneous decisions on one suggestion exactly one wins; the rest get 409 with the winning state. */
  @Post(':sid/decision')
  @HttpCode(200)
  @ApiBody({ type: DecisionDto })
  @ApiOkResponse({ type: DecisionResultDto })
  @ApiErrors(401, 403, 404, 409, 503)
  async decide(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string, @Param('sid', id) sid: string, @Body(zod(decisionSchema)) body: { decision: 'accept' | 'reject' }) {
    return unwrap(await this.collab.decide(u, pageId, sid, body.decision));
  }
}

@ApiBearerAuth()
@ApiTags('comments')
@Controller('pages/:id/comments')
export class CommentsController {
  constructor(@Inject(TOKENS.COLLAB) private readonly collab: CollabService) {}

  @Get()
  @ApiOkResponse({ type: ThreadDto, isArray: true })
  @ApiErrors(401, 404)
  async list(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string) {
    return unwrap(await this.collab.threads(u, pageId));
  }

  @Post()
  @ApiBody({ type: CreateThreadDto })
  @ApiCreatedResponse({ type: ThreadDto })
  @ApiErrors(401, 403, 404)
  async create(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string, @Body(zod(createThreadSchema)) body: { anchor: { start: string; end: string }; quote: string; body: string }) {
    return unwrap(await this.collab.createThread(u, pageId, body));
  }

  @Post(':threadId/replies')
  @ApiBody({ type: ReplyDto })
  @ApiCreatedResponse({ type: CommentDto })
  @ApiErrors(401, 403, 404)
  async reply(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string, @Param('threadId', id) threadId: string, @Body(zod(replySchema)) body: { body: string }) {
    return unwrap(await this.collab.reply(u, pageId, threadId, body.body));
  }

  @Post(':threadId/resolve')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiErrors(401, 403, 404, 409)
  async resolve(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string, @Param('threadId', id) threadId: string): Promise<void> {
    unwrap(await this.collab.resolve(u, pageId, threadId));
  }

  @Post(':threadId/reopen')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiErrors(401, 403, 404, 409)
  async reopen(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string, @Param('threadId', id) threadId: string): Promise<void> {
    unwrap(await this.collab.reopen(u, pageId, threadId));
  }
}

@ApiBearerAuth()
@ApiTags('versions')
@Controller('pages/:id')
export class VersionsController {
  constructor(@Inject(TOKENS.COLLAB) private readonly collab: CollabService) {}

  @Get('versions')
  @ApiOkResponse({ type: VersionDto, isArray: true })
  @ApiErrors(401, 404)
  async list(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string) {
    return unwrap(await this.collab.versions(u, pageId));
  }

  @Post('versions')
  @ApiBody({ type: CreateVersionDto })
  @ApiCreatedResponse({ type: VersionDto })
  @ApiErrors(401, 403, 404, 409)
  async create(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string, @Body(zod(createVersionSchema)) body: { label?: string }) {
    return unwrap(await this.collab.createVersion(u, pageId, body.label));
  }

  @Get('versions/diff')
  @ApiQuery({ name: 'from', required: true })
  @ApiQuery({ name: 'to', required: true })
  @ApiOkResponse({ type: ChangeDto, isArray: true })
  @ApiErrors(401, 404)
  async diff(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string, @Query(zod(diffQuery)) q: { from: string; to: string }) {
    return unwrap(await this.collab.diff(u, pageId, q.from, q.to));
  }

  @Get('versions/:versionId/content')
  @ApiOkResponse({ type: VersionContentDto })
  @ApiErrors(401, 404)
  async content(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string, @Param('versionId', id) versionId: string) {
    return unwrap(await this.collab.versionContent(u, pageId, versionId));
  }

  /** Restoring is an ordinary new edit: the history is never rewritten. */
  @Post('versions/:versionId/restore')
  @HttpCode(200)
  @ApiOkResponse({ type: RestoreResultDto })
  @ApiErrors(401, 403, 404, 503)
  async restore(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string, @Param('versionId', id) versionId: string) {
    return unwrap(await this.collab.restore(u, pageId, versionId));
  }

  @Get('authorship')
  @ApiQuery({ name: 'version', required: false })
  @ApiOkResponse({ type: AuthorRunDto, isArray: true })
  @ApiErrors(401, 404)
  async authorship(@CurrentUser() u: AuthUser, @Param('id', id) pageId: string, @Query(zod(versionQuery)) q: { version?: string }) {
    return unwrap(await this.collab.authorship(u, pageId, q.version));
  }
}
