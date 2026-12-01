import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { fromPg, withTransaction } from '@docs/db/queryable';
import { enqueueOutbox } from '@docs/db/sql/outbox';
import { lockTeam, removeTeamMember, teamRole, type LostPage, type TeamRole } from '@docs/db/sql/teams';
import { ok } from '@docs/shared/result/result';
import { ipBucket } from '../../../common/client-ip';
import type { Clock } from '../../../common/clock';
import { fail, type Outcome } from '../../../common/errors';
import type { AuthUser } from '../../../common/request';
import type { RevocationPort } from '../../acl/domain/acl-service';
import { newOpaqueToken, sha256Hex } from '../../auth/domain/tokens';
import type { Limiter } from '../../limits/limiter';
import { perWindow } from '../../limits/token-bucket';

export type TeamsDeps = {
  readonly pool: Pool;
  readonly clock: Clock;
  readonly limiter: Limiter;
  readonly revocation: RevocationPort;
  readonly invitesPerHour: number;
  readonly invitesPerRecipientPerDay: number;
  readonly teamsPerDay: number;
  readonly invitationTtlDays: number;
};

export type TeamView = { id: string; name: string; role: TeamRole };
export type MemberView = { userId: string; name: string; email: string; role: TeamRole };

const DAY_MS = 86_400_000;
const PG_UNIQUE_VIOLATION = '23505';

