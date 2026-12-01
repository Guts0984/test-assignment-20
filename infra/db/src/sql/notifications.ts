import type { Queryable } from '../queryable';

export type NotificationKind = 'mention' | 'reply' | 'suggestion_decided';

/**
 * Creates a notification once per (recipient, dedupe key): replays, repeated jobs and several workers
 * all end up with one row. Returns true only for the call that created it, which then also nudges the
 * api copies (Postgres NOTIFY) so connected clients see it at once.
 */
export const insertNotification = async (
  q: Queryable,
  p: { recipientId: string; docId: string; kind: NotificationKind; mentionId?: string; dedupeKey: string; payload: unknown; now: Date },
): Promise<boolean> => {
  const r = await q.query(
    `INSERT INTO notifications (recipient_id, doc_id, kind, mention_id, dedupe_key, payload, created_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7) ON CONFLICT DO NOTHING`,
    [p.recipientId, p.docId, p.kind, p.mentionId ?? null, p.dedupeKey, JSON.stringify(p.payload), p.now],
  );
  if (r.rowCount === 1) await q.query('SELECT pg_notify($1, $2)', ['notification', p.recipientId]);
  return r.rowCount === 1;
};

export type NotificationRow = { id: string; docId: string; docTitle: string; kind: NotificationKind; payload: unknown; readAt: Date | null; createdAt: Date };

export const listNotifications = async (q: Queryable, userId: string, limit: number, offset: number): Promise<readonly NotificationRow[]> =>
  (
    await q.query<{ id: string; doc_id: string; title: string; kind: NotificationKind; payload: unknown; read_at: Date | null; created_at: Date }>(
      `SELECT n.id, n.doc_id, p.title, n.kind, n.payload, n.read_at, n.created_at FROM notifications n JOIN pages p ON p.id = n.doc_id
        WHERE n.recipient_id = $1 ORDER BY n.created_at DESC, n.id LIMIT $2 OFFSET $3`,
      [userId, limit, offset],
    )
  ).rows.map((r) => ({ id: r.id, docId: r.doc_id, docTitle: r.title, kind: r.kind, payload: r.payload, readAt: r.read_at, createdAt: r.created_at }));

export const markNotificationRead = async (q: Queryable, p: { userId: string; id: string | 'all'; now: Date }): Promise<number> =>
  (
    await q.query(
      `UPDATE notifications SET read_at = $3 WHERE recipient_id = $1 AND read_at IS NULL AND ($2::text = 'all' OR id = $2::uuid)`,
      [p.userId, p.id, p.now],
    )
  ).rowCount;

export const unreadCount = async (q: Queryable, userId: string): Promise<number> =>
  (await q.query<{ n: number }>('SELECT count(*)::int AS n FROM notifications WHERE recipient_id = $1 AND read_at IS NULL', [userId])).rows[0]?.n ?? 0;

// ---------------------------------------------------------------- email digests

/** When the person may receive their next digest, counting every page: at most `perHour` digests an hour. */
export const nextDigestSlot = async (q: Queryable, recipientId: string, now: Date, perHour: number): Promise<Date | undefined> => {
  const r = await q.query<{ window_start: Date }>(
    "SELECT window_start FROM email_digests WHERE recipient_id = $1 AND state IN ('sending', 'sent') AND window_start > $2 ORDER BY window_start DESC LIMIT $3",
    [recipientId, new Date(now.getTime() - 3_600_000), perHour],
  );
  const oldest = r.rows[perHour - 1]?.window_start;
  return oldest ? new Date(oldest.getTime() + 3_600_000) : undefined;
};

/** Serialises every digest of one person (across pages) for the rest of the transaction. */
export const lockRecipient = async (q: Queryable, recipientId: string): Promise<void> => {
  await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`digest:${recipientId}`]);
};

export const lastDigestStart = async (q: Queryable, recipientId: string, docId: string): Promise<Date | undefined> =>
  (
    await q.query<{ window_start: Date | null }>(
      "SELECT max(window_start) AS window_start FROM email_digests WHERE recipient_id = $1 AND doc_id = $2 AND state IN ('sending', 'sent')",
      [recipientId, docId],
    )
  ).rows[0]?.window_start ?? undefined;

/** Serialises everything about one (recipient, document) digest for the rest of the transaction. */
export const lockDigest = async (q: Queryable, recipientId: string, docId: string): Promise<void> => {
  await q.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 1))", [`digest:${recipientId}:${docId}`]);
};

export const unemailedFor = async (q: Queryable, recipientId: string, docId: string) =>
  (
    await q.query<{ id: string; kind: NotificationKind; payload: unknown; created_at: Date }>(
      'SELECT id, kind, payload, created_at FROM notifications WHERE recipient_id = $1 AND doc_id = $2 AND emailed_at IS NULL ORDER BY created_at, id',
      [recipientId, docId],
    )
  ).rows;

export const startDigest = async (q: Queryable, p: { recipientId: string; docId: string; windowStart: Date }): Promise<string | undefined> =>
  (
    await q.query<{ id: string }>(
      "INSERT INTO email_digests (recipient_id, doc_id, window_start, state) VALUES ($1, $2, $3, 'sending') ON CONFLICT DO NOTHING RETURNING id",
      [p.recipientId, p.docId, p.windowStart],
    )
  ).rows[0]?.id;

export const finishDigest = async (q: Queryable, p: { digestId: string; notificationIds: readonly string[]; now: Date }): Promise<void> => {
  await q.query('UPDATE notifications SET emailed_at = $2 WHERE id = ANY($1::uuid[])', [[...p.notificationIds], p.now]);
  await q.query("UPDATE email_digests SET state = 'sent', sent_at = $2 WHERE id = $1", [p.digestId, p.now]);
};

// ------------------------------------------------------------------ trash purge

/**
 * Permanently deletes pages that have been in the trash longer than the retention period: exactly the pages trashed
 * together with an expired root. Anything else below them (a page of its own in the trash, a live one) is not deleted;
 * the foreign key moves it to the top level.
 */
export const purgeExpiredTrash = async (q: Queryable, cutoff: Date): Promise<number> =>
  (await q.query('DELETE FROM pages WHERE trashed_root_id IN (SELECT id FROM pages WHERE trashed_root_id = id AND trashed_at < $1)', [cutoff])).rowCount;

/** Registrations nobody confirmed in time. */
export const purgeExpiredRegistrations = async (q: Queryable, now: Date): Promise<number> =>
  (await q.query('DELETE FROM pending_registrations WHERE expires_at <= $1', [now])).rowCount;
