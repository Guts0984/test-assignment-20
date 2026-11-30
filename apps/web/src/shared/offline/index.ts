import { publicEnv } from '../config';
import { SHELL_CACHE } from './cache-name';

/** Lets an already opened page be reloaded without a network. Needs a secure context (https or localhost). */
export const registerOffline = (): void => {
  if ('serviceWorker' in navigator && publicEnv.NODE_ENV === 'production') void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
};

/** Keeps this page's HTML and every script and style it uses, so that the next reload works offline. Contains no document text. */
export const keepForOffline = async (path: string): Promise<void> => {
  if (!('caches' in window)) return;
  const assets = performance
    .getEntriesByType('resource')
    .map((e) => new URL(e.name))
    .filter((u) => u.origin === location.origin && u.pathname.startsWith('/_next/static/'))
    .map((u) => u.pathname + u.search);
  try {
    const cache = await caches.open(SHELL_CACHE);
    const missing = await Promise.all([...new Set(assets)].map(async (a) => ((await cache.match(a)) ? undefined : a)));
    await cache.addAll([path, ...missing.filter((a) => a !== undefined)]);
  } catch {
    // no network or no space right now: the copy kept earlier stays
  }
};
