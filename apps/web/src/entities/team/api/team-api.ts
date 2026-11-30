import { api, must, type components } from '@/shared/api';

export type Team = components['schemas']['TeamDto'];
export type Member = components['schemas']['MemberDto'];

export const listTeams = async (): Promise<Team[]> => must(await api.GET('/api/teams'));
export const createTeam = async (name: string): Promise<Team> => must(await api.POST('/api/teams', { body: { name } }));
export const listMembers = async (teamId: string): Promise<Member[]> => must(await api.GET('/api/teams/{teamId}/members', { params: { path: { teamId } } }));
export const removeMember = async (teamId: string, userId: string): Promise<void> => void must(await api.DELETE('/api/teams/{teamId}/members/{userId}', { params: { path: { teamId, userId } } }));
export const inviteMember = async (teamId: string, email: string): Promise<void> => void must(await api.POST('/api/teams/{teamId}/invitations', { params: { path: { teamId } }, body: { email } }));
export const acceptInvitation = async (token: string): Promise<void> => void must(await api.POST('/api/invitations/accept', { body: { token } }));
