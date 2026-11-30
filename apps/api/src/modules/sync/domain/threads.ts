import type { Pool } from 'pg';
import { fromPg } from '@docs/db/queryable';
import { liveThreads, moveThread } from '@docs/db/sql/collab';
import { resolveAnchor } from '@docs/shared/anchors/anchors';
import type { Host } from '../../leases/domain/host-manager';

/**
 * A comment thread is detached when every character it was anchored to has been deleted. Called on the
 * owner copy right after a commit that deleted something, inside the document's write queue, so the thread
 * state always follows the text. Returns true if any thread changed (clients then refresh their threads).
 */
export const reconcileThreads = async (pool: Pool, host: Host, seq: number): Promise<boolean> => {
  const q = fromPg(pool);
  let changed = false;
  for (const t of await liveThreads(q, host.docId)) {
    if (resolveAnchor(host.doc, { start: t.anchorStart, end: t.anchorEnd })) continue;
    const moved = await moveThread(q, { id: t.id, docId: host.docId, from: ['open', 'resolved'], to: 'detached', detachedAtSeq: seq });
    changed ||= moved;
  }
  return changed;
};

/** True if the update removes anything (only then can a thread lose its text). */
export const hasDeletions = (decode: (u: Uint8Array) => { ds: { clients: Map<number, unknown> } }, update: Uint8Array): boolean => {
  try {
    return decode(update).ds.clients.size > 0;
  } catch {
    return false;
  }
};
