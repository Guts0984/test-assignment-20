import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorResponseSchema } from '@docs/shared/errors/error-response';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { startApi, type RunningApi } from '../attacker/app';
import { createClient } from '../attacker/client';
import { makeWorld, type World } from '../attacker/fx';

type Operation = { operationId: string; responses: Record<string, { content?: { 'application/json'?: { schema?: { $ref?: string } } } }>; requestBody?: unknown };
type Doc = { paths: Record<string, Record<string, Operation>> };

const PUBLIC_ROUTES = new Set([
  'POST /api/auth/register',
  'POST /api/auth/verify-email',
  'POST /api/auth/login',
  'POST /api/auth/refresh',
  'POST /api/auth/logout',
  'POST /api/auth/password-reset',
  'POST /api/auth/password-reset/confirm',
  'GET /api/public/{token}',
  'GET /api/files/signed/{token}',
  'GET /api/exports/signed/{token}',
]);
const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

let ctx: WorkerContext;
let api: RunningApi;
let doc: Doc;
let world: World;

beforeAll(async () => {
  ctx = await createWorkerContext();
  api = await startApi(ctx);
  doc = (await createClient(api.baseUrl).get<Doc>('/docs-json')).body;
  world = await makeWorld(api.baseUrl);
});
afterAll(async () => {
  await api.close();
  await deletePrefix(ctx.redisUrl, ctx.redisPrefix);
});

const operations = (): { key: string; method: string; path: string; op: Operation }[] =>
  Object.entries(doc.paths).flatMap(([path, item]) =>
    METHODS.flatMap((m) => (item[m] ? [{ key: `${m.toUpperCase()} ${path}`, method: m.toUpperCase(), path, op: item[m] }] : [])),
  );

const fill = (path: string, value: string): string => path.replace(/\{[^}]+\}/g, value);

describe('OpenAPI contract', () => {
  it('documents the API at all (a sanity floor so the loops below are not vacuous)', () => {
    expect(operations().length).toBeGreaterThan(20);
  });

  it('every operation declares the shared error body for every failure status', () => {
    for (const { key, op } of operations()) {
      for (const status of ['400', '413', '415', '429', '500']) {
        expect(op.responses[status]?.content?.['application/json']?.schema?.$ref, `${key} ${status}`).toBe('#/components/schemas/ErrorResponseDto');
      }
      for (const [status, r] of Object.entries(op.responses)) {
        if (Number(status) >= 400) expect(r.content?.['application/json']?.schema?.$ref, `${key} ${status}`).toBe('#/components/schemas/ErrorResponseDto');
      }
      if (!PUBLIC_ROUTES.has(key)) expect(op.responses['401'], `${key} needs a documented 401`).toBeDefined();
    }
  });

  it('the documented error schema is the one the server really sends', async () => {
    const res = await createClient(api.baseUrl).get('/api/me');
    expect(errorResponseSchema.safeParse(res.body).success).toBe(true);
  });
});

describe('route sweep', () => {
  it('every route that is not explicitly public answers 401 without a token (and 401 with a garbage one)', async () => {
    const anon = createClient(api.baseUrl);
    for (const { key, method, path } of operations()) {
      if (PUBLIC_ROUTES.has(key)) continue;
      const url = fill(path, randomUUID());
      for (const token of [undefined, 'garbage.token.value']) {
        const res = await anon.request(method, url, { ...(token ? { token } : {}), ...(method === 'GET' || method === 'DELETE' ? {} : { body: {} }) });
        expect(res.status, `${key} ${token ?? 'no token'}`).toBe(401);
        expect(errorResponseSchema.safeParse(res.body).success, key).toBe(true);
      }
    }
  });
});

