import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { fromPg, withTransaction } from '@docs/db/queryable';
import { enqueueOutbox } from '@docs/db/sql/outbox';
import { ok } from '@docs/shared/result/result';
import type { ExportInfo } from '@docs/shared/schemas/delivery';
import { ipBucket } from '../../../common/client-ip';
import type { Clock } from '../../../common/clock';
import { fail, type Outcome } from '../../../common/errors';
import type { AuthUser } from '../../../common/request';
import type { Storage } from '../../../infra/storage';
import type { Limiter } from '../../limits/limiter';
import { perWindow } from '../../limits/token-bucket';
import type { Download } from '../../files/domain/files-service';
import { verifyLink } from '../../files/domain/signed-link';
import { requirePage } from '../../pages/domain/pages-service';

type Row = { id: string; page_id: string; requested_by: string; format: 'md' | 'pdf'; state: 'pending' | 'ready' | 'failed'; file_key: string | null; title: string };

export type ExportDeps = {
  readonly pool: Pool;
  readonly clock: Clock;
  readonly storage: Storage;
  readonly limiter: Limiter;
  readonly issue: (kind: 'export', id: string, userId: string) => { url: string; expiresAt: string };
  readonly config: { readonly secret: string; readonly exportsPerHour: number };
};

export const createExportService = (d: ExportDeps) => {
  const q = fromPg(d.pool);
  const view = (r: Row, userId: string): ExportInfo => ({
    id: r.id, pageId: r.page_id, format: r.format, state: r.state, link: r.state === 'ready' ? d.issue('export', r.id, userId) : null,
  });
  const find = async (id: string): Promise<Row | undefined> =>
    (await q.query<Row>('SELECT e.id, e.page_id, e.requested_by, e.format, e.state, e.file_key, p.title FROM exports e JOIN pages p ON p.id = e.page_id WHERE e.id = $1', [id])).rows[0];

  const create = async (user: AuthUser, pageId: string, format: 'md' | 'pdf', ip: string): Promise<Outcome<ExportInfo>> => {
    const gate = await d.limiter.consume(`export:ip:${ipBucket(ip)}`, perWindow(d.config.exportsPerHour, 3600));
    if (!gate.allowed) return fail('RATE_LIMITED', 'Too many exports, try again later', { retryAfterMs: gate.retryAfterMs });
    return withTransaction(d.pool, async (tx): Promise<Outcome<ExportInfo>> => {
      const access = await requirePage(tx, pageId, user, 'viewer');
      if (!access.ok) return access;
      const id = randomUUID();
      const now = d.clock.now();
      await tx.query("INSERT INTO exports (id, page_id, requested_by, format, state, created_at) VALUES ($1, $2, $3, $4, 'pending', $5)", [id, pageId, user.id, format, now]);
      await enqueueOutbox(tx, { kind: 'export', dedupeKey: id, payload: { exportId: id }, runAfter: now, now });
      return ok({ id, pageId, format, state: 'pending', link: null });
    });
  };

  const get = async (user: AuthUser, pageId: string, exportId: string): Promise<Outcome<ExportInfo>> => {
    const access = await requirePage(q, pageId, user, 'viewer');
    if (!access.ok) return access;
    const row = await find(exportId);
    if (!row || row.page_id !== pageId || row.requested_by !== user.id) return fail('NOT_FOUND', 'Export not found');
    return ok(view(row, user.id));
  };

  const serve = async (token: string): Promise<Outcome<Download>> => {
    const claims = verifyLink(d.config.secret, token, d.clock.now().getTime());
    const gone = () => fail('NOT_FOUND', 'This link is invalid or has expired');
    if (claims?.kind !== 'export') return gone();
    const row = await find(claims.id);
    if (!row || row.state !== 'ready' || !row.file_key || row.requested_by !== claims.userId) return gone();
    if (!(await requirePage(q, row.page_id, { id: claims.userId }, 'viewer')).ok) return gone();
    const safe = row.title.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 60) || 'page';
    return ok({ bytes: await d.storage.get(row.file_key), contentType: row.format === 'md' ? 'text/markdown; charset=utf-8' : 'application/pdf', filename: `${safe}.${row.format}`, inline: false });
  };

  return { create, get, serve };
};

export type ExportService = ReturnType<typeof createExportService>;
