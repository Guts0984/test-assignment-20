import * as Y from 'yjs';
import { newDoc } from '@docs/shared/doc/build';
import type { Queryable } from '../queryable';
import { latestSnapshot, readLog } from './log';

export type LoadedDoc = { readonly doc: Y.Doc; readonly headSeq: number };

/**
 * Rebuilds a document: the newest snapshot at or below `upToSeq` plus the log after it.
 * Snapshot + tail always equals a full replay (compaction never rewrites the log).
 */
export const loadDocState = async (q: Queryable, docId: string, upToSeq = 2147483647): Promise<LoadedDoc> => {
  const doc = newDoc();
  const snap = await latestSnapshot(q, docId, upToSeq);
  let head = 0;
  if (snap) {
    Y.applyUpdate(doc, snap.state);
    head = snap.upToSeq;
  }
  for (const row of await readLog(q, docId, head, upToSeq)) {
    Y.applyUpdate(doc, row.payload);
    head = row.seq;
  }
  return { doc, headSeq: head };
};
