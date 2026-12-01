import { randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import type { Pool } from 'pg';
import { fromPg, withTransaction } from '@docs/db/queryable';
import { acquireLease } from '@docs/db/sql/lease';
import { appendUpdate } from '@docs/db/sql/log';
import { createOffsetClock, type OffsetClock } from '@docs/shared/clock/clock';
import { mustCapture, newDoc } from '@docs/shared/doc/build';
import { loadTestkitEnv } from '@docs/testkit/env';
import { createMailer } from '../../src/infra/mail';
import type { Storage } from '../../src/infra/storage';
import { createRegistry } from '../../src/jobs/registry';
import type { Deps, Handler } from '../../src/jobs/types';
import { drainOutbox, type OutboxConfig } from '../../src/reconciler/reconciler';

export const T0 = new Date('2026-03-01T10:00:00.000Z');
export const manualClock = (): OffsetClock => createOffsetClock({ now: () => T0 });

export const memoryStorage = (): Storage & { readonly objects: Map<string, { body: Uint8Array; contentType: string }> } => {
  const objects = new Map<string, { body: Uint8Array; contentType: string }>();
  return {
    objects,
    ensureBucket: async () => undefined,
    put: async (key, body, contentType) => void objects.set(key, { body, contentType }),
    get: async (key) => {
      const o = objects.get(key);
      if (!o) throw new Error(`no such object ${key}`);
      return o.body;
    },
  };
};

export const OUTBOX: OutboxConfig = { batch: 50, visibilityMs: 60_000, maxAttempts: 3 };

export const makeDeps = (pool: Pool, clock: OffsetClock, storage: Storage = memoryStorage(), over: Partial<Deps['config']> = {}): Deps => {
  const env = loadTestkitEnv();
  return {
    pool,
    q: fromPg(pool),
    clock,
    mail: createMailer({ host: env.SMTP_HOST, port: env.SMTP_PORT, from: 'docs@example.test' }),
    storage,
    config: {
      versionActiveMs: 600_000, versionIdleMs: 300_000, digestWindowMs: 600_000, digestsPerRecipientPerHour: 3, trashRetentionDays: 30, trashPurgeEveryMs: 3_600_000,
      publicAppUrl: 'http://localhost:8080', pdf: { timeoutMs: 20_000, noSandbox: true, chromiumPath: undefined }, ...over,
    },
  };
};

export const runJobs = (d: Deps, extra: Readonly<Record<string, Handler>> = {}): Promise<number> => drainOutbox(d, { ...createRegistry(d), ...extra }, OUTBOX);

/**
 * Writes document updates straight into the log under a real lease, the way the api's owner copy would,
 * so job tests start from genuine history (with authors and times) without running an api.
 */
export const createWriter = async (pool: Pool, clock: OffsetClock, docId: string) => {
  const doc = newDoc();
  const holder = `test-${randomUUID().slice(0, 6)}`;
  const epoch = (await acquireLease(pool, { docId, me: holder, addr: 'test:0', now: clock.now(), ttlMs: 3_600_000 * 24 * 400, reason: 'acquire' })) ?? 0;
  let clientBase = 1000 + Math.floor(Math.random() * 1_000_000);
  const clients = new Map<string, number>();
  return {
    doc,
    write: async (authorId: string, fn: () => void): Promise<number> => {
      if (!clients.has(authorId)) clients.set(authorId, clientBase++);
      doc.clientID = clients.get(authorId) as number;
      const update = mustCapture(doc, fn);
      const res = await withTransaction(pool, (tx) =>
        appendUpdate(tx, { docId, me: holder, epoch, clientId: randomUUID(), clientUpdateId: randomUUID(), authorId, yjsClientId: doc.clientID, aclVersion: 0, kind: 'client', payload: update, now: clock.now() }),
      );
      if (!res.ok) throw new Error('lease lost in a test writer');
      return res.seq;
    },
    state: (): Uint8Array => Y.encodeStateAsUpdate(doc),
  };
};