describe('hostile input never reaches a 500', () => {
  const bodies: { name: string; raw: string; type?: string }[] = [
    { name: 'empty', raw: '' },
    { name: 'empty object', raw: '{}' },
    { name: 'array', raw: '[]' },
    { name: 'null', raw: 'null' },
    { name: 'string', raw: '"x"' },
    { name: 'number', raw: '123' },
    { name: 'proto pollution', raw: '{"__proto__":{"isServiceAdmin":true},"constructor":{"prototype":{"x":1}}}' },
    { name: 'deep nesting', raw: `${'['.repeat(3000)}${']'.repeat(3000)}` },
    { name: 'truncated', raw: '{"email":"a@b.co","pass' },
    { name: 'wrong types', raw: '{"email":5,"password":[],"name":{},"title":false,"role":null,"token":1}' },
    { name: 'sql in strings', raw: `{"email":"'; DROP TABLE users;--","password":"x","name":"' OR 1=1","title":"\\u0000","token":"%27"}` },
    { name: 'null bytes and unicode', raw: '{"title":"\\u0000\\ud800","name":"\\u202e","email":"a\\u0000@b.co"}' },
    { name: 'huge string', raw: `{"title":"${'x'.repeat(200_000)}"}` },
  ];
  const params = ['not-a-uuid', '00000000-0000-0000-0000-000000000000', "'%20OR%201=1", '%00', '..%2f..%2fetc%2fpasswd', 'x'.repeat(5000), '%'];

  it('every operation survives hostile bodies and path parameters with a clean error', async () => {
    const user = world.owner.client;
    for (const { key, method, path } of operations()) {
      if (key === 'POST /api/auth/logout') continue; // logout is allowed to succeed on anything
      for (const p of params) {
        const res = await user.request(method, fill(path, p), { rawBody: method === 'GET' || method === 'DELETE' ? '' : '{}' });
        expect(res.status, `${key} param ${p.slice(0, 20)}`).toBeLessThan(500);
        if (res.status >= 400) expect(errorResponseSchema.safeParse(res.body).success, `${key} ${p.slice(0, 20)}: ${JSON.stringify(res.body)}`).toBe(true);
      }
      if (method === 'GET' || method === 'DELETE') continue;
      for (const b of bodies) {
        const res = await user.request(method, fill(path, randomUUID()), { rawBody: b.raw });
        expect(res.status, `${key} body ${b.name}`).toBeLessThan(500);
        if (res.status >= 400) expect(errorResponseSchema.safeParse(res.body).success, `${key} ${b.name}: ${JSON.stringify(res.body).slice(0, 200)}`).toBe(true);
      }
    }
  });

  it('error bodies never leak stack traces, SQL, file paths or library names', async () => {
    const user = world.owner.client;
    const seen: string[] = [];
    for (const { method, path } of operations()) {
      const res = await user.request(method, fill(path, 'zzz'), { rawBody: '{"x":' });
      seen.push(JSON.stringify(res.body));
    }
    expect(seen.join('\n')).not.toMatch(/at .*\(.*:\d+:\d+\)|node_modules|SELECT |INSERT |prisma|pg_|postgres|ECONN|\/home\//i);
  });
});

describe('a NUL character', () => {
  it('is a clean VALIDATION_FAILED in every kind of input, never a 500', async () => {
    const w = await makeWorld(api.baseUrl);
    const c = w.owner.client;
    for (const res of [
      await c.post('/api/teams', { name: 'a\u0000b' }),
      await c.post(`/api/teams/${w.teamId}/pages`, { title: 'a\u0000b' }),
      await c.post('/api/auth/register', { email: 'n@example.test', password: 'correct-horse-battery', name: 'a\u0000b' }),
      await c.post(`/api/pages/${w.pageId}/comments`, { anchor: { start: 'AA==', end: 'AA==' }, quote: 'q', body: 'a\u0000b' }),
      await c.get('/api/search?q=a%00b'),
    ]) {
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(errorResponseSchema.parse(res.body).error.code).toBe('VALIDATION_FAILED');
    }
  });
});
