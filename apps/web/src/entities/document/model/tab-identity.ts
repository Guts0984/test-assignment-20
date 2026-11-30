import { z } from 'zod';
import { tabsWithUnsentEdits } from '@/shared/idb';
import { newId } from '@/shared/lib';

export type TabIdentity = { readonly tabId: string; readonly release: () => void };

const OWN_WAIT_MS = 800;
const KEY = 'tab-id';

/** Locks need a secure context (https or localhost). Without them nothing can tell whether another tab uses an identity. */
const lockManager = (): LockManager | undefined => navigator.locks as LockManager | undefined;

const keepTabId = (id: string): string => {
  try {
    sessionStorage.setItem(KEY, id);
  } catch {
    // storage is off: the id lives as long as the page
  }
  return id;
};

/** One id per browser tab (it survives a reload), so the server keeps the same author id for this tab's edits. */
const ownTabId = (): string => {
  try {
    const existing = z.uuid().safeParse(sessionStorage.getItem(KEY));
    if (existing.success) return existing.data;
  } catch {
    // see keepTabId
  }
  return keepTabId(newId());
};

/** Holds `name` until released. Undefined if another tab has it (for longer than `waitMs`). */
const hold = (locks: LockManager, name: string, waitMs: number): Promise<(() => void) | undefined> =>
  new Promise((resolve) => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), waitMs);
    locks
      .request(name, { signal: abort.signal }, () => {
        clearTimeout(timer);
        return new Promise<void>((release) => resolve(release));
      })
      .catch(() => resolve(undefined));
  });

const lockName = (userId: string, docId: string, tabId: string): string => `doc-tab:${userId}:${docId}:${tabId}`;

/** The identity of a tab that is gone, for as long as it is needed. Undefined while its tab is alive. */
export const holdIdentity = async (userId: string, docId: string, tabId: string): Promise<(() => void) | undefined> => {
  const locks = lockManager();
  return locks ? hold(locks, lockName(userId, docId, tabId), 50) : () => undefined;
};

/**
 * Which tab identity this document is opened under. Two tabs never write under one identity: their edits would carry the
 * same author id and the same clocks, and the server would take one tab's text for a repeat of the other's.
 *  - Normally it is the tab's own. A duplicated tab (it copied the id) finds it taken and gets its own from then on.
 *  - A tab that is gone (closed, crashed) and left unconfirmed edits here is continued: they are shown and can be edited.
 *  - Without locks every page load is a new identity; the edits left by others are sent by `sendLeftovers`.
 */
export const claimTabIdentity = async (userId: string, docId: string): Promise<TabIdentity> => {
  const locks = lockManager();
  if (!locks) return { tabId: newId(), release: () => undefined };
  const own = ownTabId();
  const unsent = await tabsWithUnsentEdits(userId, docId);
  const candidates = [...(unsent.includes(own) ? [own] : []), ...unsent.filter((t) => t !== own), ...(unsent.includes(own) ? [] : [own])];
  for (const tabId of candidates) {
    const release = await hold(locks, lockName(userId, docId, tabId), tabId === own ? OWN_WAIT_MS : 50);
    if (release) return { tabId, release };
  }
  const tabId = keepTabId(newId());
  return { tabId, release: (await hold(locks, lockName(userId, docId, tabId), OWN_WAIT_MS)) ?? (() => undefined) };
};
