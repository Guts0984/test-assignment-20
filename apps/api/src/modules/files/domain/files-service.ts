import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { fromPg } from '@docs/db/queryable';
import { ok } from '@docs/shared/result/result';
import type { FileInfo, SignedLink } from '@docs/shared/schemas/delivery';
import { ipBucket } from '../../../common/client-ip';
import type { Clock } from '../../../common/clock';
import { fail, type Outcome } from '../../../common/errors';
import type { AuthUser } from '../../../common/request';
import type { Storage } from '../../../infra/storage';
import type { Limiter } from '../../limits/limiter';
import { perWindow } from '../../limits/token-bucket';
import { requirePage } from '../../pages/domain/pages-service';
import { sniffImage, type ImageMime } from './sniff';
import { signLink, verifyLink } from './signed-link';

export type FilesDeps = {
  readonly pool: Pool;
  readonly clock: Clock;
  readonly storage: Storage;
  readonly limiter: Limiter;
  readonly config: { readonly secret: string; readonly linkTtlSec: number; readonly maxBytes: number; readonly uploadPerMin: number };
};

export type Download = { readonly bytes: Uint8Array; readonly contentType: string; readonly filename: string; readonly inline: boolean };

export const createFilesService = (d: FilesDeps) => {
  const q = fromPg(d.pool);

  const issue = (kind: 'file' | 'export', id: string, userId: string): SignedLink => {
    const exp = d.clock.now().getTime() + d.config.linkTtlSec * 1000;
    return { url: `/api/${kind === 'file' ? 'files' : 'exports'}/signed/${signLink(d.config.secret, { kind, id, userId, expiresAtMs: exp })}`, expiresAt: new Date(exp).toISOString() };
  };

  const upload = async (user: AuthUser, pageId: string, declared: string | undefined, bytes: Uint8Array, ip: string): Promise<Outcome<FileInfo>> => {
    const gate = await d.limiter.consume(`upload:ip:${ipBucket(ip)}`, perWindow(d.config.uploadPerMin, 60));
    if (!gate.allowed) return fail('RATE_LIMITED', 'Too many uploads, try again shortly', { retryAfterMs: gate.retryAfterMs });
    const access = await requirePage(q, pageId, user, 'editor');
    if (!access.ok) return access;
    if (bytes.length === 0) return fail('VALIDATION_FAILED', 'The file is empty');
    if (bytes.length > d.config.maxBytes) return fail('PAYLOAD_TOO_LARGE', 'The file is too large');
    const mime: ImageMime | undefined = sniffImage(bytes);
    if (!mime || mime !== declared) return fail('UNSUPPORTED_MEDIA_TYPE', 'Only PNG, JPEG, GIF and WebP images are accepted');
    const id = randomUUID();
    const key = `files/${pageId}/${id}`;
    await d.storage.ensureBucket();
    await d.storage.put(key, bytes, mime);
    await q.query('INSERT INTO files (id, page_id, object_key, mime, size, uploaded_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)', [id, pageId, key, mime, bytes.length, user.id, d.clock.now()]);
    return ok({ id, mime, size: bytes.length });
  };

  const link = async (user: AuthUser, pageId: string, fileId: string): Promise<Outcome<SignedLink>> => {
    const access = await requirePage(q, pageId, user, 'viewer');
    if (!access.ok) return access;
    const exists = await q.query('SELECT 1 FROM files WHERE id = $1 AND page_id = $2', [fileId, pageId]);
    if (exists.rowCount === 0) return fail('NOT_FOUND', 'File not found');
    return ok(issue('file', fileId, user.id));
  };

  /** Serving repeats the access check: a link outlives a revoked share only until the user is checked here. */
  const serve = async (token: string): Promise<Outcome<Download>> => {
    const claims = verifyLink(d.config.secret, token, d.clock.now().getTime());
    if (claims?.kind !== 'file') return fail('NOT_FOUND', 'This link is invalid or has expired');
    const row = (await q.query<{ page_id: string; object_key: string; mime: string }>('SELECT page_id, object_key, mime FROM files WHERE id = $1', [claims.id])).rows[0];
    if (!row) return fail('NOT_FOUND', 'This link is invalid or has expired');
    const access = await requirePage(q, row.page_id, { id: claims.userId }, 'viewer');
    if (!access.ok) return fail('NOT_FOUND', 'This link is invalid or has expired');
    return ok({ bytes: await d.storage.get(row.object_key), contentType: row.mime, filename: claims.id, inline: true });
  };

  return { upload, link, serve, issue };
};

export type FilesService = ReturnType<typeof createFilesService>;
