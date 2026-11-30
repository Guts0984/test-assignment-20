import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const target = vi.hoisted(() => ({ url: '' }));
vi.mock('socket.io-client', async (original) => {
  const real = await original<typeof import('socket.io-client')>();
  return { ...real, io: (opts: Parameters<typeof real.io>[1]) => real.io(target.url, opts) }; // in the browser the page's own origin is used
});
const { createSocketManager } = await import('./socket-manager');

let http: HttpServer;
let server: Server;
let valid: Set<string>;
let token: string;
const refreshes: string[] = [];
let refreshResult: 'ok' | 'denied' | 'unreachable';
let signedOut = 0;
let manager: ReturnType<typeof createSocketManager>;

beforeEach(async () => {
  valid = new Set(['t1']);
  token = 't1';
  refreshes.length = 0;
  refreshResult = 'ok';
  signedOut = 0;
  http = createServer();
  server = new Server(http, { transports: ['websocket'] });
  server.use((s, next) => {
    const t = (s.handshake.auth as { token: string }).token;
    next(valid.has(t) ? undefined : Object.assign(new Error('handshake refused'), { data: { code: 'TOKEN_EXPIRED' } }));
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  target.url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  manager = createSocketManager({
    path: '/socket.io', getToken: () => token, onSignedOut: () => void signedOut++,
    refreshToken: async () => { refreshes.push(token); if (refreshResult === 'ok') { token = 't2'; valid.add('t2'); } return refreshResult; },
  });
});
afterEach(async () => {
  manager.stop();
  await server.close();
});
const until = (fn: () => boolean) => vi.waitFor(() => expect(fn()).toBe(true), { timeout: 4000, interval: 20 });

describe('socket manager', () => {
  it('comes back with a renewed token after the server ends the connection (the access token expired)', async () => {
    manager.start();
    await until(manager.connected);
    valid.delete('t1');
    server.disconnectSockets(true);
    await until(() => refreshes.length === 1 && manager.connected());
    expect(token).toBe('t2');
  });

  it('renews the session and connects after a refused handshake', async () => {
    valid.delete('t1');
    manager.start();
    await until(() => manager.connected());
    expect(refreshes).toEqual(['t1']);
  });

  it('a person whose session is over is signed out instead of retrying for ever', async () => {
    valid.delete('t1');
    refreshResult = 'denied';
    manager.start();
    await until(() => signedOut === 1);
    expect(manager.connected()).toBe(false);
  });

  it('an ordinary network drop never spends a refresh token', async () => {
    manager.start();
    await until(manager.connected);
    for (const s of server.sockets.sockets.values()) s.conn.close();
    await until(() => !manager.connected());
    await until(manager.connected);
    expect(refreshes).toEqual([]);
  });

  it('a request that is never answered drops the connection, so the next one can reach another copy', async () => {
    let connections = 0;
    server.on('connection', () => void connections++); // this server answers nothing
    manager.start();
    await until(manager.connected);
    await expect(manager.ask('doc:join', {}, 100)).rejects.toThrow();
    await until(() => connections === 2);
  });
});
