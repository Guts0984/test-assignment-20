import { randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import * as Y from 'yjs';
import { captureUpdate, newDoc } from '@docs/shared/doc/build';

export type Connected = { readonly socket: Socket };

export const connect = (baseUrl: string, token: string | undefined, opts: { origin?: string; ip?: string } = {}): Promise<Socket> =>
  new Promise((resolve, reject) => {
    const socket = io(baseUrl, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      auth: token === undefined ? {} : { token },
      ...(opts.origin ? { extraHeaders: { origin: opts.origin } } : {}),
      ...(opts.ip ? { localAddress: opts.ip } : {}),
    } as Parameters<typeof io>[1]);
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (e) => {
      socket.close();
      reject(Object.assign(new Error(e.message), { data: (e as { data?: unknown }).data }));
    });
  });

export const call = <T = unknown>(socket: Socket, event: string, payload: unknown, timeoutMs = 8000): Promise<T> =>
  socket.timeout(timeoutMs).emitWithAck(event, payload) as Promise<T>;

type Ack = { status: 'acked' | 'rejected' | 'retry'; seq?: number; duplicate?: boolean; code?: string; retryAfterMs?: number };

export type OpenDoc = {
  readonly socket: Socket;
  readonly doc: Y.Doc;
  readonly docId: string;
  readonly tabId: string;
  readonly joined: { yjsClientId: number; role: string; headSeq: number; epoch: number };
  /** Everything received after joining, in arrival order. */
  readonly received: { seq: number; kind: 'client' | 'server'; update: Uint8Array; authorId: string }[];
  readonly edit: (fn: () => void) => Promise<{ ack: Ack & { clientUpdateId: string }; update: Uint8Array; clientUpdateId: string }>;
  /** Sends an already-built update as-is (a hand-made attack). */
  readonly sendRaw: (update: Uint8Array, clientUpdateId?: string) => Promise<Ack & { clientUpdateId: string }>;
  /** Like a real client: "retry" (the owner is changing, a dependency is in flight) means send the same update again. */
  readonly editUntilAnswered: (fn: () => void) => Promise<Ack & { clientUpdateId: string }>;
  readonly close: () => void;
};

/** A deliberately bare client: join, keep a Y.Doc, send what it is told to. No retries, no outbox. */
export const openDoc = async (baseUrl: string, token: string, docId: string, opts: { tabId?: string } = {}): Promise<OpenDoc> => {
  const socket = await connect(baseUrl, token);
  const tabId = opts.tabId ?? randomUUID();
  const joined = await call<{ ok: boolean; code?: string; yjsClientId: number; role: string; headSeq: number; epoch: number; state?: Uint8Array }>(socket, 'doc:join', { docId, tabId, lastSeq: 0 });
  if (!joined.ok) {
    socket.close();
    throw new Error(`join refused: ${joined.code}`);
  }
  const doc = newDoc();
  if (joined.state) Y.applyUpdate(doc, new Uint8Array(joined.state));
  doc.clientID = joined.yjsClientId;
  const received: OpenDoc['received'] = [];
  socket.on('doc:updated', (m: { seq: number; kind: 'client' | 'server'; update: Uint8Array; authorId: string }) => {
    const update = new Uint8Array(m.update);
    received.push({ seq: m.seq, kind: m.kind, update, authorId: m.authorId });
    Y.applyUpdate(doc, update, 'remote');
  });
  const sendRaw: OpenDoc['sendRaw'] = (update, clientUpdateId = randomUUID()) => call(socket, 'doc:update', { docId, clientUpdateId, update });
  return {
    socket, doc, docId, tabId, joined, received, sendRaw,
    edit: async (fn) => {
      const update = captureUpdate(doc, fn, 'local');
      if (!update) throw new Error('the edit changed nothing');
      const clientUpdateId = randomUUID();
      return { ack: await sendRaw(update, clientUpdateId), update, clientUpdateId };
    },
    editUntilAnswered: async (fn) => {
      const update = captureUpdate(doc, fn, 'local');
      if (!update) throw new Error('the edit changed nothing');
      const clientUpdateId = randomUUID();
      let ack = await sendRaw(update, clientUpdateId);
      for (let i = 0; ack.status === 'retry' && i < 50; i++) {
        await new Promise((r) => setTimeout(r, Math.min(ack.retryAfterMs ?? 100, 500)));
        ack = await sendRaw(update, clientUpdateId);
      }
      return ack;
    },
    close: () => socket.close(),
  };
};
