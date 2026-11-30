import { createZodDto } from 'nestjs-zod';
import { acceptInvitationSchema, createTeamSchema, invitationSchema, inviteSchema, memberSchema, teamSchema } from '@docs/shared/schemas/team';

export class CreateTeamDto extends createZodDto(createTeamSchema) {}
export class InviteDto extends createZodDto(inviteSchema) {}
export class AcceptInvitationDto extends createZodDto(acceptInvitationSchema) {}
export class TeamDto extends createZodDto(teamSchema) {}
export class MemberDto extends createZodDto(memberSchema) {}
export class InvitationDto extends createZodDto(invitationSchema) {}
