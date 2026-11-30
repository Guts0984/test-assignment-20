import { afterEach, describe, expect, it, vi } from 'vitest';
import { authFetch, failureOf, isUnreachable, must } from './client';
import { refreshSession } from './refresh';
import { getAccessToken, setAccessToken } from './session-token';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A server whose access token "old" has expired and whose refresh hands out "new". */
const server = (refresh: () => Response | Promise<Response>) => {
  const calls: { path: string; token: string | null; body: string }[] = [];
  vi.stubGlobal('fetch', async (input: Request | string) => {
    const req = input instanceof Request ? input : undefined;
    const path = req ? new URL(req.url).pathname : String(input);
    if (path.endsWith('/auth/refresh')) {
      calls.push({ path, token: null, body: '' });
      return refresh();
    }
    const token = req?.headers.get('authorization') ?? null;
    calls.push({ path, token, body: (await req?.text()) ?? '' });
    return token === 'Bearer new' ? json(200, { ok: true }) : json(401, { error: { code: 'TOKEN_EXPIRED', message: 'x', status: 401 } });
  });
  return calls;
};
const post = () => new Request('http://app.test/api/teams', { method: 'POST', body: '{"name":"T"}', headers: { 'content-type': 'application/json' } });

afterEach(() => {
  vi.unstubAllGlobals();
  setAccessToken(undefined);
});

describe('authFetch', () => {
  it('after an expired token it refreshes and sends the same request again, body included', async () => {
    setAccessToken('old');
    const calls = server(() => json(200, { accessToken: 'new' }));
    expect((await authFetch(post())).status).toBe(200);
    expect(calls.map((c) => [c.path, c.token, c.body])).toEqual([
      ['/api/teams', 'Bearer old', '{"name":"T"}'], ['/api/auth/refresh', null, ''], ['/api/teams', 'Bearer new', '{"name":"T"}'],
    ]);
  });

  it('gives the 401 back when there is no session, without looping', async () => {
    const calls = server(() => json(401, {}));
    expect((await authFetch(post())).status).toBe(401);
    expect(calls).toHaveLength(2);
  });
});

describe('refreshSession', () => {
  it('never rotates twice at once: parallel callers share one request', async () => {
    const calls = server(async () => {
      await new Promise((r) => setTimeout(r, 10));
      return json(200, { accessToken: 'new' });
    });
    expect(await Promise.all([refreshSession(), refreshSession(), refreshSession()])).toEqual(['ok', 'ok', 'ok']);
    expect(calls).toHaveLength(1);
    expect(getAccessToken()).toBe('new');
  });

  it('holds the browser-wide lock while rotating, so another tab cannot reuse the same single-use token', async () => {
    const order: string[] = [];
    vi.stubGlobal('navigator', { locks: { request: async (name: string, fn: () => Promise<unknown>) => { order.push(`lock ${name}`); const r = await fn(); order.push('unlock'); return r; } } });
    server(() => { order.push('rotate'); return json(200, { accessToken: 'new' }); });
    await refreshSession();
    expect(order).toEqual(['lock session-refresh', 'rotate', 'unlock']);
  });

  it('tells "no session" apart from "could not ask"', async () => {
    server(() => json(401, {}));
    expect(await refreshSession()).toBe('denied');
    server(() => new Response('<html>bad gateway</html>', { status: 502 }));
    expect(await refreshSession()).toBe('unreachable');
    server(() => json(429, {}));
    expect(await refreshSession()).toBe('unreachable');
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
    expect(await refreshSession()).toBe('unreachable');
    server(() => json(200, { accessToken: 5 }));
    expect(await refreshSession()).toBe('unreachable');
  });
});

describe('errors', () => {
  const caught = (fn: () => unknown): unknown => { try { fn(); return undefined; } catch (e) { return e; } };
  it('keeps the server code, and never mistakes a refusal for an outage', () => {
    const refused = caught(() => must({ error: { error: { code: 'NOT_FOUND', message: 'x', status: 404 } }, response: json(404, {}) }));
    expect(failureOf(refused).code).toBe('NOT_FOUND');
    expect(isUnreachable(refused)).toBe(false);
    expect(isUnreachable(caught(() => must({ error: '<html>', response: new Response('', { status: 502 }) })))).toBe(true);
    expect(isUnreachable(new TypeError('Failed to fetch'))).toBe(true);
  });
  it('accepts an empty 204', () => expect(must({ response: new Response(null, { status: 204 }) })).toBeUndefined());
});
