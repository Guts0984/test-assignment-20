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
const prefixOf = (userId: string, docId: string): string => `${userId}:${docId}:`;

const strip = (e: z.infer<typeof entrySchema>): OutboxEntry => ({
  clientUpdateId: e.clientUpdateId, update: e.update, state: e.state, createdAt: e.createdAt,
  ...(e.seq !== undefined ? { seq: e.seq } : {}),
  ...(e.code !== undefined ? { code: e.code } : {}),
  ...(e.message !== undefined ? { message: e.message } : {}),
});

/** Records read back are validated; anything malformed is treated as "no local copy" rather than trusted. */
const read = async (key: string): Promise<Persisted> => {
  try {
    const parsed = persistedSchema.safeParse((await (await db()).get('docs', key))?.data);
    if (!parsed.success) return EMPTY;
    const p = parsed.data;
    return { baseState: p.baseState, outbox: p.outbox.map(strip), rejected: p.rejected.map(strip), lastSeq: p.lastSeq, yjsClientId: p.yjsClientId };
  } catch {
    return EMPTY; // storage unavailable (private mode): the session still works, it just cannot survive a reload
  }
};

/** Keyed per user, document and tab: two open tabs of one person never share (and never replay) one outbox. */
export const createDocStore = (userId: string, docId: string, tabId: string): Store => {
  const key = prefixOf(userId, docId) + tabId;
  return {
    load: () => read(key),
    save: async (p) => {
      try {
        await (await db()).put('docs', { key, data: p });
      } catch {
        // see read()
      }
    },
  };
};

/**
 * The store of a tab that is gone, while its leftovers are being sent. Its record is only ever reduced: confirmed edits
 * leave the outbox and refused ones move over, in one transaction. So if that tab was not gone after all (it was frozen),
 * nothing it wrote meanwhile is overwritten. The confirmed state and where it was stay as they were, as a pair.
 */
export const createLeftoverStore = (userId: string, docId: string, tabId: string): Store => {
  const key = prefixOf(userId, docId) + tabId;
  let seen: ReadonlySet<string> = new Set();
  return {
    load: async () => {
      const p = await read(key);
      seen = new Set(p.outbox.map((e) => e.clientUpdateId));
      return p;
    },
    save: async (p) => {
      const waiting = new Set(p.outbox.map((e) => e.clientUpdateId));
      try {
        const tx = (await db()).transaction('docs', 'readwrite');
        const cur = persistedSchema.safeParse((await tx.store.get(key))?.data);
        if (cur.success) {
          const known = new Set(cur.data.rejected.map((e) => e.clientUpdateId));
          const data = {
            ...cur.data,
            outbox: cur.data.outbox.filter((e) => waiting.has(e.clientUpdateId) || !seen.has(e.clientUpdateId)),
            rejected: [...cur.data.rejected, ...p.rejected.filter((e) => !known.has(e.clientUpdateId))],
          };
          await tx.store.put({ key, data });
        }
        await tx.done;
      } catch {
        // see read()
      }
    },
  };
};

/** Tab ids (of any tab, open or long closed) that left unconfirmed edits of this document on this device. */
export const tabsWithUnsentEdits = async (userId: string, docId: string): Promise<readonly string[]> => {
  const prefix = prefixOf(userId, docId);
  try {
    const keys = (await (await db()).getAllKeys('docs', IDBKeyRange.bound(prefix, `${prefix}￿`))) as string[];
    const found = await Promise.all(keys.map(async (k) => ({ tab: k.slice(prefix.length), unsent: (await read(k)).outbox.length > 0 })));
    return found.filter((f) => f.unsent && z.uuid().safeParse(f.tab).success).map((f) => f.tab);
  } catch {
    return [];
  }
};
