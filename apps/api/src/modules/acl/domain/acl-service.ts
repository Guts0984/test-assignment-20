import type { Pool } from 'pg';
import { fromPg, withTransaction } from '@docs/db/queryable';
import { setAccess } from '@docs/db/sql/acl';
import type { ShareRole } from '@docs/shared/access/roles';
import { ok } from '@docs/shared/result/result';
import type { Clock } from '../../../common/clock';
import { fail, type Outcome } from '../../../common/errors';
import type { AuthUser } from '../../../common/request';
import { requirePage } from '../../pages/domain/pages-service';

/**
 * Called after an access change has committed and BEFORE the HTTP response is sent. The realtime
 * layer implements it to make the user's sockets leave the document on every api copy, so by the
 * time "revoked" is returned the user can no longer receive anything.
 */
export type RevocationPort = {
  readonly accessChanged: (change: { pageId: string; userId: string; aclVersion: number; role: ShareRole | null }) => Promise<void>;
};

export const noopRevocation: RevocationPort = { accessChanged: async () => undefined };

export type AclDeps = { readonly pool: Pool; readonly clock: Clock; readonly revocation: RevocationPort };

export type ShareView = { userId: string; name: string; email: string; role: ShareRole };

export const createAclService = (d: AclDeps) => {
  const q = fromPg(d.pool);

  const list = async (user: AuthUser, pageId: string): Promise<Outcome<ShareView[]>> => {
    const r = await requirePage(q, pageId, user, 'owner');
    if (!r.ok) return r;
    const rows = await q.query<{ user_id: string; name: string; email: string; role: ShareRole }>(
      'SELECT u.id AS user_id, u.name, u.email, a.role FROM page_access a JOIN users u ON u.id = a.user_id WHERE a.page_id = $1 ORDER BY u.name',
      [pageId],
    );
    return ok(rows.rows.map((x) => ({ userId: x.user_id, name: x.name, email: x.email, role: x.role })));
  };

  const change = async (user: AuthUser, pageId: string, targetId: string, role: ShareRole | null): Promise<Outcome<{ aclVersion: number }>> => {
    const result = await withTransaction(d.pool, async (tx): Promise<Outcome<{ aclVersion: number }>> => {
      const r = await requirePage(tx, pageId, user, 'owner');
      if (!r.ok) return r;
      if (targetId === r.value.row.owner_id) return fail('FORBIDDEN', 'The owner always has full access');
      if (role !== null) {
        const member = await tx.query('SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2', [r.value.row.team_id, targetId]);
        if (member.rowCount === 0) return fail('SHARE_TARGET_NOT_MEMBER', 'Pages can only be shared with members of the team', { details: [{ field: 'userId', code: 'SHARE_TARGET_NOT_MEMBER', message: 'This person is not in the team' }] });
      }
      const aclVersion = await setAccess(tx, { pageId, userId: targetId, role, grantedBy: user.id, now: d.clock.now() });
      return ok({ aclVersion });
    });
    if (result.ok) await d.revocation.accessChanged({ pageId, userId: targetId, aclVersion: result.value.aclVersion, role });
    return result;
  };

  return {
    list,
    set: (user: AuthUser, pageId: string, targetId: string, role: ShareRole) => change(user, pageId, targetId, role),
    revoke: (user: AuthUser, pageId: string, targetId: string) => change(user, pageId, targetId, null),
  };
};

export type AclService = ReturnType<typeof createAclService>;
