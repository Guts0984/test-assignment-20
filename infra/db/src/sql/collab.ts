import type { Queryable } from '../queryable';

export type ProtectionRow = { readonly id: string; readonly fromSeq: number; readonly toSeq: number | null; readonly editors: readonly string[] };

export const insertProtectedSection = async (
  q: Queryable,
  p: { id: string; docId: string; createdBy: string; fromSeq: number; editors: readonly string[]; now: Date },
): Promise<void> => {
  await q.query('INSERT INTO protected_sections (id, doc_id, created_by, from_seq, created_at) VALUES ($1, $2, $3, $4, $5)', [p.id, p.docId, p.createdBy, p.fromSeq, p.now]);
  await setSectionEditors(q, p.id, p.editors);
};

export const setSectionEditors = async (q: Queryable, sectionId: string, userIds: readonly string[]): Promise<void> => {
  await q.query('DELETE FROM protected_section_editors WHERE section_id = $1', [sectionId]);
  for (const u of new Set(userIds)) await q.query('INSERT INTO protected_section_editors (section_id, user_id) VALUES ($1, $2)', [sectionId, u]);
};

/** Ends an active section exactly once; false if it was already ended or belongs to another document. */
export const endProtectedSection = async (q: Queryable, p: { id: string; docId: string; toSeq: number }): Promise<boolean> =>
  (await q.query('UPDATE protected_sections SET to_seq = $3 WHERE id = $1 AND doc_id = $2 AND to_seq IS NULL', [p.id, p.docId, p.toSeq])).rowCount === 1;

export const listProtections = async (q: Queryable, docId: string): Promise<readonly ProtectionRow[]> => {
  const rows = await q.query<{ id: string; from_seq: number; to_seq: number | null; editors: string[] }>(
    `SELECT s.id, s.from_seq, s.to_seq, COALESCE(array_agg(e.user_id) FILTER (WHERE e.user_id IS NOT NULL), '{}') AS editors
       FROM protected_sections s LEFT JOIN protected_section_editors e ON e.section_id = s.id
      WHERE s.doc_id = $1 AND s.to_seq IS NULL GROUP BY s.id ORDER BY s.from_seq`,
    [docId],
  );
  return rows.rows.map((r) => ({ id: r.id, fromSeq: r.from_seq, toSeq: r.to_seq, editors: r.editors }));
};

export type OverrideRow = { readonly client: number; readonly from: number; readonly to: number; readonly authorId: string; readonly at: number };

export const upsertOverrides = async (q: Queryable, p: { docId: string; overrides: readonly OverrideRow[]; sourceSeq: number }): Promise<void> => {
  for (const o of p.overrides) {
    await q.query(
      `INSERT INTO attribution_overrides (doc_id, client_id, clock_from, clock_to, author_id, at, source_seq) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (doc_id, client_id, clock_from) DO UPDATE SET clock_to = EXCLUDED.clock_to, author_id = EXCLUDED.author_id, at = EXCLUDED.at, source_seq = EXCLUDED.source_seq`,
      [p.docId, o.client, o.from, o.to, o.authorId, new Date(o.at), p.sourceSeq],
    );
  }
};

export const loadOverrides = async (q: Queryable, docId: string, upToSeq: number): Promise<readonly OverrideRow[]> =>
  (
    await q.query<{ client_id: number; clock_from: number; clock_to: number; author_id: string; at: Date }>(
      'SELECT client_id, clock_from, clock_to, author_id, at FROM attribution_overrides WHERE doc_id = $1 AND source_seq <= $2 ORDER BY source_seq, client_id, clock_from',
      [docId, upToSeq],
    )
  ).rows.map((r) => ({ client: r.client_id, from: r.clock_from, to: r.clock_to, authorId: r.author_id, at: r.at.getTime() }));

export type LogAuthorRow = { readonly seq: number; readonly authorId: string; readonly at: Date; readonly payload: Uint8Array; readonly kind: string };

export const loadLogForAuthorship = async (q: Queryable, docId: string, upToSeq: number, afterSeq = 0): Promise<readonly LogAuthorRow[]> =>
  (
    await q.query<{ seq: number; author_id: string; created_at: Date; payload: Buffer; kind: string }>(
      'SELECT seq, author_id, created_at, payload, kind FROM doc_updates WHERE doc_id = $1 AND seq > $3 AND seq <= $2 ORDER BY seq',
      [docId, upToSeq, afterSeq],
    )
  ).rows.map((r) => ({ seq: r.seq, authorId: r.author_id, at: r.created_at, payload: new Uint8Array(r.payload), kind: r.kind }));

// ---------- comment threads ----------

export type ThreadRow = {
  readonly id: string;
  readonly state: 'open' | 'resolved' | 'detached';
  readonly anchorStart: Uint8Array;
  readonly anchorEnd: Uint8Array;
  readonly quote: string;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly resolvedBy: string | null;
  readonly detachedAtSeq: number | null;
};

type ThreadDb = { id: string; state: ThreadRow['state']; anchor_start: Buffer; anchor_end: Buffer; quote: string; created_by: string; created_at: Date; resolved_by: string | null; detached_at_seq: number | null };
const toThread = (r: ThreadDb): ThreadRow => ({ id: r.id, state: r.state, anchorStart: new Uint8Array(r.anchor_start), anchorEnd: new Uint8Array(r.anchor_end), quote: r.quote, createdBy: r.created_by, createdAt: r.created_at, resolvedBy: r.resolved_by, detachedAtSeq: r.detached_at_seq });

