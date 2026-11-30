import { z } from 'zod';
import { loadDocState } from '@docs/db/sql/doc-state';
import { fragmentOf } from '@docs/shared/doc/build';
import { readBlocks, type NodeModel } from '@docs/shared/doc/model';
import { toHtml, toMarkdown } from '@docs/shared/export/render';
import { DONE, type Deps, type Handler } from '../types';
import { renderPdf } from './pdf';

const payload = z.object({ exportId: z.uuid() });
const GIVE_UP_AFTER = 3;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const imageIds = (n: NodeModel, out: Set<string>): void => {
  if (n.kind === 'text') return;
  if (n.type === 'image' && typeof n.attrs.fileId === 'string' && UUID.test(n.attrs.fileId)) out.add(n.attrs.fileId); // history may hold older, unvalidated values
  n.children.forEach((c) => imageIds(c, out));
};

/** Renders one export to the object store. Images come only from this page's own uploaded files, never from a URL. */
export const createExportHandler = (d: Deps): Handler => async (job) => {
  const { exportId } = payload.parse(job.payload);
  const row = (
    await d.q.query<{ page_id: string; format: 'md' | 'pdf'; state: string; title: string }>(
      'SELECT e.page_id, e.format, e.state, p.title FROM exports e JOIN pages p ON p.id = e.page_id WHERE e.id = $1',
      [exportId],
    )
  ).rows[0];
  if (!row || row.state === 'ready') return DONE;

  try {
    const { doc } = await loadDocState(d.q, row.page_id);
    const blocks = readBlocks(fragmentOf(doc));
    let bytes: Uint8Array;
    if (row.format === 'md') {
      bytes = new TextEncoder().encode(toMarkdown(row.title, blocks));
    } else {
      const ids = new Set<string>();
      blocks.forEach((b) => imageIds(b, ids));
      const images = new Map<string, string>();
      if (ids.size > 0) {
        const files = await d.q.query<{ id: string; object_key: string; mime: string }>('SELECT id, object_key, mime FROM files WHERE page_id = $1 AND id = ANY($2::uuid[])', [row.page_id, [...ids]]);
        for (const f of files.rows) images.set(f.id, `data:${f.mime};base64,${Buffer.from(await d.storage.get(f.object_key)).toString('base64')}`);
      }
      bytes = await renderPdf(toHtml(row.title, blocks, (id) => images.get(id)), d.config.pdf);
    }
    const key = `exports/${exportId}.${row.format}`;
    await d.storage.ensureBucket();
    await d.storage.put(key, bytes, row.format === 'md' ? 'text/markdown; charset=utf-8' : 'application/pdf');
    await d.q.query("UPDATE exports SET state = 'ready', file_key = $2, error = NULL WHERE id = $1", [exportId, key]);
    return DONE;
  } catch (e) {
    if (job.attempts >= GIVE_UP_AFTER) await d.q.query("UPDATE exports SET state = 'failed', error = $2 WHERE id = $1", [exportId, 'The export could not be produced']);
    throw e;
  }
};
