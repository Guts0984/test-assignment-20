import type { Queryable } from '../queryable';

/**
 * One change at a time to a team's membership, page tree and shares, until the transaction ends. Without it a share,
 * a move or a new page could slip in between the checks and the writes of a removal or of a trashing.
 */
export const lockTeam = async (q: Queryable, teamId: string): Promise<void> => {
  await q.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [teamId]);
};

/** The same lock, found through a page. False if there is no such page. */
export const lockTeamOfPage = async (q: Queryable, pageId: string): Promise<boolean> => {
  const teamId = (await q.query<{ team_id: string }>('SELECT team_id FROM pages WHERE id = $1', [pageId])).rows[0]?.team_id;
  if (teamId === undefined) return false;
  await lockTeam(q, teamId);
  return true;
};

export type TeamRole = 'owner' | 'member';

export const teamRole = async (q: Queryable, teamId: string, userId: string): Promise<TeamRole | undefined> =>
  (await q.query<{ role: TeamRole }>('SELECT role FROM team_members WHERE team_id = $1 AND user_id = $2', [teamId, userId])).rows[0]?.role;

export type LostPage = { readonly pageId: string; readonly aclVersion: number };

/**
 * Removes a member and everything they hold in the team: shares, protected-section permissions and the public links
 * they made. Their own pages go to the team owner. Every page touched gets a new ACL version, so a write that is under
 * way either committed before this or is refused. Call it under `lockTeam`. Returns the pages they lost.
 */
export const removeTeamMember = async (q: Queryable, p: { teamId: string; userId: string; newOwnerId: string; now: Date }): Promise<readonly LostPage[]> => {
  await q.query('DELETE FROM team_members WHERE team_id = $1 AND user_id = $2', [p.teamId, p.userId]);
  const lost = (
    await q.query<{ id: string; acl_version: number; owned: boolean }>(
      `UPDATE pages p
          SET acl_version = p.acl_version + 1, owner_id = CASE WHEN p.owner_id = $2 THEN $3 ELSE p.owner_id END
        WHERE p.team_id = $1 AND (p.owner_id = $2 OR EXISTS (SELECT 1 FROM page_access a WHERE a.page_id = p.id AND a.user_id = $2))
      RETURNING p.id, p.acl_version, p.owner_id = $3 AS owned`,
      [p.teamId, p.userId, p.newOwnerId],
    )
  ).rows;
  const ids = lost.map((x) => x.id);
  const owned = lost.filter((x) => x.owned).map((x) => x.id);
  await q.query('DELETE FROM page_access WHERE (page_id = ANY($1::uuid[]) AND user_id = $2) OR (page_id = ANY($3::uuid[]) AND user_id = $4)', [ids, p.userId, owned, p.newOwnerId]);
  await q.query(
    `INSERT INTO page_access_log (page_id, user_id, role, acl_version, at)
     SELECT x.id, $3, NULL, x.v, $4 FROM unnest($1::uuid[], $2::int[]) AS x(id, v)`,
    [ids, lost.map((x) => x.acl_version), p.userId, p.now],
  );
  await q.query(
    `DELETE FROM protected_section_editors e USING protected_sections s, pages p
      WHERE e.user_id = $2 AND s.id = e.section_id AND p.id = s.doc_id AND p.team_id = $1`,
    [p.teamId, p.userId],
  );
  await q.query(
    `UPDATE public_links l SET revoked_at = $3 FROM pages p
      WHERE p.id = l.page_id AND p.team_id = $1 AND l.created_by = $2 AND l.revoked_at IS NULL`,
    [p.teamId, p.userId, p.now],
  );
  return lost.map((x) => ({ pageId: x.id, aclVersion: x.acl_version }));
};
