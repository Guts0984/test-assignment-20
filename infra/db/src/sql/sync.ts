import { randomInt } from 'node:crypto';
import type { Queryable } from '../queryable';

const MAX_CLIENT_ID = 2_147_483_647;

/**
 * The Yjs client id the server assigns to (document, user, tab). Authorship is bound to it: an update
 * may only contain content written under ids registered to its sender. A tab that still has its id keeps it. A tab
 * without one (nothing local, or it had to give its id up) gets a new id; the old one stays its author's, unused: edits
 * made under it elsewhere can never collide with new ones.
 */
export const registerClient = async (
  q: Queryable,
  p: { docId: string; userId: string; tabId: string; known?: number | undefined; now: Date },
): Promise<number> => {
  const find = async (): Promise<number | undefined> =>
    (await q.query<{ yjs_client_id: number }>('SELECT yjs_client_id FROM doc_clients WHERE doc_id = $1 AND user_id = $2 AND tab_id = $3', [p.docId, p.userId, p.tabId])).rows[0]?.yjs_client_id;
  if (p.known !== undefined) {
    const own = await q.query('SELECT 1 FROM doc_clients WHERE yjs_client_id = $1 AND doc_id = $2 AND user_id = $3', [p.known, p.docId, p.userId]);
    if (own.rowCount === 1) return p.known;
  }
  const retired = await find();
  if (retired !== undefined) await q.query('UPDATE doc_clients SET tab_id = gen_random_uuid() WHERE yjs_client_id = $1 AND tab_id = $2', [retired, p.tabId]);
  for (let attempt = 0; attempt < 8; attempt++) {
    const id = await find();
    if (id !== undefined) return id;
    // No conflict target: a concurrent registration of the same tab, or a random id that is already taken, simply inserts nothing and we look again.
    await q.query(
      'INSERT INTO doc_clients (yjs_client_id, doc_id, user_id, tab_id, created_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING',
      [randomInt(1, MAX_CLIENT_ID), p.docId, p.userId, p.tabId, p.now],
    );
  }
  const id = await find();
  if (id === undefined) throw new Error('could not allocate a client id');
  return id;
};

export const clientIdsOf = async (q: Queryable, docId: string, userId: string): Promise<ReadonlySet<number>> =>
  new Set((await q.query<{ yjs_client_id: number }>('SELECT yjs_client_id FROM doc_clients WHERE doc_id = $1 AND user_id = $2', [docId, userId])).rows.map((r) => r.yjs_client_id));

/** Active protected sections: section id -> users allowed besides the page owner. */
export const loadProtections = async (q: Queryable, docId: string): Promise<ReadonlyMap<string, ReadonlySet<string>>> => {
  const rows = await q.query<{ id: string; user_id: string | null }>(
    `SELECT s.id, e.user_id FROM protected_sections s LEFT JOIN protected_section_editors e ON e.section_id = s.id
      WHERE s.doc_id = $1 AND s.to_seq IS NULL`,
    [docId],
  );
  const out = new Map<string, Set<string>>();
  for (const r of rows.rows) {
    const set = out.get(r.id) ?? new Set<string>();
    if (r.user_id) set.add(r.user_id);
    out.set(r.id, set);
  }
  return out;
};

export type RejectedClocks = Readonly<Record<string, number>>;

/** Records a rejected update (once) with the first clock it needed per Yjs client, so dependents can be refused. */
export const recordRejected = async (
  q: Queryable,
  p: { docId: string; clientId: string; clientUpdateId: string; authorId: string; code: string; clocks: RejectedClocks; placeholder: boolean; now: Date },
): Promise<void> => {
  await q.query(
    `INSERT INTO rejected_updates (doc_id, client_id, client_update_id, author_id, code, details, at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7) ON CONFLICT (doc_id, client_id, client_update_id) DO NOTHING`,
    [p.docId, p.clientId, p.clientUpdateId, p.authorId, p.code, JSON.stringify({ clocks: p.clocks, placeholder: p.placeholder }), p.now],
  );
};

/**
 * Records a refusal for the admin page, at most one row per (page, person, reason) and window: a person who may not
 * edit at all and keeps trying stays visible to the admin without growing the table with every attempt.
 */
export const recordRejectedSampled = async (
  q: Queryable,
  p: Parameters<typeof recordRejected>[1] & { windowMs: number },
): Promise<void> => {
  await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`rejected:${p.docId}:${p.authorId}:${p.code}`]);
  const recent = await q.query('SELECT 1 FROM rejected_updates WHERE doc_id = $1 AND author_id = $2 AND code = $3 AND at > $4 LIMIT 1', [p.docId, p.authorId, p.code, new Date(p.now.getTime() - p.windowMs)]);
  if (recent.rowCount === 0) await recordRejected(q, p);
};

/** The answer already given to this update, if it was refused before. */
export const findRejected = async (q: Queryable, p: { docId: string; clientId: string; clientUpdateId: string }): Promise<{ code: string; placeholder: boolean } | undefined> => {
  const r = await q.query<{ code: string; placeholder: boolean | null }>(
    "SELECT code, (details->>'placeholder')::boolean AS placeholder FROM rejected_updates WHERE doc_id = $1 AND client_id = $2 AND client_update_id = $3",
    [p.docId, p.clientId, p.clientUpdateId],
  );
  const row = r.rows[0];
  return row ? { code: row.code, placeholder: row.placeholder ?? false } : undefined;
};

export const loadRejectedClocks = async (q: Queryable, docId: string): Promise<Map<number, number>> => {
  const out = new Map<number, number>();
  const rows = await q.query<{ details: { clocks?: Record<string, number> } | null }>('SELECT details FROM rejected_updates WHERE doc_id = $1', [docId]);
  for (const r of rows.rows) {
    for (const [client, clock] of Object.entries(r.details?.clocks ?? {})) {
      const c = Number(client);
      out.set(c, Math.min(out.get(c) ?? Number.MAX_SAFE_INTEGER, clock));
    }
  }
  return out;
};

export type InstanceRow = { id: string; addr: string; heartbeatAt: Date };

export const heartbeatInstance = async (q: Queryable, p: { id: string; addr: string; now: Date }): Promise<void> => {
  await q.query(
    `INSERT INTO api_instances (id, addr, started_at, heartbeat_at) VALUES ($1, $2, $3, $3)
     ON CONFLICT (id) DO UPDATE SET addr = EXCLUDED.addr, heartbeat_at = EXCLUDED.heartbeat_at`,
    [p.id, p.addr, p.now],
  );
};

export const liveInstances = async (q: Queryable, now: Date, maxAgeMs: number): Promise<readonly InstanceRow[]> =>
  (
    await q.query<{ id: string; addr: string; heartbeat_at: Date }>(
      'SELECT id, addr, heartbeat_at FROM api_instances WHERE heartbeat_at >= $1 ORDER BY id',
      [new Date(now.getTime() - maxAgeMs)],
    )
  ).rows.map((r) => ({ id: r.id, addr: r.addr, heartbeatAt: r.heartbeat_at }));

export type MentionRegistration = { readonly docId: string; readonly mentionId: string; readonly recipientId: string; readonly seq: number; readonly now: Date };

/** Notes that a mention exists; true only the first time, so one mention is one job however often the text is replayed. */
export const registerMention = async (q: Queryable, p: MentionRegistration): Promise<boolean> =>
  (
    await q.query(
      'INSERT INTO mentions_seen (doc_id, mention_id, recipient_id, first_seq, created_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING',
      [p.docId, p.mentionId, p.recipientId, p.seq, p.now],
    )
  ).rowCount === 1;
