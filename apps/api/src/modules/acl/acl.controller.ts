import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { ShareRole } from '@docs/shared/access/roles';
import { idSchema } from '@docs/shared/schemas/common';
import { setShareSchema } from '@docs/shared/schemas/page';
import { ApiErrors } from '../../common/api-errors';
import { CurrentUser } from '../../common/decorators';
import { unwrap } from '../../common/errors';
import type { AuthUser } from '../../common/request';
import { TOKENS } from '../../common/tokens';
import { zod } from '../../common/zod.pipe';
import { SetShareDto, ShareDto } from '../pages/dto/pages.dto';
import type { AclService } from './domain/acl-service';

@ApiBearerAuth()
@ApiTags('sharing')
@Controller('pages/:id/shares')
export class AclController {
  constructor(@Inject(TOKENS.ACL) private readonly acl: AclService) {}

  @Get()
  @ApiOkResponse({ type: ShareDto, isArray: true })
  @ApiErrors(401, 403, 404)
  async list(@CurrentUser() user: AuthUser, @Param('id', zod(idSchema)) id: string) {
    return unwrap(await this.acl.list(user, id));
  }

  @Put(':userId')
  @HttpCode(204)
  @ApiBody({ type: SetShareDto })
  @ApiNoContentResponse()
  @ApiErrors(401, 403, 404)
  async set(
    @CurrentUser() user: AuthUser,
    @Param('id', zod(idSchema)) id: string,
    @Param('userId', zod(idSchema)) userId: string,
    @Body(zod(setShareSchema)) body: { role: ShareRole },
  ): Promise<void> {
    unwrap(await this.acl.set(user, id, userId, body.role));
  }

  /** Returns only after the person's live connections to the page have been closed on every api copy. */
  @Delete(':userId')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiErrors(401, 403, 404)
  async revoke(@CurrentUser() user: AuthUser, @Param('id', zod(idSchema)) id: string, @Param('userId', zod(idSchema)) userId: string): Promise<void> {
    unwrap(await this.acl.revoke(user, id, userId));
  }
}
