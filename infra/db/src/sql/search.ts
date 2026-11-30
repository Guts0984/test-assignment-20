import type { Queryable } from '../queryable';

export const upsertSearchDoc = async (
  q: Queryable,
  p: { docId: string; teamId: string; title: string; bodyText: string; indexedSeq: number },
): Promise<void> => {
  await q.query(
    `INSERT INTO search_docs (doc_id, team_id, title, body_text, indexed_seq) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (doc_id) DO UPDATE SET title = EXCLUDED.title, body_text = EXCLUDED.body_text, indexed_seq = EXCLUDED.indexed_seq
      WHERE search_docs.indexed_seq <= EXCLUDED.indexed_seq`,
    [p.docId, p.teamId, p.title, p.bodyText, p.indexedSeq],
  );
};

export type SearchHit = { readonly docId: string; readonly title: string; readonly snippet: string; readonly rank: number };

/** The ACL filter is part of the query, so a page the user cannot read can never appear. */
export const searchPages = async (
  q: Queryable,
  p: { userId: string; query: string; limit: number; offset: number },
): Promise<readonly SearchHit[]> => {
  const r = await q.query<{ doc_id: string; title: string; snippet: string; rank: number }>(
    `SELECT s.doc_id, s.title,
            ts_headline('simple', s.body_text, query, 'MaxFragments=1, MaxWords=18, MinWords=5') AS snippet,
            ts_rank(s.tsv, query) AS rank
       FROM search_docs s
       JOIN pages p ON p.id = s.doc_id AND p.trashed_at IS NULL
       LEFT JOIN page_access pa ON pa.page_id = p.id AND pa.user_id = $1,
            websearch_to_tsquery('simple', $2) query
      WHERE s.tsv @@ query AND (p.owner_id = $1 OR pa.user_id IS NOT NULL)
      ORDER BY rank DESC, s.doc_id LIMIT $3 OFFSET $4`,
    [p.userId, p.query, p.limit, p.offset],
  );
  return r.rows.map((x) => ({ docId: x.doc_id, title: x.title, snippet: x.snippet, rank: x.rank }));
};
