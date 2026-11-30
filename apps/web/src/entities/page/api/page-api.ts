import { pageSchema } from '@docs/shared/schemas/page';
import { api, isUnreachable, must, type components } from '@/shared/api';
import { forget, recall, remember } from '@/shared/lib';

export type PageInfo = components['schemas']['PageDto'];
export type Share = components['schemas']['ShareDto'];
type Role = 'viewer' | 'commenter' | 'editor';

export const listPages = async (teamId: string): Promise<PageInfo[]> => must(await api.GET('/api/teams/{teamId}/pages', { params: { path: { teamId } } }));
export const listTrash = async (teamId: string): Promise<PageInfo[]> => must(await api.GET('/api/teams/{teamId}/trash', { params: { path: { teamId } } }));
export const getPageOrRemembered = async (userId: string, id: string): Promise<PageInfo> => {
  const key = `page:${userId}:${id}`;
  try {
    const page = must(await api.GET('/api/pages/{id}', { params: { path: { id } } }));
    remember(key, page);
    return page;
  } catch (e) {
    const known = isUnreachable(e) ? recall(key, pageSchema) : undefined;
    if (known) return known;
    if (!isUnreachable(e)) forget(key);
    throw e;
  }
};
export const createPage = async (teamId: string, title: string, parentId: string | null): Promise<PageInfo> =>
  must(await api.POST('/api/teams/{teamId}/pages', { params: { path: { teamId } }, body: { title, parentId } }));
export const updatePage = async (id: string, body: { title?: string; directEditBanned?: boolean }): Promise<PageInfo> =>
  must(await api.PATCH('/api/pages/{id}', { params: { path: { id } }, body }));
export const movePage = async (id: string, parentId: string | null, position: number): Promise<PageInfo> =>
  must(await api.POST('/api/pages/{id}/move', { params: { path: { id } }, body: { parentId, position } }));
export const trashPage = async (id: string): Promise<void> => void must(await api.DELETE('/api/pages/{id}', { params: { path: { id } } }));
export const restorePage = async (id: string): Promise<PageInfo> => must(await api.POST('/api/pages/{id}/restore', { params: { path: { id } } }));

export const listShares = async (id: string): Promise<Share[]> => must(await api.GET('/api/pages/{id}/shares', { params: { path: { id } } }));
export const setShare = async (id: string, userId: string, role: Role): Promise<void> =>
  void must(await api.PUT('/api/pages/{id}/shares/{userId}', { params: { path: { id, userId } }, body: { role } }));
export const removeShare = async (id: string, userId: string): Promise<void> => void must(await api.DELETE('/api/pages/{id}/shares/{userId}', { params: { path: { id, userId } } }));
export const createPublicLink = async (id: string): Promise<{ token: string }> => must(await api.POST('/api/pages/{id}/public-link', { params: { path: { id } } }));
export const revokePublicLink = async (id: string): Promise<void> => void must(await api.DELETE('/api/pages/{id}/public-link', { params: { path: { id } } }));
