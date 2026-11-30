import { z } from 'zod';
import { publicEnv } from '../config';
import { setAccessToken } from './session-token';

/** `denied`: the server says there is no session. `unreachable`: we could not ask, which says nothing about the session. */
export type RefreshResult = 'ok' | 'denied' | 'unreachable';

const bodySchema = z.object({ accessToken: z.string().min(1) });

const rotate = async (): Promise<RefreshResult> => {
  try {
    const res = await fetch(`${publicEnv.NEXT_PUBLIC_API_URL}/auth/refresh`, { method: 'POST', credentials: 'include', headers: { accept: 'application/json' } });
    if (res.status === 401 || res.status === 403) return 'denied';
    const body = res.ok ? bodySchema.safeParse(await res.json()) : undefined;
    if (!body?.success) return 'unreachable';
    setAccessToken(body.data.accessToken);
    return 'ok';
  } catch {
    return 'unreachable';
  }
};

let refreshing: Promise<RefreshResult> | undefined;

const exclusive = async (): Promise<RefreshResult> => {
  const locks = navigator.locks as LockManager | undefined; // absent outside a secure context
  return locks ? await locks.request('session-refresh', rotate) : rotate();
};

/**
 * Refresh tokens are single-use and reuse ends the session, so rotation must never race: one at a time in this tab, and
 * (through a browser-wide lock) one at a time across every tab that shares the cookie.
 */
export const refreshSession = (): Promise<RefreshResult> => {
  const current = (refreshing ??= exclusive().finally(() => {
    refreshing = undefined;
  }));
  return current;
};