export const createTeamsService = (d: TeamsDeps) => {
  const q = fromPg(d.pool);

  const create = async (user: AuthUser, name: string): Promise<Outcome<TeamView>> => {
    const gate = await d.limiter.consume(`team:${user.id}`, perWindow(d.teamsPerDay, DAY_MS / 1000));
    if (!gate.allowed) return fail('RATE_LIMITED', 'Too many new teams today. Try again later.', { retryAfterMs: gate.retryAfterMs });
    return withTransaction(d.pool, async (tx) => {
      const id = randomUUID();
      const now = d.clock.now();
      await tx.query('INSERT INTO teams (id, name, created_by, created_at) VALUES ($1, $2, $3, $4)', [id, name, user.id, now]);
      await tx.query("INSERT INTO team_members (team_id, user_id, role, created_at) VALUES ($1, $2, 'owner', $3)", [id, user.id, now]);
      return ok({ id, name, role: 'owner' as const });
    });
  };

  const list = async (user: AuthUser): Promise<Outcome<TeamView[]>> =>
    ok(
      (
        await q.query<TeamView>(
          'SELECT t.id, t.name, m.role FROM teams t JOIN team_members m ON m.team_id = t.id WHERE m.user_id = $1 ORDER BY t.created_at, t.id',
          [user.id],
        )
      ).rows,
    );

  const members = async (user: AuthUser, teamId: string): Promise<Outcome<MemberView[]>> => {
    if (!(await teamRole(q, teamId, user.id))) return fail('NOT_FOUND', 'Team not found');
    return ok(
      (
        await q.query<{ user_id: string; name: string; email: string; role: TeamRole }>(
          'SELECT u.id AS user_id, u.name, u.email, m.role FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = $1 ORDER BY m.created_at, u.name',
          [teamId],
        )
      ).rows.map((r) => ({ userId: r.user_id, name: r.name, email: r.email, role: r.role })),
    );
  };

  /** Only the team owner invites; a non-member cannot even learn the team exists. */
  const invite = async (user: AuthUser, teamId: string, email: string, ip: string): Promise<Outcome<{ id: string; email: string; expiresAt: string }>> => {
    const role = await teamRole(q, teamId, user.id);
    if (!role) return fail('NOT_FOUND', 'Team not found');
    if (role !== 'owner') return fail('FORBIDDEN', 'Only the team owner can invite people');
    const gate = await d.limiter.consume(`invite:${user.id}`, perWindow(d.invitesPerHour, 3600));
    const ipGate = await d.limiter.consume(`invite:ip:${ipBucket(ip)}`, perWindow(d.invitesPerHour * 4, 3600));
    if (!gate.allowed || !ipGate.allowed) return fail('RATE_LIMITED', 'Too many invitations. Try again later.', { retryAfterMs: Math.max(gate.retryAfterMs, ipGate.retryAfterMs) });
    const already = await q.query('SELECT 1 FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = $1 AND u.email = $2', [teamId, email]);
    if (already.rowCount > 0) return fail('CONFLICT', 'This person is already in the team');
    // One team sends one address a bounded number of invitations a day. Counted per team, so nobody can use up the
    // invitations other teams send to that person.
    const inbox = await d.limiter.consume(`invite:to:${sha256Hex(email)}:${teamId}`, perWindow(d.invitesPerRecipientPerDay, DAY_MS / 1000));
    if (!inbox.allowed) return fail('RATE_LIMITED', 'This address has been invited to this team too many times today. Try again later.', { retryAfterMs: inbox.retryAfterMs });
    const now = d.clock.now();
    const token = newOpaqueToken();
    const expiresAt = new Date(now.getTime() + d.invitationTtlDays * DAY_MS);
    const id = randomUUID();
    try {
      await withTransaction(d.pool, async (tx) => {
        await tx.query('INSERT INTO invitations (id, team_id, email, token_hash, invited_by, expires_at, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
          id, teamId, email, token.hash, user.id, expiresAt, now,
        ]);
        await enqueueOutbox(tx, { kind: 'invitation-email', dedupeKey: token.hash, payload: { invitationId: id, email, teamId, token: token.token, invitedBy: user.id }, runAfter: now, now });
      });
    } catch (e) {
      if ((e as { code?: unknown }).code === PG_UNIQUE_VIOLATION) return fail('CONFLICT', 'An invitation for this email is already pending');
      throw e;
    }
    return ok({ id, email, expiresAt: expiresAt.toISOString() });
  };

  /** The link is useless to anyone but the invited address; every failure reads the same. */
  const accept = async (user: AuthUser, token: string): Promise<Outcome<TeamView>> =>
    withTransaction(d.pool, async (tx): Promise<Outcome<TeamView>> => {
      const invalid = fail('NOT_FOUND', 'This invitation is invalid or has expired');
      const inv = (
        await tx.query<{ id: string; team_id: string; email: string; expires_at: Date; accepted_at: Date | null }>(
          'SELECT id, team_id, email, expires_at, accepted_at FROM invitations WHERE token_hash = $1 FOR UPDATE',
          [sha256Hex(token)],
        )
      ).rows[0];
      const now = d.clock.now();
      if (!inv || inv.accepted_at || inv.expires_at.getTime() <= now.getTime() || inv.email !== user.email) return invalid;
      await tx.query('UPDATE invitations SET accepted_at = $2 WHERE id = $1', [inv.id, now]);
      await tx.query("INSERT INTO team_members (team_id, user_id, role, created_at) VALUES ($1, $2, 'member', $3) ON CONFLICT DO NOTHING", [inv.team_id, user.id, now]);
      const team = (await tx.query<{ name: string }>('SELECT name FROM teams WHERE id = $1', [inv.team_id])).rows[0];
      return ok({ id: inv.team_id, name: team?.name ?? '', role: (await teamRole(tx, inv.team_id, user.id)) ?? 'member' });
    });

  /**
   * The owner removes anyone else, a member may leave. Their pages go to the team owner. The answer comes only after their
   * live connections to every page they lost are cut, on every copy.
   */
  const removeMember = async (user: AuthUser, teamId: string, targetId: string): Promise<Outcome<null>> => {
    const removed = await withTransaction(d.pool, async (tx): Promise<Outcome<readonly LostPage[]>> => {
      await lockTeam(tx, teamId);
      const role = await teamRole(tx, teamId, user.id);
      if (!role) return fail('NOT_FOUND', 'Team not found');
      if (role !== 'owner' && targetId !== user.id) return fail('FORBIDDEN', 'Only the team owner can remove other people');
      const target = await teamRole(tx, teamId, targetId);
      if (!target) return fail('NOT_FOUND', 'This person is not in the team');
      if (target === 'owner') return fail('FORBIDDEN', 'The team owner cannot leave the team');
      const owner = (await tx.query<{ user_id: string }>("SELECT user_id FROM team_members WHERE team_id = $1 AND role = 'owner' ORDER BY created_at, user_id LIMIT 1", [teamId])).rows[0];
      if (!owner) return fail('NOT_FOUND', 'Team not found');
      return ok(await removeTeamMember(tx, { teamId, userId: targetId, newOwnerId: owner.user_id, now: d.clock.now() }));
    });
    if (!removed.ok) return removed;
    await Promise.all(removed.value.map((p) => d.revocation.accessChanged({ pageId: p.pageId, userId: targetId, aclVersion: p.aclVersion, role: null })));
    return ok(null);
  };

  return { create, list, members, invite, accept, removeMember };
};

export type TeamsService = ReturnType<typeof createTeamsService>;
