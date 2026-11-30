import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import * as Y from 'yjs';
import { appendBlock, block, mustCapture, newDoc, requireBlock, requireText } from '@docs/shared/doc/build';
import { MARK_INSERT } from '@docs/shared/doc/schema';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { waitFor } from '@docs/testkit/wait';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { joinTeam, makeWorld, registerUser, type TestUser, type World } from '../attacker/fx';
import { openDoc, type OpenDoc } from '../attacker/raw';
import { startStack, type Stack } from '../attacker/stack';

let ctx: WorkerContext;
let stack: Stack;
let pool: pg.Pool;

beforeAll(async () => {
  ctx = await createWorkerContext();
  stack = await startStack(ctx, { apis: 3 });
  pool = new pg.Pool({ connectionString: ctx.databaseUrl, max: 4 });
}, 60_000);
afterAll(async () => {
  await stack.close();
  await pool.end();
  await deletePrefix(ctx.redisUrl, ctx.redisPrefix);
});

const check = (what: string, ack: { status: string; code?: string }, code: string): void => {
  if (ack.status !== 'rejected' || ack.code !== code) throw new Error(`${what}: expected rejected/${code}, got ${JSON.stringify(ack)}`);
};

const clientRows = async (docId: string): Promise<number> => (await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM doc_updates WHERE doc_id = $1 AND kind = 'client'", [docId])).rows[0]?.n ?? 0;

type Setup = { w: World; editor: TestUser; commenter: TestUser; owner: OpenDoc; editorDoc: OpenDoc; commenterDoc: OpenDoc; watchers: OpenDoc[]; sid: string };

/** A document with a free block, a protected block, a permitted editor, and observers on every copy. */
const setup = async (opts: { banned?: boolean } = {}): Promise<Setup> => {
  const base = stack.api(0).baseUrl;
  const w = await makeWorld(base);
  const [editor, commenter] = await Promise.all([registerUser(base, { name: 'Editor' }), registerUser(base, { name: 'Commenter' })]);
  for (const [u, role] of [[editor, 'editor'], [commenter, 'commenter']] as const) {
    await joinTeam(pool as never, w.owner, w.teamId, u);
    await w.owner.client.put(`/api/pages/${w.pageId}/shares/${u.id}`, { role });
  }
  const owner = await openDoc(stack.api(0).baseUrl, w.owner.token, w.pageId);
  await owner.edit(() => {
    appendBlock(owner.doc, block('free', 'free text'));
    appendBlock(owner.doc, block('locked', 'protected text'));
  });
  const sid = randomUUID();
  await pool.query('INSERT INTO protected_sections (id, doc_id, created_by, from_seq, created_at) VALUES ($1, $2, $3, 1, now())', [sid, w.pageId, w.owner.id]);
  await owner.edit(() => requireBlock(owner.doc, 'locked').setAttribute('sid', sid));
  if (opts.banned) await w.owner.client.patch(`/api/pages/${w.pageId}`, { directEditBanned: true });
  const editorDoc = await openDoc(stack.api(1).baseUrl, editor.token, w.pageId);
  const commenterDoc = await openDoc(stack.api(2).baseUrl, commenter.token, w.pageId);
  const watchers = await Promise.all(stack.apis.map((a) => openDoc(a.baseUrl, w.owner.token, w.pageId)));
  return { w, editor, commenter, owner, editorDoc, commenterDoc, watchers, sid };
};

const seen = (s: Setup): string[] => s.watchers.map((x) => JSON.stringify(x.doc.getXmlFragment('default').toJSON()));
const noContentArrived = (s: Setup, since: number): boolean => s.watchers.every((x) => x.received.filter((m) => m.kind === 'client' && m.seq > since).length === 0);
const close = (s: Setup): void => [s.owner, s.editorDoc, s.commenterDoc, ...s.watchers].forEach((d) => d.close());

describe('invariant 5: the server lets through only what is allowed', () => {
  it('hand-built updates are rejected whole, stored nowhere, and reach no client on any copy', async () => {
    for (let iteration = 0; iteration < Math.max(1, ctx.stressIterations); iteration++) {
      const s = await setup();
      await waitFor(() => s.watchers.every((x) => x.doc.getXmlFragment('default').length === 2) || undefined, { what: 'watchers caught up' });
      const rowsBefore = await clientRows(s.w.pageId);
      const headBefore = (await pool.query<{ n: number }>('SELECT max(seq)::int AS n FROM doc_updates WHERE doc_id = $1', [s.w.pageId])).rows[0]?.n ?? 0;
      const snapshotBefore = seen(s);

      // (a) the permitted-editor-but-not-here case: text inside the protected block
      const inProtected = await s.editorDoc.edit(() => requireText(s.editorDoc.doc, 'locked').insert(3, 'HACK'));
      check('inProtected', inProtected.ack, 'SECTION_PROTECTED');

      // (b) a commenter writes into an unprotected block
      const byCommenter = await s.commenterDoc.edit(() => requireText(s.commenterDoc.doc, 'free').insert(0, 'COMMENTER '));
      check('byCommenter', byCommenter.ack, 'ROLE_FORBIDDEN');

      // (c) one update that touches allowed AND protected text is rejected as a whole
      const mixed = await s.editorDoc.edit(() => {
        requireText(s.editorDoc.doc, 'free').insert(0, 'ALLOWED ');
        requireText(s.editorDoc.doc, 'locked').insert(0, 'FORBIDDEN ');
      });
      check('mixed', mixed.ack, 'SECTION_PROTECTED');

      // (d) unprotecting someone else's section
      const unprotect = await s.editorDoc.edit(() => requireBlock(s.editorDoc.doc, 'locked').removeAttribute('sid'));
      check('unprotect', unprotect.ack, 'SECTION_PROTECTED');

      // (e) deleting the protected block
      const removal = await s.editorDoc.edit(() => {
        const f = s.editorDoc.doc.getXmlFragment('default');
        f.delete(f.toArray().indexOf(requireBlock(s.editorDoc.doc, 'locked')), 1);
      });
      check('removal', removal.ack, 'SECTION_PROTECTED');

      // (f) claiming to be the owner: content written under the owner's Yjs client id
      const forged = newDoc();
      Y.applyUpdate(forged, Y.encodeStateAsUpdate(s.owner.doc));
      forged.clientID = s.owner.joined.yjsClientId;
      const forgedUpdate = mustCapture(forged, () => requireText(forged, 'free').insert(0, 'AS-OWNER '));
      check('forgedUpdate', await s.editorDoc.sendRaw(forgedUpdate), 'CLIENT_ID_FORBIDDEN');

      // (g) bytes that are not an update at all, and an update that writes outside the document body
      expect((await s.editorDoc.sendRaw(new Uint8Array([1, 2, 3, 4, 5, 250]))).status).toBe('rejected');
      const outside = mustCapture(s.editorDoc.doc, () => s.editorDoc.doc.getMap('evil').set('k', 'v'));
      check('outside', await s.editorDoc.sendRaw(outside), 'FOREIGN_ROOT');

      // (h) a script link and an unknown node smuggled in as formatting / structure
      const fresh = await openDoc(stack.api(2).baseUrl, s.editor.token, s.w.pageId); // a client whose text matches the server's
      const link = await fresh.edit(() => requireText(fresh.doc, 'free').format(0, 3, { link: { href: 'javascript:alert(1)' } }));
      check('link', link.ack, 'INVALID_DOCUMENT_SHAPE');
      fresh.close();

      // Nothing was stored, nothing reached a client on any copy, nothing changed anywhere.
      await new Promise((r) => setTimeout(r, 400)); // the only wait: giving a wrongly broadcast update time to show up
      expect(await clientRows(s.w.pageId)).toBe(rowsBefore);
      expect(noContentArrived(s, headBefore)).toBe(true);
      expect(seen(s)).toEqual(snapshotBefore);
      expect(JSON.stringify(s.owner.doc.getXmlFragment('default').toJSON())).not.toMatch(/HACK|COMMENTER|ALLOWED|FORBIDDEN|AS-OWNER|javascript/);

      // And the attacker is not locked out of what they may do.
      expect((await s.editorDoc.edit(() => requireText(s.editorDoc.doc, 'free').insert(0, 'legit '))).ack.status).toBe('acked');
      close(s);
    }
  }, 120_000);

  it('under the direct-edit ban only suggestions get through', async () => {
    const s = await setup({ banned: true });
    await waitFor(() => s.watchers.every((x) => x.doc.getXmlFragment('default').length === 2) || undefined, { what: 'watchers caught up' });
    const before = await clientRows(s.w.pageId);
    check('banned delete', (await s.editorDoc.edit(() => requireText(s.editorDoc.doc, 'free').delete(0, 4))).ack, 'DIRECT_EDIT_BANNED');
    check('banned insert', (await s.editorDoc.edit(() => requireText(s.editorDoc.doc, 'free').insert(0, 'direct '))).ack, 'DIRECT_EDIT_BANNED');
    const asOther = await s.editorDoc.edit(() => requireText(s.editorDoc.doc, 'free').insert(9, ' x', { [MARK_INSERT]: { sid: randomUUID(), author: s.owner.joined.yjsClientId.toString() } }));
    check('asOther', asOther.ack, 'SUGGESTION_AUTHOR_FORGED');
    expect(await clientRows(s.w.pageId)).toBe(before);
    const suggestion = await s.editorDoc.edit(() => requireText(s.editorDoc.doc, 'free').insert(9, ' maybe', { [MARK_INSERT]: { sid: randomUUID(), author: s.editor.id } }));
    expect(suggestion.ack.status).toBe('acked');
    expect(await clientRows(s.w.pageId)).toBe(before + 1);
    close(s);
  }, 60_000);
});
