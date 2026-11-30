import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { z } from 'zod';
import type { OutboxEntry, Persisted, Store } from '@docs/shared/sync-client/types';

/**
 * One local store per open document: the server-confirmed state, the outbox of unconfirmed updates
 * (each with its clientUpdateId) and where we were. An update is written here before it is sent, so a
 * reload or a crash resends the same update under the same id.
 */
const entrySchema = z.object({
  clientUpdateId: z.uuid(),
  update: z.instanceof(Uint8Array),
  state: z.enum(['pending', 'sent', 'acked', 'rejected']),
  seq: z.number().int().optional(),
  code: z.string().optional(),
  message: z.string().optional(),
  createdAt: z.number(),
});

const persistedSchema = z.object({
  baseState: z.instanceof(Uint8Array).optional(),
  outbox: z.array(entrySchema),
  rejected: z.array(entrySchema),
  lastSeq: z.number().int().nonnegative(),
  yjsClientId: z.number().int().optional(),
});

interface Schema extends DBSchema {
  docs: { key: string; value: { key: string; data: unknown } };
}

let dbPromise: Promise<IDBPDatabase<Schema>> | undefined;
const db = (): Promise<IDBPDatabase<Schema>> => (dbPromise ??= openDB<Schema>('docs-local', 1, { upgrade: (d) => void d.createObjectStore('docs', { keyPath: 'key' }) }));

const EMPTY: Persisted = { baseState: undefined, outbox: [], rejected: [], lastSeq: 0, yjsClientId: undefined };

const strip = (e: z.infer<typeof entrySchema>): OutboxEntry => ({
  clientUpdateId: e.clientUpdateId, update: e.update, state: e.state, createdAt: e.createdAt,
  ...(e.seq !== undefined ? { seq: e.seq } : {}),
  ...(e.code !== undefined ? { code: e.code } : {}),
  ...(e.message !== undefined ? { message: e.message } : {}),
});

/** Records read back are validated; anything malformed is treated as "no local copy" rather than trusted. */
/** Keyed per user, document and tab: two tabs of one person never share (and never replay) one outbox. */
export const createDocStore = (userId: string, docId: string, tabId: string): Store => {
  const key = `${userId}:${docId}:${tabId}`;
  return {
    load: async () => {
      try {
        const row = await (await db()).get('docs', key);
        const parsed = persistedSchema.safeParse(row?.data);
        if (!parsed.success) return EMPTY;
        return { baseState: parsed.data.baseState, outbox: parsed.data.outbox.map(strip), rejected: parsed.data.rejected.map(strip), lastSeq: parsed.data.lastSeq, yjsClientId: parsed.data.yjsClientId };
      } catch {
        return EMPTY; // storage unavailable (private mode): the session still works, it just cannot survive a reload
      }
    },
    save: async (p) => {
      try {
        await (await db()).put('docs', { key, data: p });
      } catch {
        // see load()
      }
    },
  };
};

export const clearLocalDocs = async (): Promise<void> => {
  try {
    await (await db()).clear('docs');
  } catch {
    // nothing to clear
  }
};
