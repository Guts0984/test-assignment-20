import { Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiNoContentResponse, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';
import { idSchema, paginationSchema } from '@docs/shared/schemas/common';
import { ApiErrors } from '../../common/api-errors';
import { CurrentUser } from '../../common/decorators';
import { unwrap } from '../../common/errors';
import type { AuthUser } from '../../common/request';
import { TOKENS } from '../../common/tokens';
import { zod } from '../../common/zod.pipe';
import { NotificationDto, UnreadCountDto } from '../files/dto/delivery.dto';
import type { NotificationsService } from './domain/notifications-service';

@ApiBearerAuth()
@ApiTags('notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(@Inject(TOKENS.NOTIFICATIONS) private readonly notifications: NotificationsService) {}

  @Get()
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'offset', required: false })
  @ApiOkResponse({ type: NotificationDto, isArray: true })
  @ApiErrors(401)
  async list(@CurrentUser() u: AuthUser, @Query(zod(paginationSchema)) q: { limit: number; offset: number }) {
    return unwrap(await this.notifications.list(u, q));
  }

  @Get('unread-count')
  @ApiOkResponse({ type: UnreadCountDto })
  @ApiErrors(401)
  async unread(@CurrentUser() u: AuthUser) {
    return unwrap(await this.notifications.unread(u));
  }

  @Post('read-all')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiErrors(401)
  async readAll(@CurrentUser() u: AuthUser): Promise<void> {
    unwrap(await this.notifications.markRead(u, 'all'));
  }

  @Post(':id/read')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiErrors(401)
  async read(@CurrentUser() u: AuthUser, @Param('id', zod(idSchema)) id: string): Promise<void> {
    unwrap(await this.notifications.markRead(u, id));
  }
}
