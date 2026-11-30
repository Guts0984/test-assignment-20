import { io, type Socket } from 'socket.io-client';

export type SocketManager = {
  /** A separate connection for the same person (it is not started yet). */
  readonly fork: () => SocketManager;
  readonly start: () => void;
  readonly stop: () => void;
  readonly connected: () => boolean;
  /** The id the server knows this connection by (it labels our own entry in the presence list). */
  readonly id: () => string | undefined;
  /** Sends one event and waits for its acknowledgement. A request that never answers means this server copy is gone or frozen: the connection is dropped so the browser reconnects, possibly to another copy. */
  readonly ask: (event: string, payload: unknown, timeoutMs?: number) => Promise<unknown>;
  readonly emit: (event: string, payload: unknown) => void;
  readonly on: (event: string, handler: (payload: unknown) => void) => () => void;
  readonly onConnect: (fn: () => void) => () => void;
  readonly onDisconnect: (fn: () => void) => () => void;
};

export type SocketDeps = {
  readonly path: string;
  readonly getToken: () => string | undefined;
  readonly refreshToken: () => Promise<'ok' | 'denied' | 'unreachable'>;
  /** The server says the session is over. */
  readonly onSignedOut: () => void;
};

const AUTH_CODES: ReadonlySet<unknown> = new Set(['UNAUTHENTICATED', 'TOKEN_EXPIRED', 'TOKEN_INVALID']);
const RETRY_MS = 1000;

/** One shared connection for the whole app: documents join over it and notifications arrive on it. */
export const createSocketManager = (d: SocketDeps): SocketManager => {
  let socket: Socket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const connectFns = new Set<() => void>();
  const disconnectFns = new Set<() => void>();
  const handlers = new Map<string, Set<(payload: unknown) => void>>();

  /** socket.io does not reconnect by itself after a refused handshake or a disconnect made by the server. */
  const reconnect = async (s: Socket, renew: boolean): Promise<void> => {
    const result = renew ? await d.refreshToken() : 'ok';
    if (socket !== s) return;
    if (result === 'denied') return d.onSignedOut();
    clearTimeout(retry);
    retry = setTimeout(() => socket === s && s.connect(), result === 'ok' ? 100 : RETRY_MS);
  };

  const bind = (s: Socket): void => {
    s.on('connect', () => connectFns.forEach((f) => f()));
    s.on('disconnect', (reason) => {
      disconnectFns.forEach((f) => f());
      if (reason === 'io server disconnect') void reconnect(s, true); // an expired session check, or access to a page was cut
    });
    s.on('connect_error', (e) => {
      if (s.active) return; // a network problem: socket.io keeps trying
      const code = (e as { data?: { code?: unknown } }).data?.code;
      if (AUTH_CODES.has(code)) void reconnect(s, true);
      else {
        clearTimeout(retry);
        retry = setTimeout(() => socket === s && s.connect(), RETRY_MS * 2);
      }
    });
    s.onAny((event: string, payload: unknown) => handlers.get(event)?.forEach((h) => h(payload)));
  };

  return {
    fork: () => createSocketManager(d),
    start: () => {
      if (socket) return;
      socket = io({
        path: d.path,
        transports: ['websocket'],
        reconnection: true,
        reconnectionDelay: 150,
        reconnectionDelayMax: 1000,
        randomizationFactor: 0.5,
        timeout: 1500, // a frozen copy accepts the connection and never answers: give up quickly and try another
        auth: (cb) => cb({ token: d.getToken() ?? '' }),
      });
      bind(socket);
    },
    stop: () => {
      clearTimeout(retry);
      socket?.removeAllListeners();
      socket?.close();
      socket = undefined;
    },
    connected: () => socket?.connected === true,
    id: () => socket?.id,
    ask: async (event, payload, timeoutMs = 2500) => {
      const s = socket;
      if (!s?.connected) throw new Error('not connected');
      try {
        return (await s.timeout(timeoutMs).emitWithAck(event, payload)) as unknown;
      } catch (e) {
        if (socket === s) s.io.engine.close();
        throw e;
      }
    },
    emit: (event, payload) => {
      if (socket?.connected) socket.emit(event, payload);
    },
    on: (event, handler) => {
      const set = handlers.get(event) ?? new Set();
      set.add(handler);
      handlers.set(event, set);
      return () => set.delete(handler);
    },
    onConnect: (fn) => {
      connectFns.add(fn);
      return () => connectFns.delete(fn);
    },
    onDisconnect: (fn) => {
      disconnectFns.add(fn);
      return () => disconnectFns.delete(fn);
    },
  };
};
