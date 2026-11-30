'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useMemo } from 'react';

const EMPTY = new URLSearchParams();

/** The query string of the current URL (never null, which Next's own hook may return outside a page). */
export const useUrlParams = (): URLSearchParams => {
  const p = useSearchParams();
  return useMemo(() => (p ? new URLSearchParams(p.toString()) : EMPTY), [p]);
};

export const useUrlPath = (): string => usePathname() ?? '/';
