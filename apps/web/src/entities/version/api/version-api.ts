import { api, must, type components } from '@/shared/api';

export type VersionInfo = components['schemas']['VersionDto'];
export type Change = components['schemas']['ChangeDto'];
export type AuthorRun = components['schemas']['AuthorRunDto'];

export const listVersions = async (id: string): Promise<VersionInfo[]> => must(await api.GET('/api/pages/{id}/versions', { params: { path: { id } } }));
export const createVersion = async (id: string, label?: string): Promise<VersionInfo> =>
  must(await api.POST('/api/pages/{id}/versions', { params: { path: { id } }, body: label ? { label } : {} }));
export const diffVersions = async (id: string, from: string, to: string): Promise<Change[]> =>
  must(await api.GET('/api/pages/{id}/versions/diff', { params: { path: { id }, query: { from, to } } }));
export const authorship = async (id: string, version?: string): Promise<AuthorRun[]> =>
  must(await api.GET('/api/pages/{id}/authorship', { params: { path: { id }, query: version ? { version } : {} } }));
export const restoreVersion = async (id: string, versionId: string) => must(await api.POST('/api/pages/{id}/versions/{versionId}/restore', { params: { path: { id, versionId } } }));
