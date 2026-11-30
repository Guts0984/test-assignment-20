import * as Y from 'yjs';
import type { Queryable } from '@docs/db/queryable';
import { findRejected } from '@docs/db/sql/sync';
import { atLeast } from '@docs/shared/access/roles';
import { ERROR_CODES, type ErrorCode } from '@docs/shared/errors/codes';
import { cloneDoc } from '@docs/shared/doc/build';
import { clockRanges, fillerFor, makeFiller, type ClockRange } from '@docs/shared/validation/filler';
import type { Sender } from '@docs/shared/validation/types';
import type { SubmitInput, SubmitResult } from './write-engine';

type Pending = { store: { pendingStructs: unknown } };

export type Placeholder = { readonly clocks: readonly ClockRange[]; readonly update: Uint8Array };

/**
 * Which clocks of a refused update may be closed with an empty placeholder. Only an editor's own clocks, directly after
 * what is already there: a placeholder takes the clocks for good, so nobody may ever place one over another author's.
 * It keeps the refused text's position, unless that position is an attribute (there it would erase the current value).
 * 'none': no placeholder (the author continues under a new id). 'wait': an earlier edit of this author is still missing.
 */
export const placeholderFor = (doc: Y.Doc, update: Uint8Array, sender: Sender): Placeholder | 'none' | 'wait' => {
  if (!atLeast(sender.role, 'editor')) return 'none';
  let ranges: readonly ClockRange[];
  try {
    ranges = clockRanges(update);
  } catch {
    return 'none';
  }
  if (ranges.some((r) => !sender.allowedClientIds.has(r.client))) return 'none';
  const open: ClockRange[] = [];
  for (const r of ranges) {
    const have = Y.getState(doc.store, r.client);
    if (r.from > have) return 'wait';
    const end = r.from + r.length;
    if (end > have) open.push({ client: r.client, from: have, length: end - have });
  }
  if (open.length === 0) return { clocks: [], update: makeFiller([]) };
  const filler = fillerFor(update);
  const scratch = cloneDoc(doc);
  try {
    Y.applyUpdate(scratch, filler);
  } catch {
    return { clocks: open, update: makeFiller(open) };
  }
  if ((scratch as unknown as Pending).store.pendingStructs !== null) return 'wait';
  const harmless = open.every((r) =>
    ((scratch.store.clients.get(r.client) ?? []) as readonly (Y.Item | Y.GC)[]).every((s) => s.id.clock + s.length <= r.from || !(s instanceof Y.Item) || (s.deleted && s.parentSub === null && s.content instanceof Y.ContentDeleted)),
  );
  return { clocks: open, update: harmless && scratch.share.size === doc.share.size ? filler : makeFiller(open) };
};

/** The answer this very update (same tab, same id) was given before, whatever happened since. */
export const earlierAnswer = async (q: Queryable, input: SubmitInput): Promise<SubmitResult | undefined> => {
  const key = { docId: input.docId, clientId: input.tabId, clientUpdateId: input.clientUpdateId };
  const hit = await q.query<{ seq: number }>("SELECT seq FROM doc_updates WHERE doc_id = $1 AND client_id = $2 AND client_update_id = $3 AND kind = 'client'", [key.docId, key.clientId, key.clientUpdateId]);
  if (hit.rows[0]) return { status: 'acked', seq: hit.rows[0].seq, duplicate: true };
  const refused = await findRejected(q, key);
  if (!refused) return undefined;
  const code = refused.code in ERROR_CODES ? (refused.code as ErrorCode) : 'INVALID_UPDATE';
  return { status: 'rejected', code, message: 'This update was rejected earlier', placeholder: refused.placeholder };
};
