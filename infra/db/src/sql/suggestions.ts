import type { Queryable } from '../queryable';

export const insertSuggestion = async (
  q: Queryable,
  p: { id: string; docId: string; authorId: string; createdSeq: number; now: Date },
): Promise<boolean> => {
  const r = await q.query(
    `INSERT INTO suggestions (id, doc_id, author_id, state, created_seq, created_at)
     VALUES ($1, $2, $3, 'open', $4, $5) ON CONFLICT (id) DO NOTHING`,
    [p.id, p.docId, p.authorId, p.createdSeq, p.now],
  );
  return r.rowCount === 1;
};

export type DecideResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly current: 'accepted' | 'rejected' | 'missing' };

/** Compare-and-set on `state = 'open'`: of any number of simultaneous decisions exactly one wins. */
export const decideSuggestion = async (
  q: Queryable,
  p: { id: string; docId: string; state: 'accepted' | 'rejected'; decidedBy: string; seq: number; now: Date },
): Promise<DecideResult> => {
  const r = await q.query<{ id: string }>(
    `UPDATE suggestions SET state = $3, decided_by = $4, decided_at = $6, decided_seq = $5
      WHERE id = $1 AND doc_id = $2 AND state = 'open' RETURNING id`,
    [p.id, p.docId, p.state, p.decidedBy, p.seq, p.now],
  );
  if (r.rows[0]) return { ok: true };
  const cur = await q.query<{ state: 'accepted' | 'rejected' }>('SELECT state FROM suggestions WHERE id = $1 AND doc_id = $2', [p.id, p.docId]);
  return { ok: false, current: cur.rows[0]?.state ?? 'missing' };
};
