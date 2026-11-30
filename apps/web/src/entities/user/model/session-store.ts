import { useSyncExternalStore } from 'react';
import type { User } from '@docs/shared/schemas/auth';

export type SessionState = { readonly status: 'loading' } | { readonly status: 'anonymous' } | { readonly status: 'authenticated'; readonly user: User };

let state: SessionState = { status: 'loading' };
const listeners = new Set<() => void>();

export const getSession = (): SessionState => state;
export const setSession = (next: SessionState): void => {
  state = next;
  listeners.forEach((l) => l());
};

const subscribe = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

export const useSession = (): SessionState => useSyncExternalStore(subscribe, getSession, getSession);

/** For pages that only render when signed in. */
export const useCurrentUser = (): User | undefined => {
  const s = useSession();
  return s.status === 'authenticated' ? s.user : undefined;
};
