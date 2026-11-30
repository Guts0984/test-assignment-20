'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createDocStore } from '@/shared/idb';
import { useSocket } from '@/shared/socket';
import { createDocSession, type DocSession, type DocView } from './doc-session';

/** One tab id per browser tab (it survives a reload), so the server keeps the same author id for this tab's edits. */
const tabId = (): string => {
  try {
    const existing = sessionStorage.getItem('tab-id');
    if (existing) return existing;
    const fresh = crypto.randomUUID();
    sessionStorage.setItem('tab-id', fresh);
    return fresh;
  } catch {
    return crypto.randomUUID();
  }
};

const INITIAL: DocView = { status: 'loading', loaded: false, saveState: 'offline', rejectedCount: 0, outboxSize: 0, canEditOffline: false, role: undefined, directEditBanned: false, peers: [], generation: 0, epochSeen: 0 };
const noSubscribe = (): (() => void) => () => undefined;

/** Opens the document for as long as the component lives. The session is created inside the effect, so React's double-mount in development starts and stops it cleanly. */
export const useDocSession = (p: { docId: string; userId: string; onThreads: () => void }): { session: DocSession | undefined; view: DocView } => {
  const socket = useSocket();
  const [session, setSession] = useState<DocSession>();
  const onThreads = useRef(p.onThreads);
  onThreads.current = p.onThreads;

  useEffect(() => {
    const id = tabId();
    const s = createDocSession({ docId: p.docId, tabId: id, socket, store: createDocStore(p.userId, p.docId, id), onThreads: () => onThreads.current() });
    setSession(s);
    void s.start();
    return () => {
      s.stop();
      setSession(undefined);
    };
  }, [p.docId, p.userId, socket]);

  const view = useSyncExternalStore(session ? session.subscribe : noSubscribe, session ? session.view : () => INITIAL, () => INITIAL);
  return { session, view };
};
