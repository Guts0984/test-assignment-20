import type { Queryable } from '@docs/db/queryable';

export type UserRow = { id: string; email: string; name: string; password_hash: string; is_service_admin: boolean };

export type RefreshRow = {
  id: string;
  user_id: string;
  family_id: string;
  expires_at: Date;
  used_at: Date | null;
  grace_used_at: Date | null;
  /** True once any token of the family was revoked: a token issued by a refresh that raced the revocation counts too. */
  family_revoked: boolean;
};

export const findUserByEmail = async (q: Queryable, email: string): Promise<UserRow | undefined> =>
  (await q.query<UserRow>('SELECT id, email, name, password_hash, is_service_admin FROM users WHERE email = $1', [email])).rows[0];

export const findUserById = async (q: Queryable, id: string): Promise<UserRow | undefined> =>
  (await q.query<UserRow>('SELECT id, email, name, password_hash, is_service_admin FROM users WHERE id = $1', [id])).rows[0];

/** False if the address already has an account. */
export const insertUser = async (
  q: Queryable,
  u: { id: string; email: string; name: string; passwordHash: string; isServiceAdmin: boolean; now: Date },
): Promise<boolean> =>
  (
    await q.query('INSERT INTO users (id, email, name, password_hash, is_service_admin, created_at) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (email) DO NOTHING', [
      u.id, u.email, u.name, u.passwordHash, u.isServiceAdmin, u.now,
    ])
  ).rowCount === 1;

export const insertPendingRegistration = async (
  q: Queryable,
  p: { email: string; name: string; passwordHash: string; tokenHash: string; expiresAt: Date; now: Date },
): Promise<void> => {
  await q.query('INSERT INTO pending_registrations (email, name, password_hash, token_hash, expires_at, created_at) VALUES ($1, $2, $3, $4, $5, $6)', [
    p.email, p.name, p.passwordHash, p.tokenHash, p.expiresAt, p.now,
  ]);
};

/** Takes the registration out of the waiting list: of parallel callers exactly one gets the row. */
export const takePendingRegistration = async (q: Queryable, tokenHash: string, now: Date) =>
  (
    await q.query<{ email: string; name: string; password_hash: string }>(
      'DELETE FROM pending_registrations WHERE token_hash = $1 AND expires_at > $2 RETURNING email, name, password_hash',
      [tokenHash, now],
    )
  ).rows[0];

/** A pending registration that is still valid, locked for the confirmation. */
export const findPendingRegistration = async (q: Queryable, tokenHash: string, now: Date) =>
  (await q.query<{ password_hash: string }>('SELECT password_hash FROM pending_registrations WHERE token_hash = $1 AND expires_at > $2 FOR UPDATE', [tokenHash, now])).rows[0];

/** The user behind an access token, only while its session family has not been revoked. */
export const loadSessionUser = async (q: Queryable, userId: string, familyId: string): Promise<UserRow | undefined> =>
  (
    await q.query<UserRow>(
      `SELECT u.id, u.email, u.name, u.password_hash, u.is_service_admin FROM users u
        WHERE u.id = $1
          AND EXISTS (SELECT 1 FROM refresh_tokens r WHERE r.family_id = $2 AND r.user_id = u.id)
          AND NOT EXISTS (SELECT 1 FROM refresh_tokens r WHERE r.family_id = $2 AND r.revoked_at IS NOT NULL)`,
      [userId, familyId],
    )
  ).rows[0];

export const insertRefreshToken = async (
  q: Queryable,
  t: { id: string; userId: string; familyId: string; tokenHash: string; expiresAt: Date; now: Date },
): Promise<void> => {
  await q.query('INSERT INTO refresh_tokens (id, user_id, family_id, token_hash, expires_at, created_at) VALUES ($1, $2, $3, $4, $5, $6)', [
    t.id, t.userId, t.familyId, t.tokenHash, t.expiresAt, t.now,
  ]);
};

/** Locks the presented token's row so two parallel refreshes are serialised. The family is read after the lock is held. */
export const lockRefreshByHash = async (q: Queryable, tokenHash: string): Promise<RefreshRow | undefined> => {
  const row = (
    await q.query<Omit<RefreshRow, 'family_revoked'>>('SELECT id, user_id, family_id, expires_at, used_at, grace_used_at FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE', [tokenHash])
  ).rows[0];
  if (!row) return undefined;
  const revoked = await q.query('SELECT 1 FROM refresh_tokens WHERE family_id = $1 AND revoked_at IS NOT NULL LIMIT 1', [row.family_id]);
  return { ...row, family_revoked: revoked.rowCount > 0 };
};

/** The one extra use a refresh token is allowed (two requests racing). */
export const markRefreshGraceUsed = async (q: Queryable, id: string, now: Date): Promise<void> => {
  await q.query('UPDATE refresh_tokens SET grace_used_at = $2 WHERE id = $1', [id, now]);
};

export const markRefreshUsed = async (q: Queryable, id: string, now: Date): Promise<void> => {
  await q.query('UPDATE refresh_tokens SET used_at = $2 WHERE id = $1', [id, now]);
};

export const revokeFamily = async (q: Queryable, familyId: string, now: Date): Promise<void> => {
  await q.query('UPDATE refresh_tokens SET revoked_at = $2 WHERE family_id = $1 AND revoked_at IS NULL', [familyId, now]);
};

export const revokeAllForUser = async (q: Queryable, userId: string, now: Date): Promise<void> => {
  await q.query('UPDATE refresh_tokens SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL', [userId, now]);
};

export const familyOfToken = async (q: Queryable, tokenHash: string): Promise<string | undefined> =>
  (await q.query<{ family_id: string }>('SELECT family_id FROM refresh_tokens WHERE token_hash = $1', [tokenHash])).rows[0]?.family_id;

export const insertPasswordReset = async (q: Queryable, r: { userId: string; tokenHash: string; expiresAt: Date; now: Date }): Promise<void> => {
  await q.query('INSERT INTO password_resets (user_id, token_hash, expires_at, created_at) VALUES ($1, $2, $3, $4)', [r.userId, r.tokenHash, r.expiresAt, r.now]);
};

export const lockReset = async (q: Queryable, tokenHash: string) =>
  (
    await q.query<{ id: string; user_id: string; expires_at: Date; used_at: Date | null }>(
      'SELECT id, user_id, expires_at, used_at FROM password_resets WHERE token_hash = $1 FOR UPDATE',
      [tokenHash],
    )
  ).rows[0];

export const markResetUsed = async (q: Queryable, id: string, now: Date): Promise<void> => {
  await q.query('UPDATE password_resets SET used_at = $2 WHERE id = $1', [id, now]);
};

export const setPassword = async (q: Queryable, userId: string, passwordHash: string): Promise<void> => {
  await q.query('UPDATE users SET password_hash = $2 WHERE id = $1', [userId, passwordHash]);
};
