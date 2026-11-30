import type { Queryable } from '../queryable';

/** True if moving `pageId` under `newParentId` would make a page its own ancestor. */
export const wouldCreateCycle = async (q: Queryable, pageId: string, newParentId: string): Promise<boolean> => {
  const r = await q.query<{ cycle: boolean }>(
    `WITH RECURSIVE anc AS (
       SELECT id, parent_id FROM pages WHERE id = $2
       UNION ALL
       SELECT p.id, p.parent_id FROM pages p JOIN anc ON p.id = anc.parent_id)
     SELECT EXISTS (SELECT 1 FROM anc WHERE id = $1) AS cycle`,
    [pageId, newParentId],
  );
  return r.rows[0]?.cycle ?? false;
};

export type MoveResult = { readonly ok: true } | { readonly ok: false; readonly reason: 'CYCLE' | 'CROSS_TEAM' | 'NOT_FOUND' };

/** Moves within one team under a per-team advisory lock so two moves cannot form a cycle together. */
export const movePage = async (q: Queryable, p: { pageId: string; newParentId: string | null; position: number }): Promise<MoveResult> => {
  const page = await q.query<{ team_id: string }>('SELECT team_id FROM pages WHERE id = $1', [p.pageId]);
  const teamId = page.rows[0]?.team_id;
  if (teamId === undefined) return { ok: false, reason: 'NOT_FOUND' };
  await q.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [teamId]);
  if (p.newParentId !== null) {
    const parent = await q.query<{ team_id: string }>('SELECT team_id FROM pages WHERE id = $1', [p.newParentId]);
    const parentTeam = parent.rows[0]?.team_id;
    if (parentTeam === undefined) return { ok: false, reason: 'NOT_FOUND' };
    if (parentTeam !== teamId) return { ok: false, reason: 'CROSS_TEAM' };
    if (await wouldCreateCycle(q, p.pageId, p.newParentId)) return { ok: false, reason: 'CYCLE' };
  }
  await q.query('UPDATE pages SET parent_id = $2, position = $3 WHERE id = $1', [p.pageId, p.newParentId, p.position]);
  return { ok: true };
};
