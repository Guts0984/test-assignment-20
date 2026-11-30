import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { idSchema } from '@docs/shared/schemas/common';
import { acceptInvitationSchema, createTeamSchema, inviteSchema } from '@docs/shared/schemas/team';
import { ApiErrors } from '../../common/api-errors';
import { ClientIp, CurrentUser } from '../../common/decorators';
import { unwrap } from '../../common/errors';
import type { AuthUser } from '../../common/request';
import { TOKENS } from '../../common/tokens';
import { zod } from '../../common/zod.pipe';
import type { TeamsService } from './domain/teams-service';
import { AcceptInvitationDto, CreateTeamDto, InvitationDto, InviteDto, MemberDto, TeamDto } from './dto/teams.dto';

@ApiBearerAuth()
@ApiTags('teams')
@Controller()
export class TeamsController {
  constructor(@Inject(TOKENS.TEAMS) private readonly teams: TeamsService) {}

  @Post('teams')
  @ApiBody({ type: CreateTeamDto })
  @ApiCreatedResponse({ type: TeamDto })
  @ApiErrors(401)
  async create(@CurrentUser() user: AuthUser, @Body(zod(createTeamSchema)) body: { name: string }) {
    return unwrap(await this.teams.create(user, body.name));
  }

  @Get('teams')
  @ApiOkResponse({ type: TeamDto, isArray: true })
  @ApiErrors(401)
  async list(@CurrentUser() user: AuthUser) {
    return unwrap(await this.teams.list(user));
  }

  @Get('teams/:teamId/members')
  @ApiOkResponse({ type: MemberDto, isArray: true })
  @ApiErrors(401, 404)
  async members(@CurrentUser() user: AuthUser, @Param('teamId', zod(idSchema)) teamId: string) {
    return unwrap(await this.teams.members(user, teamId));
  }

  @Delete('teams/:teamId/members/:userId')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiErrors(401, 403, 404)
  async removeMember(@CurrentUser() user: AuthUser, @Param('teamId', zod(idSchema)) teamId: string, @Param('userId', zod(idSchema)) userId: string): Promise<void> {
    unwrap(await this.teams.removeMember(user, teamId, userId));
  }

  @Post('teams/:teamId/invitations')
  @ApiBody({ type: InviteDto })
  @ApiCreatedResponse({ type: InvitationDto })
  @ApiErrors(401, 403, 404, 409)
  async invite(
    @CurrentUser() user: AuthUser,
    @Param('teamId', zod(idSchema)) teamId: string,
    @Body(zod(inviteSchema)) body: { email: string },
    @ClientIp() ip: string,
  ) {
    return unwrap(await this.teams.invite(user, teamId, body.email, ip));
  }

  @Post('invitations/accept')
  @HttpCode(200)
  @ApiBody({ type: AcceptInvitationDto })
  @ApiOkResponse({ type: TeamDto })
  @ApiErrors(401, 404)
  async accept(@CurrentUser() user: AuthUser, @Body(zod(acceptInvitationSchema)) body: { token: string }) {
    return unwrap(await this.teams.accept(user, body.token));
  }
}
