'use client';

import { useUrlParams, useUrlPath } from '@/shared/lib';

import { useRouter } from 'next/navigation';
import { useCallback } from 'react';

export type Panel = 'comments' | 'suggestions' | 'history' | undefined;
const PANELS: readonly string[] = ['comments', 'suggestions', 'history'];

/** The open panel, the open comment thread and the compared versions are the URL, so reload and Back restore them. */
export const useDocUrlState = () => {
  const params = useUrlParams();
  const router = useRouter();
  const path = useUrlPath();
  const panelParam = params.get('panel');
  const set = useCallback(
    (patch: Record<string, string | undefined>, push = false) => {
      const next = new URLSearchParams(params.toString());
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) next.delete(k);
        else next.set(k, v);
      }
      const url = `${path}${next.size ? `?${next}` : ''}`;
      if (push) router.push(url);
      else router.replace(url);
    },
    [params, router, path],
  );
  return {
    panel: (panelParam && PANELS.includes(panelParam) ? panelParam : undefined) as Panel,
    thread: params.get('thread') ?? undefined,
    from: params.get('from') ?? undefined,
    to: params.get('to') ?? undefined,
    tab: (params.get('tab') === 'authors' ? 'authors' : 'versions') as 'versions' | 'authors',
    set,
  };
};
