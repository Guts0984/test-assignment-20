'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { OutboxEntry } from '@docs/shared/sync-client/types';
import { createDocStore } from '@/shared/idb';
import { useSocket } from '@/shared/socket';
import { createDocSession, INITIAL_VIEW, type DocSession, type DocView } from './doc-session';
import { sendLeftovers } from './leftovers';
import { claimTabIdentity } from './tab-identity';

const noSubscribe = (): (() => void) => () => undefined;

/** Sessions of this tab that are still finishing, by document: the same document is opened again only after its last session is done with its identity and its local record. */
const closing = new Map<string, Promise<void>>();

export type OpenDoc = {
  readonly session: DocSession | undefined;
  readonly view: DocView;
  /** Refused edits that a tab which is gone had left. */
  readonly leftRejected: readonly OutboxEntry[];
};

/** Opens the document for as long as the component lives. The session is created inside the effect, so React's double-mount in development starts and stops it cleanly. */
export const useDocSession = (p: { docId: string; userId: string; onThreads: () => void }): OpenDoc => {
  const socket = useSocket();
  const [session, setSession] = useState<DocSession>();
  const [leftRejected, setLeftRejected] = useState<readonly OutboxEntry[]>([]);
  const onThreads = useRef(p.onThreads);
  onThreads.current = p.onThreads;

  useEffect(() => {
    let alive = true;
    const { docId, userId } = p;
    const identity = (closing.get(docId) ?? Promise.resolve()).then(() => (alive ? claimTabIdentity(userId, docId) : undefined));
    const opened = identity.then(async (id) => {
      if (!alive || !id) return undefined;
      const s = createDocSession({ docId, tabId: id.tabId, socket, store: createDocStore(userId, docId, id.tabId), onThreads: () => onThreads.current() });
      setSession(s);
      await s.start();
      const stopLeftovers = sendLeftovers({ docId, userId, ownTabId: id.tabId, socket, onRejected: (e) => setLeftRejected((r) => [...r, ...e]) });
      return { s, stopLeftovers };
    });
    // a tab that is closed or put to sleep writes down what was typed in the last moment
    const flush = (): void => void opened.then((o) => o?.s.engine.flush());
    window.addEventListener('pagehide', flush);
    return () => {
      alive = false;
      setSession(undefined);
      window.removeEventListener('pagehide', flush);
      const done = opened.then(async (o) => {
        o?.stopLeftovers();
        await o?.s.stop();
        (await identity)?.release();
      });
      closing.set(docId, done);
      void done.finally(() => closing.get(docId) === done && closing.delete(docId));
    };
    // the fields, not the object: a new object on every render must not reopen the document
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.docId, p.userId, socket]);

  const view = useSyncExternalStore(session ? session.subscribe : noSubscribe, session ? session.view : () => INITIAL_VIEW, () => INITIAL_VIEW);
  return { session, view, leftRejected };
};
