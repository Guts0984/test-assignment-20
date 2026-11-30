import type { Pool } from 'pg';
import { fromPg } from '@docs/db/queryable';
import { setTestClock } from '@docs/db/sql/clock';
import { loadDocState } from '@docs/db/sql/doc-state';
import { fragmentOf } from '@docs/shared/doc/build';
import { readBlocks, type NodeModel } from '@docs/shared/doc/model';
import type { OffsetClock } from '../../../common/clock';

/** Only built when TEST_HOOKS=1; never part of a production configuration. */
export const createTestHooks = (d: { pool: Pool; clock: OffsetClock }) => {
  const q = fromPg(d.pool);
  return {
    /** Moves time for every api copy and the worker at once, through the shared test_clock row. */
    advance: async (ms: number): Promise<{ offsetMs: number }> => {
      const target = d.clock.offsetMs() + ms;
      await setTestClock(q, target);
      d.clock.set(target);
      return { offsetMs: target };
    },
    doc: async (docId: string): Promise<{ headSeq: number; blocks: readonly NodeModel[] }> => {
      const { doc, headSeq } = await loadDocState(q, docId);
      return { headSeq, blocks: readBlocks(fragmentOf(doc)) };
    },
  };
};

export type TestHooks = ReturnType<typeof createTestHooks>;
