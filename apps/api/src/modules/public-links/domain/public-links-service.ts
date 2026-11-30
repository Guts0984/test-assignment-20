import type { Pool } from 'pg';
import { fromPg } from '@docs/db/queryable';
import { loadDocState } from '@docs/db/sql/doc-state';
import { FRAGMENT } from '@docs/shared/doc/schema';
import { readBlocks } from '@docs/shared/doc/model';
import { ok } from '@docs/shared/result/result';
import type { Clock } from '../../../common/clock';
import { fail, type Outcome } from '../../../common/errors';
import type { AuthUser } from '../../../common/request';
import { newOpaqueToken, sha256Hex } from '../../auth/domain/tokens';
import { requirePage } from '../../pages/domain/pages-service';

export type PublicLinksDeps = { readonly pool: Pool; readonly clock: Clock };

export const createPublicLinksService = (d: PublicLinksDeps) => {
  const q = fromPg(d.pool);

  /** The raw token is shown once; only its hash is stored. */
  const create = async (user: AuthUser, pageId: string): Promise<Outcome<{ token: string }>> => {
    const r = await requirePage(q, pageId, user, 'owner');
    if (!r.ok) return r;
    const t = newOpaqueToken();
    await q.query('INSERT INTO public_links (token_hash, page_id, created_by, created_at) VALUES ($1, $2, $3, $4)', [t.hash, pageId, user.id, d.clock.now()]);
    return ok({ token: t.token });
  };

  const revokeAll = async (user: AuthUser, pageId: string): Promise<Outcome<null>> => {
    const r = await requirePage(q, pageId, user, 'owner');
    if (!r.ok) return r;
    await q.query('UPDATE public_links SET revoked_at = $2 WHERE page_id = $1 AND revoked_at IS NULL', [pageId, d.clock.now()]);
    return ok(null);
  };

  /**
   * A token opens exactly the one page it was issued for, read-only. There is no way to name another
   * page, a child, a sibling or the page tree through it.
   */
  const read = async (token: string): Promise<Outcome<{ title: string; content: unknown[] }>> => {
    const row = (
      await q.query<{ page_id: string; title: string }>(
        `SELECT l.page_id, p.title FROM public_links l JOIN pages p ON p.id = l.page_id
          WHERE l.token_hash = $1 AND l.revoked_at IS NULL AND p.trashed_at IS NULL`,
        [sha256Hex(token)],
      )
    ).rows[0];
    if (!row) return fail('NOT_FOUND', 'This link is invalid or has been turned off');
    const { doc } = await loadDocState(q, row.page_id);
    return ok({ title: row.title, content: [...readBlocks(doc.getXmlFragment(FRAGMENT))] });
  };

  return { create, revokeAll, read };
};

export type PublicLinksService = ReturnType<typeof createPublicLinksService>;
