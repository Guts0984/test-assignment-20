import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { acceptInvitation, createTeam, inviteMember, listMembers, listTeams } from '../api/team-api';

export const teamKeys = { all: ['teams'] as const, members: (teamId: string) => ['teams', teamId, 'members'] as const };

export const useTeams = () => useQuery({ queryKey: teamKeys.all, queryFn: listTeams });
export const useMembers = (teamId: string | undefined) => useQuery({ queryKey: teamKeys.members(teamId ?? ''), queryFn: () => listMembers(teamId ?? ''), enabled: !!teamId });

export const useCreateTeam = () => {
  const qc = useQueryClient();
  return useMutation({ mutationFn: createTeam, onSuccess: () => qc.invalidateQueries({ queryKey: teamKeys.all }) });
};
export const useInvite = (teamId: string) => useMutation({ mutationFn: (email: string) => inviteMember(teamId, email) });
export const useAcceptInvitation = () => {
  const qc = useQueryClient();
  return useMutation({ mutationFn: acceptInvitation, onSuccess: () => qc.invalidateQueries({ queryKey: teamKeys.all }) });
};
