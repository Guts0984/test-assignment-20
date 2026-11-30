import type { Pool } from 'pg';
import { fromPg } from '@docs/db/queryable';
import { searchPages, type SearchHit } from '@docs/db/sql/search';
import { ok } from '@docs/shared/result/result';
import { ipBucket } from '../../../common/client-ip';
import { fail, type Outcome } from '../../../common/errors';
import type { AuthUser } from '../../../common/request';
import type { Limiter } from '../../limits/limiter';
import { perWindow } from '../../limits/token-bucket';

export const createSearchService = (d: { pool: Pool; limiter: Limiter; perMin: number }) => {
  const q = fromPg(d.pool);
  /** The ACL filter is inside the query itself, so a page the caller cannot read can never be returned. */
  const search = async (user: AuthUser, input: { q: string; limit: number; offset: number }, ip: string): Promise<Outcome<readonly SearchHit[]>> => {
    const gate = await d.limiter.consume(`search:ip:${ipBucket(ip)}`, perWindow(d.perMin, 60));
    if (!gate.allowed) return fail('RATE_LIMITED', 'Too many searches, try again shortly', { retryAfterMs: gate.retryAfterMs });
    return ok(await searchPages(q, { userId: user.id, query: input.q, limit: input.limit, offset: input.offset }));
  };
  return { search };
};

export type SearchService = ReturnType<typeof createSearchService>;
