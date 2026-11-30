import { api, must, type components } from '@/shared/api';

export type Thread = components['schemas']['ThreadDto'];

export const listThreads = async (id: string): Promise<Thread[]> => must(await api.GET('/api/pages/{id}/comments', { params: { path: { id } } }));
export const createThread = async (id: string, anchor: { start: string; end: string }, quote: string, body: string): Promise<Thread> =>
  must(await api.POST('/api/pages/{id}/comments', { params: { path: { id } }, body: { anchor, quote, body } }));
export const replyToThread = async (id: string, threadId: string, body: string) =>
  must(await api.POST('/api/pages/{id}/comments/{threadId}/replies', { params: { path: { id, threadId } }, body: { body } }));
export const setThreadState = async (id: string, threadId: string, action: 'resolve' | 'reopen'): Promise<void> => {
  const path = { id, threadId };
  void must(action === 'resolve' ? await api.POST('/api/pages/{id}/comments/{threadId}/resolve', { params: { path } }) : await api.POST('/api/pages/{id}/comments/{threadId}/reopen', { params: { path } }));
};
