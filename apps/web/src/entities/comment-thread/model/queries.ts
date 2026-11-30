import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createThread, listThreads, replyToThread, setThreadState } from '../api/thread-api';

export const threadKeys = { list: (pageId: string) => ['threads', pageId] as const };

export const useThreads = (pageId: string) => useQuery({ queryKey: threadKeys.list(pageId), queryFn: () => listThreads(pageId) });

const useRefresh = (pageId: string) => {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: threadKeys.list(pageId) });
};

export const useCreateThread = (pageId: string) => {
  const refresh = useRefresh(pageId);
  return useMutation({ mutationFn: (v: { anchor: { start: string; end: string }; quote: string; body: string }) => createThread(pageId, v.anchor, v.quote, v.body), onSuccess: refresh });
};
export const useReply = (pageId: string) => {
  const refresh = useRefresh(pageId);
  return useMutation({ mutationFn: (v: { threadId: string; body: string }) => replyToThread(pageId, v.threadId, v.body), onSuccess: refresh });
};
export const useThreadState = (pageId: string) => {
  const refresh = useRefresh(pageId);
  return useMutation({ mutationFn: (v: { threadId: string; action: 'resolve' | 'reopen' }) => setThreadState(pageId, v.threadId, v.action), onSuccess: refresh });
};
