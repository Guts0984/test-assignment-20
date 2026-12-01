import type { Pool } from 'pg';
import { fromPg } from '@docs/db/queryable';
import { setTestClock } from '@docs/db/sql/clock';
import { loadDocState } from '@docs/db/sql/doc-state';
import { fragmentOf } from '@docs/shared/doc/build';
import { readBlocks, type NodeModel } from '@docs/shared/doc/model';
import { ok } from '@docs/shared/result/result';
import type { OffsetClock } from '../../../common/clock';
import { fail, type Outcome } from '../../../common/errors';

/** Only built when TEST_HOOKS=1; never part of a production configuration. */
export const createTestHooks = (d: { pool: Pool }) => {
  const q = fromPg(d.pool);
  return {
    /** `xml` is exactly what a client's `__testHooks.docJSON()` returns, so tests compare the same normalised form. */
    doc: async (docId: string): Promise<{ headSeq: number; blocks: readonly NodeModel[]; xml: string }> => {
      const { doc, headSeq } = await loadDocState(q, docId);
      return { headSeq, blocks: readBlocks(fragmentOf(doc)), xml: fragmentOf(doc).toJSON() };
    },
    /** What the newest confirmation mail to this address carries: tests prove an address without a mailbox. */
    verificationToken: async (email: string): Promise<Outcome<{ token: string }>> => {
      const row = (
        await q.query<{ token: string }>(
          "SELECT payload->>'token' AS token FROM outbox WHERE kind = 'verify-email' AND payload->>'email' = $1 AND payload->>'token' IS NOT NULL ORDER BY id DESC LIMIT 1",
          [email],
        )
      ).rows[0];
      return row ? ok({ token: row.token }) : fail('NOT_FOUND', 'No confirmation mail is queued for this address');
    },
  };
};

export type TestHooks = ReturnType<typeof createTestHooks>;

export const createTestClock = (d: { pool: Pool; clock: OffsetClock }) => {
  const q = fromPg(d.pool);
  return {
    /** Moves time for every api copy and the worker at once, through the shared test_clock row. */
    advance: async (ms: number): Promise<{ offsetMs: number }> => {
      const target = d.clock.offsetMs() + ms;
      await setTestClock(q, target);
      d.clock.set(target);
      return { offsetMs: target };
    },
  };
};

export type TestClock = ReturnType<typeof createTestClock>;
