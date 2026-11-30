import { z } from 'zod';
import { forget, recall, remember } from '@/shared/lib';

const KEY = 'after-sign-up';

/** Where to go after signing in: only a path of this site, never another address. */
export const safeNext = (next: string | null | undefined): string => (next && /^\/(?![/\\])/.test(next) ? next : '/');

export const withNext = (path: string, next: string): string => (next === '/' ? path : `${path}?next=${encodeURIComponent(next)}`);

/** The confirmation link is opened later, often in another tab, so where the person was going is kept on this device. */
export const rememberNext = (next: string): void => (next === '/' ? forget(KEY) : remember(KEY, next));

export const takeNext = (): string => {
  const next = safeNext(recall(KEY, z.string()));
  forget(KEY);
  return next;
};
