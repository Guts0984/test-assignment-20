import * as Y from 'yjs';
import { z } from 'zod';
import { loadLogForAuthorship, loadOverrides } from '@docs/db/sql/collab';
import { loadDocState } from '@docs/db/sql/doc-state';
import { insertSnapshot } from '@docs/db/sql/log';
import { applyOverrides, indexLog, serializeIndex } from '@docs/shared/authorship/authorship';
import { DONE, type Deps, type Handler } from '../types';

const payload = z.object({ docId: z.uuid(), upToSeq: z.number().int().positive() });

/**
 * Folds the log up to `upToSeq` into one snapshot (state + authorship). The log itself is never touched,
 * and the snapshot is a single idempotent INSERT: a crash leaves either the whole snapshot or none, and
 * "snapshot + the updates after it" always equals replaying everything.
 */
export const createCompactionHandler = (d: Deps): Handler => async (job) => {
  const { docId, upToSeq } = payload.parse(job.payload);
  const { doc, headSeq } = await loadDocState(d.q, docId, upToSeq);
  if (headSeq === 0) return DONE;
  const log = await loadLogForAuthorship(d.q, docId, headSeq);
  const index = applyOverrides(
    indexLog(log.map((r) => ({ authorId: r.authorId, at: r.at.getTime(), update: r.payload }))),
    (await loadOverrides(d.q, docId, headSeq)).map((o) => ({ client: o.client, from: o.from, to: o.to, authorId: o.authorId, at: o.at })),
  );
  await insertSnapshot(d.q, { docId, upToSeq: headSeq, state: Y.encodeStateAsUpdate(doc), authorship: serializeIndex(index), now: d.clock.now() });
  return DONE;
};
