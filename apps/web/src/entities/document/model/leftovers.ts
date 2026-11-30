import type { OutboxEntry } from '@docs/shared/sync-client/types';
import { createLeftoverStore, tabsWithUnsentEdits } from '@/shared/idb';
import type { SocketManager } from '@/shared/socket';
import { createDocSession } from './doc-session';
import { holdIdentity } from './tab-identity';

export type LeftoverDeps = {
  readonly docId: string;
  readonly userId: string;
  readonly ownTabId: string;
  readonly socket: SocketManager;
  /** Edits of a tab that is gone which the server refused: their author must see them too. */
  readonly onRejected: (entries: readonly OutboxEntry[]) => void;
};

/** Sends what one gone tab left, under its own identity and ids, over its own connection. Nothing new is ever written under that identity here. */
const sendOne = async (d: LeftoverDeps, tabId: string, stopped: () => boolean, onStop: (fn: () => void) => void): Promise<void> => {
  const release = await holdIdentity(d.userId, d.docId, tabId);
  if (!release) return; // its tab is open and sends them itself
  const socket = d.socket.fork();
  const session = createDocSession({ docId: d.docId, tabId, socket, store: createLeftoverStore(d.userId, d.docId, tabId), onThreads: () => undefined });
  await session.start();
  const before = session.engine.rejected().length;
  if (!stopped()) {
    socket.start();
    await new Promise<void>((resolve) => {
      const over = (): boolean => session.engine.outbox().length === 0 || session.view().status === 'denied' || session.view().status === 'revoked';
      const check = (): void => void (over() && resolve());
      onStop(resolve);
      session.subscribe(check);
      check();
    });
  }
  const refused = session.engine.rejected().slice(before);
  if (refused.length > 0) d.onRejected(refused);
  await session.stop();
  socket.stop();
  release();
};

/** Sends everything tabs that are gone left unconfirmed for this document. Returns how to stop. */
export const sendLeftovers = (d: LeftoverDeps): (() => void) => {
  let isStopped = false;
  const stops = new Set<() => void>();
  void tabsWithUnsentEdits(d.userId, d.docId).then(async (tabs) => {
    for (const tab of tabs.filter((t) => t !== d.ownTabId)) {
      if (!isStopped) await sendOne(d, tab, () => isStopped, (fn) => stops.add(fn));
    }
  });
  return () => {
    isStopped = true;
    stops.forEach((f) => f());
  };
};
