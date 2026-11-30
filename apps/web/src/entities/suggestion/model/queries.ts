import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { decideSuggestion, listSuggestions } from '../api/suggestion-api';

export const suggestionKeys = { list: (pageId: string) => ['suggestions', pageId] as const };

export const useSuggestions = (pageId: string) => useQuery({ queryKey: suggestionKeys.list(pageId), queryFn: () => listSuggestions(pageId, 'open'), refetchInterval: 4000 });

export const useDecide = (pageId: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { sid: string; decision: 'accept' | 'reject' }) => decideSuggestion(pageId, v.sid, v.decision),
    onSettled: () => qc.invalidateQueries({ queryKey: suggestionKeys.list(pageId) }),
  });
};
