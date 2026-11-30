'use client';

import { useUrlParams, useUrlPath } from '@/shared/lib';

import { useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { useSession } from '@/entities/user';
import { Spinner } from '@/shared/ui';

/** Pages behind sign-in: an anonymous visitor is sent to the login form and brought back afterwards. */
export const RequireAuth = ({ children }: { children: ReactNode }) => {
  const session = useSession();
  const router = useRouter();
  const path = useUrlPath();
  const query = useUrlParams().toString();
  useEffect(() => {
    if (session.status === 'anonymous') router.replace(`/login?next=${encodeURIComponent(query ? `${path}?${query}` : path)}`);
  }, [session.status, router, path, query]);
  if (session.status !== 'authenticated') return <main className="p-6"><Spinner /></main>;
  return <>{children}</>;
};
