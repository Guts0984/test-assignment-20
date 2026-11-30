import type { Pool } from 'pg';
import { fromPg } from '@docs/db/queryable';
import { listNotifications, markNotificationRead, unreadCount } from '@docs/db/sql/notifications';
import { ok } from '@docs/shared/result/result';
import type { Clock } from '../../../common/clock';
import type { Outcome } from '../../../common/errors';
import type { AuthUser } from '../../../common/request';

const asRecord = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? { ...v } : {});

export const createNotificationsService = (d: { pool: Pool; clock: Clock }) => {
  const q = fromPg(d.pool);
  return {
    list: async (user: AuthUser, p: { limit: number; offset: number }) =>
      ok(
        (await listNotifications(q, user.id, p.limit, p.offset)).map((n) => ({
          id: n.id, docId: n.docId, docTitle: n.docTitle, kind: n.kind, payload: asRecord(n.payload), read: n.readAt !== null, createdAt: n.createdAt.toISOString(),
        })),
      ),
    unread: async (user: AuthUser) => ok({ count: await unreadCount(q, user.id) }),
    /** Only ever touches the caller's own rows, so another user's id simply matches nothing. */
    markRead: async (user: AuthUser, id: string | 'all'): Promise<Outcome<null>> => {
      await markNotificationRead(q, { userId: user.id, id, now: d.clock.now() });
      return ok(null);
    },
  };
};

export type NotificationsService = ReturnType<typeof createNotificationsService>;
