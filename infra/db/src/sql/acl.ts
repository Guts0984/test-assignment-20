import type { Queryable } from '../queryable';

export type PageAccessState = {
  readonly ownerId: string;
  readonly aclVersion: number;
  readonly directEditBanned: boolean;
  readonly trashed: boolean;
  readonly role: 'owner' | 'editor' | 'commenter' | 'viewer' | undefined;
};

/**
 * Reads a user's role on a page and takes a shared lock on the page row until the transaction
 * ends. A concurrent revocation needs the row exclusively, so a write either commits before the
 * revocation does or sees the new ACL version and role.
 */
export const loadAccessForWrite = async (q: Queryable, pageId: string, userId: string): Promise<PageAccessState | undefined> => {
  // Two statements on purpose. In READ COMMITTED, one statement that locks the page row AND joins page_access
  // reads page_access from the snapshot taken when the statement began: if a revocation commits while this
  // waits for the lock, it would see the NEW acl_version together with the OLD role. Taking the lock first and
  // reading the role in a fresh statement guarantees the role is at least as new as the lock.
  const page = await q.query<{ owner_id: string; acl_version: number; direct_edit_banned: boolean; trashed_at: Date | null }>(
    'SELECT owner_id, acl_version, direct_edit_banned, trashed_at FROM pages WHERE id = $1 FOR SHARE',
    [pageId],
  );
  const row = page.rows[0];
  if (!row) return undefined;
  const shared = await q.query<{ role: string }>('SELECT role FROM page_access WHERE page_id = $1 AND user_id = $2', [pageId, userId]);
  const role = row.owner_id === userId ? 'owner' : ((shared.rows[0]?.role as PageAccessState['role']) ?? undefined);
  return { ownerId: row.owner_id, aclVersion: row.acl_version, directEditBanned: row.direct_edit_banned, trashed: row.trashed_at !== null, role };
};

/** Grants, changes or (role = null) revokes access and bumps the ACL version in one transaction. */
export const setAccess = async (
  q: Queryable,
  p: { pageId: string; userId: string; role: 'viewer' | 'commenter' | 'editor' | null; grantedBy: string; now: Date },
): Promise<number> => {
  const v = await q.query<{ acl_version: number }>('UPDATE pages SET acl_version = acl_version + 1 WHERE id = $1 RETURNING acl_version', [p.pageId]);
  const version = v.rows[0]?.acl_version;
  if (version === undefined) throw new Error('page not found');
  if (p.role === null) {
    await q.query('DELETE FROM page_access WHERE page_id = $1 AND user_id = $2', [p.pageId, p.userId]);
  } else {
    await q.query(
      `INSERT INTO page_access (page_id, user_id, role, granted_by, created_at) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (page_id, user_id) DO UPDATE SET role = EXCLUDED.role, granted_by = EXCLUDED.granted_by`,
      [p.pageId, p.userId, p.role, p.grantedBy, p.now],
    );
  }
  await q.query('INSERT INTO page_access_log (page_id, user_id, role, acl_version, at) VALUES ($1, $2, $3, $4, $5)', [p.pageId, p.userId, p.role, version, p.now]);
  return version;
};

/** Read-only role lookup (no lock): used to decide who may join a document and receive its updates. */
export const loadAccess = async (q: Queryable, pageId: string, userId: string): Promise<PageAccessState | undefined> => {
  const r = await q.query<{ owner_id: string; acl_version: number; direct_edit_banned: boolean; trashed_at: Date | null; role: string | null }>(
    `SELECT p.owner_id, p.acl_version, p.direct_edit_banned, p.trashed_at, pa.role
       FROM pages p LEFT JOIN page_access pa ON pa.page_id = p.id AND pa.user_id = $2 WHERE p.id = $1`,
    [pageId, userId],
  );
  const row = r.rows[0];
  if (!row) return undefined;
  const role = row.owner_id === userId ? 'owner' : (row.role as PageAccessState['role']) ?? undefined;
  return { ownerId: row.owner_id, aclVersion: row.acl_version, directEditBanned: row.direct_edit_banned, trashed: row.trashed_at !== null, role };
};
