import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createPage, createPublicLink, getPage, listPages, listShares, listTrash, movePage, removeShare, restorePage, revokePublicLink, setShare, trashPage, updatePage } from '../api/page-api';

export const pageKeys = {
  list: (teamId: string) => ['pages', 'list', teamId] as const,
  trash: (teamId: string) => ['pages', 'trash', teamId] as const,
  one: (id: string) => ['pages', 'one', id] as const,
  shares: (id: string) => ['pages', 'shares', id] as const,
};

export const usePages = (teamId: string | undefined) => useQuery({ queryKey: pageKeys.list(teamId ?? ''), queryFn: () => listPages(teamId ?? ''), enabled: !!teamId });
export const useTrash = (teamId: string | undefined) => useQuery({ queryKey: pageKeys.trash(teamId ?? ''), queryFn: () => listTrash(teamId ?? ''), enabled: !!teamId });
export const usePage = (id: string) => useQuery({ queryKey: pageKeys.one(id), queryFn: () => getPage(id), retry: false });
export const useShares = (id: string, enabled: boolean) => useQuery({ queryKey: pageKeys.shares(id), queryFn: () => listShares(id), enabled });

/** Every page mutation refreshes the lists it can change. */
const useRefresh = () => {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['pages'] });
};

export const useCreatePage = (teamId: string) => {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (v: { title: string; parentId: string | null }) => createPage(teamId, v.title, v.parentId), onSuccess: refresh });
};
export const useUpdatePage = (id: string) => {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (v: { title?: string; directEditBanned?: boolean }) => updatePage(id, v), onSuccess: refresh });
};
export const useMovePage = () => {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (v: { id: string; parentId: string | null; position: number }) => movePage(v.id, v.parentId, v.position), onSuccess: refresh });
};
export const useTrashPage = () => {
  const refresh = useRefresh();
  return useMutation({ mutationFn: trashPage, onSuccess: refresh });
};
export const useRestorePage = () => {
  const refresh = useRefresh();
  return useMutation({ mutationFn: restorePage, onSuccess: refresh });
};
export const useSetShare = (id: string) => {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (v: { userId: string; role: 'viewer' | 'commenter' | 'editor' }) => setShare(id, v.userId, v.role), onSuccess: refresh });
};
export const useRemoveShare = (id: string) => {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (userId: string) => removeShare(id, userId), onSuccess: refresh });
};
export const usePublicLink = (id: string) => {
  const refresh = useRefresh();
  return {
    create: useMutation({ mutationFn: () => createPublicLink(id), onSuccess: refresh }),
    revoke: useMutation({ mutationFn: () => revokePublicLink(id), onSuccess: refresh }),
  };
};
