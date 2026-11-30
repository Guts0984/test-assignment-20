import { z } from 'zod';
import { loadDocState } from '@docs/db/sql/doc-state';
import { upsertSearchDoc } from '@docs/db/sql/search';
import { fragmentOf } from '@docs/shared/doc/build';
import { plainText, readBlocks } from '@docs/shared/doc/model';
import { DONE, type Deps, type Handler } from '../types';

const payload = z.object({ docId: z.uuid() });

/** Rebuilds the searchable text of one page. Safe to run any number of times: an older run never overwrites a newer one. */
export const createSearchIndexHandler = (d: Deps): Handler => async (job) => {
  const { docId } = payload.parse(job.payload);
  const page = (await d.q.query<{ team_id: string; title: string }>('SELECT team_id, title FROM pages WHERE id = $1', [docId])).rows[0];
  if (!page) return DONE; // deleted meanwhile
  const { doc, headSeq } = await loadDocState(d.q, docId);
  const body = readBlocks(fragmentOf(doc)).map(plainText).join('\n');
  await upsertSearchDoc(d.q, { docId, teamId: page.team_id, title: page.title, bodyText: body, indexedSeq: headSeq });
  return DONE;
};
