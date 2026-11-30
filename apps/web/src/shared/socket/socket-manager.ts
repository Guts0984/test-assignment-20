import { io, type Socket } from 'socket.io-client';

export type SocketManager = {
  readonly start: () => void;
  readonly stop: () => void;
  readonly connected: () => boolean;
  /** The id the server knows this connection by (it labels our own entry in the presence list). */
  readonly id: () => string | undefined;
  /** Sends one event and waits for its acknowledgement. A request that never answers means this server copy is gone or frozen: the connection is dropped so the browser reconnects, possibly to another copy. */
  readonly ask: <T>(event: string, payload: unknown, timeoutMs?: number) => Promise<T>;
  readonly emit: (event: string, payload: unknown) => void;
  readonly on: (event: string, handler: (payload: never) => void) => () => void;
  readonly onConnect: (fn: () => void) => () => void;
  readonly onDisconnect: (fn: () => void) => () => void;
};

export type SocketDeps = { readonly path: string; readonly getToken: () => string | undefined; readonly refreshToken: () => Promise<boolean> };

/** One shared connection for the whole app: documents join over it and notifications arrive on it. */
export const createSocketManager = (d: SocketDeps): SocketManager => {
  let socket: Socket | undefined;
  const connectFns = new Set<() => void>();
  const disconnectFns = new Set<() => void>();
  const handlers = new Map<string, Set<(payload: never) => void>>();

  const bind = (s: Socket): void => {
    s.on('connect', () => connectFns.forEach((f) => f()));
    s.on('disconnect', () => disconnectFns.forEach((f) => f()));
    s.on('connect_error', async () => {
      // an expired access token is the usual reason: refresh it, then socket.io's own backoff retries with the new one
      await d.refreshToken();
    });
    s.onAny((event: string, payload: unknown) => handlers.get(event)?.forEach((h) => h(payload as never)));
  };

  return {
    start: () => {
      if (socket) return;
      socket = io({
        path: d.path,
        transports: ['websocket'],
        reconnection: true,
        reconnectionDelay: 150,
        reconnectionDelayMax: 1500,
        randomizationFactor: 0.5,
        auth: (cb) => cb({ token: d.getToken() ?? '' }),
      });
      bind(socket);
    },
    stop: () => {
      socket?.removeAllListeners();
      socket?.close();
      socket = undefined;
    },
    connected: () => socket?.connected === true,
    id: () => socket?.id,
    ask: async <T,>(event: string, payload: unknown, timeoutMs = 4000): Promise<T> => {
      const s = socket;
      if (!s?.connected) throw new Error('not connected');
      try {
        return (await s.timeout(timeoutMs).emitWithAck(event, payload)) as T;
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
