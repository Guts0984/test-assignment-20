import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { fromPg, withTransaction, type Queryable } from '@docs/db/queryable';
import { enqueueOutbox } from '@docs/db/sql/outbox';
import { loadDocState } from '@docs/db/sql/doc-state';
import { movePage } from '@docs/db/sql/pages';
import { lockTeam, lockTeamOfPage } from '@docs/db/sql/teams';
import { atLeast, type Role } from '@docs/shared/access/roles';
import { FRAGMENT } from '@docs/shared/doc/schema';
import { readBlocks } from '@docs/shared/doc/model';
import { ok } from '@docs/shared/result/result';
import type { CreatePage, Page } from '@docs/shared/schemas/page';
import type { Clock } from '../../../common/clock';
import { fail, type Outcome } from '../../../common/errors';
import type { AuthUser } from '../../../common/request';
import * as repo from '../repo/pages.repo';

export type PagesConfig = { readonly trashRetentionDays: number };
export type PagesDeps = { readonly pool: Pool; readonly clock: Clock; readonly config: PagesConfig };

const DAY_MS = 86_400_000;

export const toPage = (r: repo.PageRow): Page => ({
  id: r.id,
  teamId: r.team_id,
  parentId: r.parent_id,
  ownerId: r.owner_id,
  title: r.title,
  position: r.position,
  directEditBanned: r.direct_edit_banned,
  aclVersion: r.acl_version,
  trashedAt: r.trashed_at ? r.trashed_at.toISOString() : null,
  role: (r.role ?? 'viewer') as Role,
});

const notFound = (): Outcome<never> => fail('NOT_FOUND', 'Page not found');

export type AccessedPage = { readonly row: repo.PageRow; readonly role: Role };

/**
 * The one place that decides whether a user may touch a page. A page the user cannot read at all is
 * reported as NOT_FOUND, never FORBIDDEN, so ids cannot be probed. FORBIDDEN means "you can see it,
 * but not do this". Trashed pages are invisible unless `allowTrashed` is set.
 */
export const requirePage = async (
  q: Queryable,
  pageId: string,
  user: { id: string },
  min: Role,
  opts: { allowTrashed?: boolean } = {},
): Promise<Outcome<AccessedPage>> => {
  const row = await repo.findPageWithRole(q, pageId, user.id);
  if (!row?.role || (row.trashed_at && !opts.allowTrashed)) return notFound();
  const role = row.role as Role;
  if (row.trashed_at && role !== 'owner') return notFound(); // trash is private to the page owner
  if (!atLeast(role, min)) return fail('FORBIDDEN', 'You do not have permission to do this on this page');
  return ok({ row, role });
};

/** The search index follows titles and text; the job is written in the same transaction as the change. */
const indexSoon = (tx: Queryable, docId: string, now: Date) =>
  enqueueOutbox(tx, { kind: 'search-index', dedupeKey: docId, payload: { docId }, runAfter: now, now });

