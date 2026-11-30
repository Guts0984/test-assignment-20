import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { api, must } from '@/shared/api';
import { protectionsKey } from '../ui/protect-dialog';

/** Section id -> people allowed to edit it. Refreshed regularly so a new protection reaches people who are typing. */
export const useProtections = (pageId: string): ReadonlyMap<string, readonly string[]> => {
  const { data } = useQuery({
    queryKey: protectionsKey(pageId),
    queryFn: async () => must(await api.GET('/api/pages/{id}/protections', { params: { path: { id: pageId } } })),
    refetchInterval: 2000,
  });
  return useMemo(() => new Map((data ?? []).map((p) => [p.id, p.editors])), [data]);
};