export const insertThread = async (
  q: Queryable,
  p: { id: string; docId: string; anchorStart: Uint8Array; anchorEnd: Uint8Array; quote: string; createdBy: string; now: Date },
): Promise<void> => {
  await q.query(
    "INSERT INTO comment_threads (id, doc_id, state, anchor_start, anchor_end, quote, created_by, created_at) VALUES ($1, $2, 'open', $3, $4, $5, $6, $7)",
    [p.id, p.docId, Buffer.from(p.anchorStart), Buffer.from(p.anchorEnd), p.quote, p.createdBy, p.now],
  );
};

export const insertComment = async (q: Queryable, p: { id: string; threadId: string; authorId: string; body: string; now: Date }): Promise<void> => {
  await q.query('INSERT INTO comments (id, thread_id, author_id, body, created_at) VALUES ($1, $2, $3, $4, $5)', [p.id, p.threadId, p.authorId, p.body, p.now]);
};

export const getThread = async (q: Queryable, docId: string, threadId: string): Promise<ThreadRow | undefined> => {
  const r = await q.query<ThreadDb>('SELECT * FROM comment_threads WHERE id = $1 AND doc_id = $2', [threadId, docId]);
  return r.rows[0] ? toThread(r.rows[0]) : undefined;
};

export const listThreadsWithComments = async (q: Queryable, docId: string) => {
  const threads = (await q.query<ThreadDb>('SELECT * FROM comment_threads WHERE doc_id = $1 ORDER BY created_at, id', [docId])).rows.map(toThread);
  const comments = (
    await q.query<{ id: string; thread_id: string; author_id: string; body: string; created_at: Date }>(
      'SELECT c.id, c.thread_id, c.author_id, c.body, c.created_at FROM comments c JOIN comment_threads t ON t.id = c.thread_id WHERE t.doc_id = $1 ORDER BY c.created_at, c.id',
      [docId],
    )
  ).rows;
  return threads.map((t) => ({ ...t, comments: comments.filter((c) => c.thread_id === t.id).map((c) => ({ id: c.id, authorId: c.author_id, body: c.body, createdAt: c.created_at })) }));
};

/** Moves a thread between states exactly once per source state (compare-and-set). */
export const moveThread = async (
  q: Queryable,
  p: { id: string; docId: string; from: readonly ThreadRow['state'][]; to: ThreadRow['state']; resolvedBy?: string | null; detachedAtSeq?: number | null },
): Promise<boolean> =>
  (
    await q.query(
      `UPDATE comment_threads SET state = $4, resolved_by = $5, detached_at_seq = $6
        WHERE id = $1 AND doc_id = $2 AND state = ANY($3::text[])`,
      [p.id, p.docId, [...p.from], p.to, p.resolvedBy ?? null, p.detachedAtSeq ?? null],
    )
  ).rowCount === 1;

export const reattachThread = async (q: Queryable, p: { id: string; docId: string; anchorStart: Uint8Array; anchorEnd: Uint8Array }): Promise<boolean> =>
  (
    await q.query(
      "UPDATE comment_threads SET state = 'open', anchor_start = $3, anchor_end = $4, detached_at_seq = NULL, resolved_by = NULL WHERE id = $1 AND doc_id = $2",
      [p.id, p.docId, Buffer.from(p.anchorStart), Buffer.from(p.anchorEnd)],
    )
  ).rowCount === 1;

export const liveThreads = async (q: Queryable, docId: string): Promise<readonly ThreadRow[]> =>
  (await q.query<ThreadDb>("SELECT * FROM comment_threads WHERE doc_id = $1 AND state <> 'detached'", [docId])).rows.map(toThread);

// ---------- versions ----------

export type VersionRow = { readonly id: string; readonly docId: string; readonly upToSeq: number; readonly kind: 'auto' | 'manual' | 'restore'; readonly label: string | null; readonly createdBy: string | null; readonly createdAt: Date };

type VersionDb = { id: string; doc_id: string; up_to_seq: number; kind: VersionRow['kind']; label: string | null; created_by: string | null; created_at: Date };
const toVersion = (r: VersionDb): VersionRow => ({ id: r.id, docId: r.doc_id, upToSeq: r.up_to_seq, kind: r.kind, label: r.label, createdBy: r.created_by, createdAt: r.created_at });

/** One version per point in history: asking again for the same point returns the existing one. */
export const insertVersion = async (
  q: Queryable,
  p: { id: string; docId: string; upToSeq: number; kind: VersionRow['kind']; label: string | null; createdBy: string | null; now: Date },
): Promise<VersionRow> => {
  await q.query(
    'INSERT INTO versions (id, doc_id, up_to_seq, kind, label, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (doc_id, up_to_seq) DO NOTHING',
    [p.id, p.docId, p.upToSeq, p.kind, p.label, p.createdBy, p.now],
  );
  const r = await q.query<VersionDb>('SELECT * FROM versions WHERE doc_id = $1 AND up_to_seq = $2', [p.docId, p.upToSeq]);
  const row = r.rows[0];
  if (!row) throw new Error('version vanished');
  return toVersion(row);
};

export const listVersions = async (q: Queryable, docId: string): Promise<readonly VersionRow[]> =>
  (await q.query<VersionDb>('SELECT * FROM versions WHERE doc_id = $1 ORDER BY up_to_seq DESC', [docId])).rows.map(toVersion);

export const getVersion = async (q: Queryable, docId: string, versionId: string): Promise<VersionRow | undefined> => {
  const r = await q.query<VersionDb>('SELECT * FROM versions WHERE id = $1 AND doc_id = $2', [versionId, docId]);
  return r.rows[0] ? toVersion(r.rows[0]) : undefined;
};