export const createPagesService = (d: PagesDeps) => {
  const q = fromPg(d.pool);

  const create = async (user: AuthUser, teamId: string, input: CreatePage): Promise<Outcome<Page>> => {
    const parentId = input.parentId ?? null;
    return withTransaction(d.pool, async (tx): Promise<Outcome<Page>> => {
      await lockTeam(tx, teamId); // nor may a page appear for someone who is being removed, or under a page being trashed
      if (!(await repo.isTeamMember(tx, teamId, user.id))) return fail('NOT_FOUND', 'Team not found');
      const now = d.clock.now();
      if (parentId) {
        const parent = await requirePage(tx, parentId, user, 'editor');
        if (!parent.ok) return parent;
        if (parent.value.row.team_id !== teamId) return fail('PAGE_MOVE_CROSS_TEAM', 'The parent page belongs to another team');
      }
      const id = randomUUID();
      await repo.insertPage(tx, { id, teamId, parentId, ownerId: user.id, title: input.title, position: await repo.nextPosition(tx, teamId, parentId), now });
      if (parentId) await repo.copyShares(tx, parentId, id, now);
      await indexSoon(tx, id, now);
      const created = await repo.findPageWithRole(tx, id, user.id);
      return created ? ok(toPage(created)) : notFound();
    });
  };

  const list = async (user: AuthUser, teamId: string): Promise<Outcome<Page[]>> => {
    if (!(await repo.isTeamMember(q, teamId, user.id))) return fail('NOT_FOUND', 'Team not found');
    return ok((await repo.listVisiblePages(q, teamId, user.id)).map(toPage));
  };

  const get = async (user: AuthUser, pageId: string): Promise<Outcome<Page>> => {
    const r = await requirePage(q, pageId, user, 'viewer');
    return r.ok ? ok(toPage(r.value.row)) : r;
  };

  const update = async (user: AuthUser, pageId: string, patch: { title?: string | undefined; directEditBanned?: boolean | undefined }): Promise<Outcome<Page>> =>
    withTransaction(d.pool, async (tx): Promise<Outcome<Page>> => {
      const r = await requirePage(tx, pageId, user, patch.directEditBanned === undefined ? 'editor' : 'owner');
      if (!r.ok) return r;
      if (patch.title !== undefined) {
        await repo.updateTitle(tx, pageId, patch.title);
        await indexSoon(tx, pageId, d.clock.now());
      }
      if (patch.directEditBanned !== undefined) await repo.setDirectEditBan(tx, pageId, patch.directEditBanned);
      const row = await repo.findPageWithRole(tx, pageId, user.id);
      return row ? ok(toPage(row)) : notFound();
    });

  const move = async (user: AuthUser, pageId: string, input: { parentId: string | null; position: number }): Promise<Outcome<Page>> =>
    withTransaction(d.pool, async (tx): Promise<Outcome<Page>> => {
      await lockTeamOfPage(tx, pageId);
      const r = await requirePage(tx, pageId, user, 'owner');
      if (!r.ok) return r;
      if (input.parentId) {
        const parent = await requirePage(tx, input.parentId, user, 'editor');
        if (!parent.ok) return parent;
      }
      const moved = await movePage(tx, { pageId, newParentId: input.parentId, position: input.position });
      if (!moved.ok) {
        if (moved.reason === 'CYCLE') return fail('PAGE_MOVE_CYCLE', 'A page cannot be moved into itself or its own sub-pages');
        if (moved.reason === 'CROSS_TEAM') return fail('PAGE_MOVE_CROSS_TEAM', 'Pages cannot be moved to another team');
        return notFound();
      }
      const row = await repo.findPageWithRole(tx, pageId, user.id);
      return row ? ok(toPage(row)) : notFound();
    });

  const trash = async (user: AuthUser, pageId: string): Promise<Outcome<null>> =>
    withTransaction(d.pool, async (tx): Promise<Outcome<null>> => {
      await lockTeamOfPage(tx, pageId);
      const r = await requirePage(tx, pageId, user, 'owner');
      if (!r.ok) return r;
      await repo.trashSubtree(tx, r.value.row, d.clock.now());
      return ok(null);
    });

  const restore = async (user: AuthUser, pageId: string): Promise<Outcome<Page>> =>
    withTransaction(d.pool, async (tx): Promise<Outcome<Page>> => {
      await lockTeamOfPage(tx, pageId);
      const r = await requirePage(tx, pageId, user, 'owner', { allowTrashed: true });
      if (!r.ok) return r;
      const { row } = r.value;
      if (!row.trashed_at || row.trashed_root_id !== row.id) return notFound();
      if (d.clock.now().getTime() - row.trashed_at.getTime() > d.config.trashRetentionDays * DAY_MS) {
        return fail('RESTORE_EXPIRED', `Pages can only be restored within ${d.config.trashRetentionDays} days`);
      }
      await repo.restoreSubtree(tx, pageId);
      const back = await repo.findPageWithRole(tx, pageId, user.id);
      return back ? ok(toPage(back)) : notFound();
    });

  const listTrash = async (user: AuthUser, teamId: string): Promise<Outcome<Page[]>> => {
    if (!(await repo.isTeamMember(q, teamId, user.id))) return fail('NOT_FOUND', 'Team not found');
    return ok((await repo.listTrashedRoots(q, teamId, user.id)).map(toPage));
  };

  /** The current document as plain JSON (for readers without a socket, exports and tests). */
  const content = async (user: AuthUser, pageId: string): Promise<Outcome<{ pageId: string; headSeq: number; content: unknown[] }>> => {
    const r = await requirePage(q, pageId, user, 'viewer');
    if (!r.ok) return r;
    const { doc, headSeq } = await loadDocState(q, pageId);
    return ok({ pageId, headSeq, content: [...readBlocks(doc.getXmlFragment(FRAGMENT))] });
  };

  return { create, list, get, update, move, trash, restore, listTrash, content };
};

export type PagesService = ReturnType<typeof createPagesService>;
