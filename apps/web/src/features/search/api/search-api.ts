import { api, must, type components } from '@/shared/api';

export type SearchHit = components['schemas']['SearchHitDto'];

export const search = async (q: string): Promise<SearchHit[]> => must(await api.GET('/api/search', { params: { query: { q, limit: 30 } } }));
