import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { insertVersion } from '@docs/db/sql/collab';
import { isVersionDue, nextVersionCheckAt } from '@docs/shared/versions/version-rule';
import { DONE, type Deps, type Handler } from '../types';

const payload = z.object({ docId: z.uuid() });

/**
 * An automatic version after 10 minutes of editing or 5 minutes of quiet, measured on the injected clock.
 * If it is not due yet the job waits for exactly the moment it will be, instead of polling.
 */
export const createVersionAutoHandler = (d: Deps): Handler => async (job) => {
  const { docId } = payload.parse(job.payload);
  const row = (
    await d.q.query<{ first: Date | null; last: Date | null; head: number | null }>(
      `SELECT min(created_at) AS first, max(created_at) AS last, max(seq)::int AS head FROM doc_updates
        WHERE doc_id = $1 AND kind = 'client' AND seq > COALESCE((SELECT max(up_to_seq) FROM versions WHERE doc_id = $1), 0)`,
      [docId],
    )
  ).rows[0];
  if (!row?.first || !row.last || row.head === null) return DONE; // nothing since the last version

  const cfg = { activeMs: d.config.versionActiveMs, idleMs: d.config.versionIdleMs };
  const clock = { firstUnversionedEditAt: row.first.getTime(), lastEditAt: row.last.getTime(), now: d.clock.now().getTime() };
  if (isVersionDue(clock, cfg)) {
    await insertVersion(d.q, { id: randomUUID(), docId, upToSeq: row.head, kind: 'auto', label: null, createdBy: null, now: d.clock.now() });
    return DONE;
  }
  const at = nextVersionCheckAt(clock, cfg) ?? clock.now + cfg.idleMs;
  return { reschedule: new Date(Math.max(at, clock.now + 1000)) };
};
