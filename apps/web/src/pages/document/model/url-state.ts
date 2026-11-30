'use client';

import { useCallback } from 'react';
import { useUrlParams, useUrlPath } from '@/shared/lib';

export type Panel = 'comments' | 'suggestions' | 'history' | undefined;
const PANELS: readonly string[] = ['comments', 'suggestions', 'history'];

/** The open panel, the open comment thread and the compared versions are the URL, so reload and Back restore them. */
export const useDocUrlState = () => {
  const params = useUrlParams();
  const path = useUrlPath();
  const panelParam = params.get('panel');
  const set = useCallback(
    (patch: Record<string, string | undefined>) => {
      const next = new URLSearchParams(params.toString());
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) next.delete(k);
        else next.set(k, v);
      }
      if (next.toString() === params.toString()) return;
      // the browser's own history (Next follows it): nothing is requested from the server, so it works without a network too
      window.history.pushState(null, '', `${path}${next.size ? `?${next}` : ''}`);
    },
    [params, path],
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
