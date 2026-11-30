import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { z } from 'zod';
import type { ErrorCode } from '@docs/shared/errors/codes';
import { ERROR_CODE_LIST } from '@docs/shared/errors/codes';
import { commandResultSchema, commandSchema, type Command, type CommandResult } from '@docs/shared/protocol/commands';
import type { SubmitInput, SubmitResult } from './write-engine';

const code = z.enum(ERROR_CODE_LIST as [ErrorCode, ...ErrorCode[]]);

const resultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('acked'), seq: z.number().int(), duplicate: z.boolean() }),
  z.object({ status: z.literal('rejected'), code, message: z.string(), placeholder: z.boolean() }),
  z.object({ status: z.literal('retry'), code, retryAfterMs: z.number().int() }),
]);

const forwardSchema = z.object({
  docId: z.uuid(),
  userId: z.uuid(),
  tabId: z.string().min(1).max(64),
  clientUpdateId: z.uuid(),
  update: z.string(),
  abandoned: z.boolean().optional(),
});
const commandRequestSchema = z.object({ docId: z.uuid(), userId: z.uuid(), command: commandSchema });
const revokeSchema = z.object({ pageId: z.uuid(), userId: z.uuid() });
const clockSchema = z.object({ advanceMs: z.number().int() });

export type InternalHandlers = {
  readonly forward: (input: SubmitInput) => Promise<SubmitResult>;
  readonly command: (docId: string, userId: string, command: Command) => Promise<CommandResult>;
  readonly revoke: (pageId: string, userId: string) => Promise<void>;
  readonly advanceClock: (ms: number) => void;
  readonly hosted: () => readonly { docId: string; epoch: number; headSeq: number }[];
};

const safeEqual = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const readBody = (req: http.IncomingMessage, limit: number): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });

/**
 * The port other api copies call: forwarded edits, revocation, clock control in tests. It listens on
 * its own port that nginx never routes to, and still demands the shared secret on every call.
 */
export const createInternalServer = (opts: { secret: string; maxBodyBytes: number; handlers: InternalHandlers }): http.Server =>
  http.createServer((req, res) => {
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const given = req.headers['x-internal-secret'];
    if (typeof given !== 'string' || !safeEqual(given, opts.secret)) return send(401, { error: 'unauthorized' });

    void (async () => {
      try {
        if (req.method === 'GET' && req.url === '/internal/hosted') return send(200, opts.handlers.hosted());
        if (req.method !== 'POST') return send(404, { error: 'not found' });
        const raw = JSON.parse(await readBody(req, opts.maxBodyBytes)) as unknown;
        if (req.url === '/internal/forward') {
          const p = forwardSchema.safeParse(raw);
          if (!p.success) return send(400, { error: 'bad request' });
          const result = await opts.handlers.forward({ ...p.data, update: new Uint8Array(Buffer.from(p.data.update, 'base64')) });
          return send(200, result);
        }
        if (req.url === '/internal/command') {
          const p = commandRequestSchema.safeParse(raw);
          if (!p.success) return send(400, { error: 'bad request' });
          return send(200, await opts.handlers.command(p.data.docId, p.data.userId, p.data.command));
        }
        if (req.url === '/internal/revoke') {
          const p = revokeSchema.safeParse(raw);
          if (!p.success) return send(400, { error: 'bad request' });
          await opts.handlers.revoke(p.data.pageId, p.data.userId);
          return send(200, { ok: true });
        }
        if (req.url === '/internal/clock') {
          const p = clockSchema.safeParse(raw);
          if (!p.success) return send(400, { error: 'bad request' });
          opts.handlers.advanceClock(p.data.advanceMs);
          return send(200, { ok: true });
        }
        return send(404, { error: 'not found' });
      } catch {
        return send(400, { error: 'bad request' });
      }
    })();
  });

export type InternalClient = {
  readonly forward: (addr: string, input: SubmitInput) => Promise<SubmitResult>;
  readonly command: (addr: string, docId: string, userId: string, command: Command) => Promise<CommandResult>;
  readonly revoke: (addr: string, pageId: string, userId: string) => Promise<void>;
  readonly advanceClock: (addr: string, ms: number) => Promise<void>;
  readonly hosted: (addr: string) => Promise<unknown>;
};

export const createInternalClient = (opts: { secret: string; timeoutMs: number; slowTimeoutMs: number }): InternalClient => {
  const call = async (addr: string, path: string, method: 'GET' | 'POST', body?: unknown, timeoutMs = opts.timeoutMs): Promise<unknown> => {
    const res = await fetch(`${addr}${path}`, {
      method,
      headers: { 'x-internal-secret': opts.secret, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`internal call ${path} failed with ${res.status}`);
    return res.json();
  };
  return {
    forward: async (addr, input) =>
      resultSchema.parse(await call(addr, '/internal/forward', 'POST', { ...input, update: Buffer.from(input.update).toString('base64') })),
    command: async (addr, docId, userId, command) => commandResultSchema.parse(await call(addr, '/internal/command', 'POST', { docId, userId, command }, opts.slowTimeoutMs)),
    revoke: async (addr, pageId, userId) => void (await call(addr, '/internal/revoke', 'POST', { pageId, userId }, opts.slowTimeoutMs)),
    advanceClock: async (addr, ms) => void (await call(addr, '/internal/clock', 'POST', { advanceMs: ms }, opts.slowTimeoutMs)),
    hosted: (addr) => call(addr, '/internal/hosted', 'GET'),
  };
};
