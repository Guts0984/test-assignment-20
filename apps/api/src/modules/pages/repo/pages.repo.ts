import type { Queryable } from '@docs/db/queryable';
import type { Role } from '@docs/shared/access/roles';

export type PageRow = {
  id: string;
  team_id: string;
  parent_id: string | null;
  owner_id: string;
  title: string;
  position: number;
  direct_edit_banned: boolean;
  acl_version: number;
  trashed_at: Date | null;
  trashed_root_id: string | null;
  role: string | null;
};

const COLS = `p.id, p.team_id, p.parent_id, p.owner_id, p.title, p.position, p.direct_edit_banned, p.acl_version, p.trashed_at, p.trashed_root_id,
  CASE WHEN p.owner_id = $2 THEN 'owner' ELSE pa.role END AS role`;

/** A page together with the caller's role on it (null when the caller has no access at all). */
export const findPageWithRole = async (q: Queryable, pageId: string, userId: string): Promise<PageRow | undefined> =>
  (
    await q.query<PageRow>(
      `SELECT ${COLS} FROM pages p LEFT JOIN page_access pa ON pa.page_id = p.id AND pa.user_id = $2 WHERE p.id = $1`,
      [pageId, userId],
    )
  ).rows[0];

export const listVisiblePages = async (q: Queryable, teamId: string, userId: string): Promise<PageRow[]> =>
  (
    await q.query<PageRow>(
      `SELECT ${COLS} FROM pages p LEFT JOIN page_access pa ON pa.page_id = p.id AND pa.user_id = $2
        WHERE p.team_id = $1 AND p.trashed_at IS NULL AND (p.owner_id = $2 OR pa.user_id IS NOT NULL)
        ORDER BY p.parent_id NULLS FIRST, p.position, p.created_at`,
      [teamId, userId],
    )
  ).rows;

export const listTrashedRoots = async (q: Queryable, teamId: string, userId: string): Promise<PageRow[]> =>
  (
    await q.query<PageRow>(
      `SELECT ${COLS} FROM pages p LEFT JOIN page_access pa ON pa.page_id = p.id AND pa.user_id = $2
        WHERE p.team_id = $1 AND p.owner_id = $2 AND p.trashed_root_id = p.id ORDER BY p.trashed_at DESC`,
      [teamId, userId],
    )
  ).rows;

export const insertPage = async (
  q: Queryable,
  p: { id: string; teamId: string; parentId: string | null; ownerId: string; title: string; position: number; now: Date },
): Promise<void> => {
  await q.query('INSERT INTO pages (id, team_id, parent_id, owner_id, title, position, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
    p.id, p.teamId, p.parentId, p.ownerId, p.title, p.position, p.now,
  ]);
};

export const nextPosition = async (q: Queryable, teamId: string, parentId: string | null): Promise<number> =>
  (
    await q.query<{ n: number }>(
      'SELECT COALESCE(max(position) + 1, 0)::int AS n FROM pages WHERE team_id = $1 AND parent_id IS NOT DISTINCT FROM $2',
      [teamId, parentId],
    )
  ).rows[0]?.n ?? 0;

/** Copies the parent's shares to a new child page (the child's ACL starts equal to its parent's). */
export const copyShares = async (q: Queryable, fromPageId: string, toPageId: string, now: Date): Promise<void> => {
  await q.query(
    `INSERT INTO page_access (page_id, user_id, role, granted_by, created_at)
     SELECT $2, user_id, role, granted_by, $3 FROM page_access WHERE page_id = $1`,
    [fromPageId, toPageId, now],
  );
};

export const updateTitle = async (q: Queryable, pageId: string, title: string): Promise<void> => {
  await q.query('UPDATE pages SET title = $2 WHERE id = $1', [pageId, title]);
};

export const setDirectEditBan = async (q: Queryable, pageId: string, banned: boolean): Promise<void> => {
  await q.query('UPDATE pages SET direct_edit_banned = $2 WHERE id = $1', [pageId, banned]);
};

/** Marks a page and all its live descendants as trashed under one root. Returns how many pages moved. */
export const trashSubtree = async (q: Queryable, rootId: string, now: Date): Promise<number> =>
  (
    await q.query(
      `WITH RECURSIVE tree AS (
         SELECT id FROM pages WHERE id = $1
         UNION ALL
         SELECT p.id FROM pages p JOIN tree t ON p.parent_id = t.id WHERE p.trashed_at IS NULL)
       UPDATE pages SET trashed_at = $2, trashed_root_id = $1 WHERE id IN (SELECT id FROM tree) AND trashed_at IS NULL`,
      [rootId, now],
    )
  ).rowCount;

export const restoreSubtree = async (q: Queryable, rootId: string): Promise<void> => {
  await q.query('UPDATE pages SET trashed_at = NULL, trashed_root_id = NULL WHERE trashed_root_id = $1', [rootId]);
  // A restored page whose parent is still in the trash goes back to the top level.
  await q.query(
    `UPDATE pages SET parent_id = NULL WHERE id = $1 AND parent_id IN (SELECT id FROM pages WHERE trashed_at IS NOT NULL)`,
    [rootId],
  );
};

export const isTeamMember = async (q: Queryable, teamId: string, userId: string): Promise<boolean> =>
  (await q.query('SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2', [teamId, userId])).rowCount > 0;

export type { Role };
