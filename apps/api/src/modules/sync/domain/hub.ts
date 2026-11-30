import type { Server } from 'socket.io';
import { EVENTS } from '@docs/shared/protocol/events';
import type { Committed } from './write-engine';

const PRESENCE_WAIT_MS = 400;

export const roomOf = (docId: string): string => `doc:${docId}`;
export const sessionRoom = (sessionId: string): string => `session:${sessionId}`;

/** The running Socket.IO server, set by the gateway once it exists. Domain code talks to this, never to Socket.IO directly. */
export type Hub = {
  readonly attach: (server: Server) => void;
  /** Sends a committed update to every client of the document on every api copy (through the Redis adapter). */
  readonly broadcast: (c: Committed) => void;
  /** Tells this copy's clients how far the document has been committed, so a missed broadcast is noticed. */
  readonly hintHead: (docId: string, seq: number) => void;
  /** Tells every client of the document that its comment threads changed (they refetch them). */
  readonly threadsChanged: (docId: string) => void;
  /** Tells a user's live connections (any copy) that they have a new notification. */
  readonly notifyUser: (userId: string) => void;
  /** Removes a user's connections to a document on THIS copy. */
  readonly kick: (docId: string, userId: string) => Promise<number>;
  /** Cuts this copy's connections of one login session (it was logged out or revoked). */
  readonly endSession: (sessionId: string) => void;
  readonly disconnectAll: () => void;
  readonly hasSubscribers: (docId: string) => boolean;
  /** Everyone connected to the document on any api copy (through the adapter). */
  readonly members: (docId: string) => Promise<readonly { id: string; data: { userId: string; name: string; cursor: { anchor: string; head: string } | null } }[]>;
};

export const createHub = (): Hub => {
  let server: Server | undefined;
  const need = (): Server => {
    if (!server) throw new Error('socket server is not attached yet');
    return server;
  };

  return {
    attach: (s) => {
      server = s;
    },
    broadcast: (c) => {
      server?.to(roomOf(c.docId)).emit(EVENTS.broadcast, {
        docId: c.docId, seq: c.seq, kind: c.kind, update: c.update, authorId: c.authorId, aclVersion: c.aclVersion, epoch: c.epoch,
      });
    },
    hintHead: (docId, seq) => {
      server?.local.to(roomOf(docId)).emit(EVENTS.head, { docId, seq });
    },
    threadsChanged: (docId) => {
      server?.to(roomOf(docId)).emit(EVENTS.threads, { docId });
    },
    notifyUser: (userId) => {
      server?.to(`user:${userId}`).emit(EVENTS.notification, { userId });
    },
    kick: async (docId, userId) => {
      const sockets = await need().local.in(roomOf(docId)).fetchSockets();
      let kicked = 0;
      for (const s of sockets) {
        if ((s.data as { userId?: string }).userId !== userId) continue;
        s.leave(roomOf(docId));
        s.emit(EVENTS.revoked, { docId });
        kicked++;
      }
      return kicked;
    },
    endSession: (sessionId) => {
      server?.local.in(sessionRoom(sessionId)).disconnectSockets(true);
    },
    disconnectAll: () => {
      server?.local.disconnectSockets(true);
    },
    hasSubscribers: (docId) => (server?.sockets.adapter.rooms.get(roomOf(docId))?.size ?? 0) > 0,
    members: async (docId) => {
      const shape = (xs: readonly { id: string; data: unknown }[]) => xs.map((s) => ({ id: s.id, data: s.data as { userId: string; name: string; cursor: { anchor: string; head: string } | null } }));
      // Asking every copy can only be as fast as the slowest one. Presence is a nicety: if the cluster does not
      // answer quickly (a copy is frozen or gone), list this copy's own connections instead of failing the join.
      const cluster = need().in(roomOf(docId)).fetchSockets();
      const quick = new Promise<'slow'>((resolve) => setTimeout(() => resolve('slow'), PRESENCE_WAIT_MS));
      const winner = await Promise.race([cluster.then(shape, () => 'failed' as const), quick]);
      if (winner !== 'slow' && winner !== 'failed') return winner;
      cluster.catch(() => undefined);
      return shape(await need().local.in(roomOf(docId)).fetchSockets());
    },
  };
};
