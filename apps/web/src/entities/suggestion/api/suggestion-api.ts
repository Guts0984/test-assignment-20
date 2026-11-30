import { api, must, type components } from '@/shared/api';

export type SuggestionInfo = components['schemas']['SuggestionDto'];

export const listSuggestions = async (pageId: string, state?: 'open' | 'accepted' | 'rejected'): Promise<SuggestionInfo[]> =>
  must(await api.GET('/api/pages/{id}/suggestions', { params: { path: { id: pageId }, query: state ? { state } : {} } }));
export const decideSuggestion = async (pageId: string, sid: string, decision: 'accept' | 'reject') =>
  must(await api.POST('/api/pages/{id}/suggestions/{sid}/decision', { params: { path: { id: pageId, sid } }, body: { decision } }));
