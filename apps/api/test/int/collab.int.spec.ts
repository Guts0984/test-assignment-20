import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAnchor } from '@docs/shared/anchors/anchors';
import { appendBlock, block, requireText } from '@docs/shared/doc/build';
import { plainText } from '@docs/shared/doc/model';
import { MARK_INSERT } from '@docs/shared/doc/schema';
import { errorResponseSchema } from '@docs/shared/errors/error-response';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { waitFor } from '@docs/testkit/wait';
import { startApi, type RunningApi } from '../attacker/app';
import { createClient } from '../attacker/client';
import { joinTeam, makeWorld, registerUser, type TestUser, type World } from '../attacker/fx';
import { openDoc, type OpenDoc } from '../attacker/raw';

let ctx: WorkerContext;
let a: RunningApi;
let b: RunningApi;

beforeAll(async () => {
  ctx = await createWorkerContext();
  a = await startApi(ctx);
  b = await startApi(ctx);
});
afterAll(async () => {
  await Promise.all([a.close(), b.close()]);
  await deletePrefix(ctx.redisUrl, ctx.redisPrefix);
});

const pool = () => a.core.pool as unknown as Parameters<typeof joinTeam>[0];
const fail = (res: { status: number; body: unknown }, status: number, code: string) => {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(errorResponseSchema.parse(res.body).error.code).toBe(code);
};
const mate = async (w: World, role: string, name = role): Promise<TestUser> => {
  const u = await registerUser(a.baseUrl, { name });
  await joinTeam(pool(), w.owner, w.teamId, u);
  await w.owner.client.put(`/api/pages/${w.pageId}/shares/${u.id}`, { role });
  return u;
};
/** The same user talking to copy B, so commands have to travel to the owner on copy A. */
const onB = (u: TestUser) => createClient(b.baseUrl, { token: u.token });

/** A page with a paragraph "hello world" and a second one, owner connected on copy A (which therefore owns it). */
const doc = async (): Promise<{ w: World; owner: OpenDoc }> => {
  const w = await makeWorld(a.baseUrl);
  const owner = await openDoc(a.baseUrl, w.owner.token, w.pageId);
  await owner.edit(() => {
    appendBlock(owner.doc, block('b1', 'hello world'));
    appendBlock(owner.doc, block('b2', 'second block'));
  });
  return { w, owner };
};
const content = async (w: World): Promise<string> => {
  const r = await w.owner.client.get<{ content: Parameters<typeof plainText>[0][] }>(`/api/pages/${w.pageId}/content`);
  return r.body.content.map(plainText).join('|');
};
describe('protected sections', () => {
  it('the owner protects a block; others (except the allowed ones) can no longer change it', async () => {
    const { w, owner } = await doc();
    const stranger = await mate(w, 'editor', 'Stranger');
    const trusted = await mate(w, 'editor', 'Trusted');
    const made = await onB(w.owner).post<{ sectionId: string }>(`/api/pages/${w.pageId}/protections`, { blockIds: ['b2'], allowedUserIds: [trusted.id] });
    expect(made.status).toBe(201);
    await waitFor(() => (owner.doc.getXmlFragment('default').toJSON().includes('sid') ? true : undefined), { what: 'the section marker reaching the owner’s client' });

    const s = await openDoc(b.baseUrl, stranger.token, w.pageId);
    const t = await openDoc(b.baseUrl, trusted.token, w.pageId);
    expect((await s.edit(() => requireText(s.doc, 'b2').insert(0, 'hack '))).ack).toMatchObject({ status: 'rejected', code: 'SECTION_PROTECTED' });
    expect((await s.edit(() => requireText(s.doc, 'b1').insert(0, 'fine '))).ack.status).toBe('acked');
    expect((await t.edit(() => requireText(t.doc, 'b2').insert(0, 'ok '))).ack.status).toBe('acked');
    const list = await stranger.client.get<{ id: string; editors: string[] }[]>(`/api/pages/${w.pageId}/protections`);
    expect(list.body).toMatchObject([{ id: made.body.sectionId, editors: [trusted.id] }]);

    expect((await w.owner.client.del(`/api/pages/${w.pageId}/protections/${made.body.sectionId}`)).status).toBe(204);
    await waitFor(() => (s.doc.getXmlFragment('default').toJSON().includes('sid') ? undefined : true), { what: 'the marker disappearing' });
    expect((await s.edit(() => requireText(s.doc, 'b2').insert(0, 'now allowed '))).ack.status).toBe('acked');
    [owner, s, t].forEach((x) => x.close());
  });

  it('only the owner protects, only existing blocks, and only editors can be allowed in', async () => {
    const { w, owner } = await doc();
    const ed = await mate(w, 'editor');
    const viewer = await mate(w, 'viewer');
    fail(await ed.client.post(`/api/pages/${w.pageId}/protections`, { blockIds: ['b1'], allowedUserIds: [] }), 403, 'FORBIDDEN');
    fail(await w.owner.client.post(`/api/pages/${w.pageId}/protections`, { blockIds: ['nope'], allowedUserIds: [] }), 404, 'NOT_FOUND');
    fail(await w.owner.client.post(`/api/pages/${w.pageId}/protections`, { blockIds: ['b1'], allowedUserIds: [viewer.id] }), 400, 'SHARE_TARGET_NOT_MEMBER');
    expect((await w.owner.client.post(`/api/pages/${w.pageId}/protections`, { blockIds: ['b1'], allowedUserIds: [] })).status).toBe(201);
    fail(await w.owner.client.post(`/api/pages/${w.pageId}/protections`, { blockIds: ['b1'], allowedUserIds: [] }), 409, 'CONFLICT');
    owner.close();
  });
});

describe('suggestions', () => {
  const suggest = async (w: World, ed: TestUser, copy: RunningApi, text = ' maybe') => {
    const d = await openDoc(copy.baseUrl, ed.token, w.pageId);
    const sid = randomUUID();
    const r = await d.edit(() => requireText(d.doc, 'b1').insert(11, text, { [MARK_INSERT]: { sid, author: ed.id } }));
    expect(r.ack.status).toBe('acked');
    return { d, sid };
  };

  it('accepting turns the suggestion into plain text for everyone and keeps the suggester as the author', async () => {
    const { w, owner } = await doc();
    const ed = await mate(w, 'editor', 'Suggester');
    const bob = await mate(w, 'editor', 'Bob');
    await w.owner.client.patch(`/api/pages/${w.pageId}`, { directEditBanned: true });
    const { d, sid } = await suggest(w, ed, b);
    // bob edits the text inside the suggestion (allowed even under the ban: it belongs to the suggestion)
    const bobDoc = await openDoc(b.baseUrl, bob.token, w.pageId);
    await waitFor(() => (JSON.stringify(bobDoc.doc.getXmlFragment('default').toJSON()).includes('maybe') ? true : undefined), { what: 'bob seeing the suggestion' });
    expect((await bobDoc.editUntilAnswered(() => requireText(bobDoc.doc, 'b1').insert(13, 'ZZ', { [MARK_INSERT]: { sid, author: ed.id } }))).status).toBe('acked');

    const list = await w.owner.client.get<{ id: string; state: string; authorName: string }[]>(`/api/pages/${w.pageId}/suggestions?state=open`);
    expect(list.body).toMatchObject([{ id: sid, state: 'open', authorName: 'Suggester' }]);

    const decided = await onB(w.owner).post<{ state: string }>(`/api/pages/${w.pageId}/suggestions/${sid}/decision`, { decision: 'accept' });
    expect(decided.body.state).toBe('accepted');
    expect(await content(w)).toBe('hello world mZZaybe|second block');
    const json = JSON.stringify((await w.owner.client.get(`/api/pages/${w.pageId}/content`)).body);
    expect(json).not.toContain('suggestionInsert');

    const runs = await w.owner.client.get<{ text: string; authorName: string | null }[]>(`/api/pages/${w.pageId}/authorship`);
    const by = (n: string) => runs.body.filter((r) => r.authorName === n).map((r) => r.text).join('');
    expect(by('Suggester')).toBe(' mZZaybe'); // including the two characters Bob typed inside the suggestion
    expect(by('Bob')).toBe('');
    await waitFor(() => (d.doc.getXmlFragment('default').toJSON().includes('suggestionInsert') ? undefined : true), { what: 'the other clients seeing plain text' });
    [owner, d, bobDoc].forEach((x) => x.close());
  });

  it('rejecting removes the proposed text and keeps the original', async () => {
    const { w, owner } = await doc();
    const ed = await mate(w, 'editor');
    const { d, sid } = await suggest(w, ed, a);
    expect((await w.owner.client.post(`/api/pages/${w.pageId}/suggestions/${sid}/decision`, { decision: 'reject' })).status).toBe(200);
    expect(await content(w)).toBe('hello world|second block');
    [owner, d].forEach((x) => x.close());
  });

  it('of 12 simultaneous accepts and rejects across both copies exactly one wins, and the others are told the winning state', async () => {
    for (let i = 0; i < ctx.stressIterations; i++) {
      const { w, owner } = await doc();
      const ed = await mate(w, 'editor');
      const { d, sid } = await suggest(w, ed, b);
      const results = await Promise.all(
        Array.from({ length: 12 }, (_, n) => (n % 3 === 0 ? onB(w.owner) : w.owner.client).request('POST', `/api/pages/${w.pageId}/suggestions/${sid}/decision`, { body: { decision: n % 2 ? 'accept' : 'reject' } })),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      const final = (await a.core.pool.query<{ state: string }>('SELECT state FROM suggestions WHERE id = $1', [sid])).rows[0]?.state;
      for (const r of results.filter((x) => x.status !== 200)) {
        fail(r, 409, 'SUGGESTION_ALREADY_DECIDED');
        expect((r.body as { error: { details: { message: string }[] } }).error.details[0]?.message).toBe(final);
      }
      const decidedRows = await a.core.pool.query("SELECT 1 FROM doc_updates WHERE doc_id = $1 AND kind = 'server'", [w.pageId]);
      expect(decidedRows.rowCount).toBeLessThanOrEqual(1);
      [owner, d].forEach((x) => x.close());
    }
  });

  it('a decided suggestion cannot be brought back by re-sending text under its id, by anyone', async () => {
    const { w, owner } = await doc();
    const ed = await mate(w, 'editor');
    const { d, sid } = await suggest(w, ed, a);
    expect((await w.owner.client.post(`/api/pages/${w.pageId}/suggestions/${sid}/decision`, { decision: 'accept' })).status).toBe(200);
    await waitFor(() => (JSON.stringify(d.doc.getXmlFragment('default').toJSON()).includes('suggestionInsert') ? undefined : true), { what: 'the editor seeing the decision' });
    const again = await d.edit(() => requireText(d.doc, 'b1').insert(0, 'RE-OPENED', { [MARK_INSERT]: { sid, author: ed.id } }));
    expect(again.ack).toMatchObject({ status: 'rejected', code: 'SUGGESTION_ALREADY_DECIDED' });
    expect(await content(w)).not.toContain('RE-OPENED');
    [owner, d].forEach((x) => x.close());
  });

  it('viewers and commenters cannot decide; an unknown suggestion is a 404', async () => {
    const { w, owner } = await doc();
    const ed = await mate(w, 'editor');
    const com = await mate(w, 'commenter');
    const { d, sid } = await suggest(w, ed, a);
    fail(await com.client.post(`/api/pages/${w.pageId}/suggestions/${sid}/decision`, { decision: 'accept' }), 403, 'FORBIDDEN');
    fail(await w.owner.client.post(`/api/pages/${w.pageId}/suggestions/${randomUUID()}/decision`, { decision: 'accept' }), 404, 'NOT_FOUND');
    fail(await w.owner.client.post(`/api/pages/${w.pageId}/suggestions/${sid}/decision`, { decision: 'maybe' }), 400, 'VALIDATION_FAILED');
    [owner, d].forEach((x) => x.close());
  });
});

describe('comments', () => {
  const anchorOf = (d: OpenDoc, from: number, to: number) => {
    const r = createAnchor(requireText(d.doc, 'b1'), from, to);
    if (!r.ok) throw new Error('anchor');
    return { start: Buffer.from(r.value.start).toString('base64'), end: Buffer.from(r.value.end).toString('base64') };
  };

  it('a thread follows its text, takes replies, can be resolved and reopened, and turns detached when the text is deleted', async () => {
    const { w, owner } = await doc();
    const com = await mate(w, 'commenter', 'Commenter');
    const created = await com.client.post<{ id: string; state: string; comments: unknown[] }>(`/api/pages/${w.pageId}/comments`, { anchor: anchorOf(owner, 6, 11), quote: 'world', body: 'what does this mean?' });
    expect([created.status, created.body.state, created.body.comments.length]).toEqual([201, 'open', 1]);
    const tid = created.body.id;

    expect((await w.owner.client.post(`/api/pages/${w.pageId}/comments/${tid}/replies`, { body: 'it means the planet' })).status).toBe(201);
    expect((await com.client.post(`/api/pages/${w.pageId}/comments/${tid}/resolve`)).status).toBe(204);
    fail(await com.client.post(`/api/pages/${w.pageId}/comments/${tid}/resolve`), 409, 'CONFLICT');
    expect((await com.client.post(`/api/pages/${w.pageId}/comments/${tid}/reopen`)).status).toBe(204);

    await owner.edit(() => requireText(owner.doc, 'b1').insert(0, 'PREFIX ')); // text before moves the anchor, never detaches it
    await owner.edit(() => requireText(owner.doc, 'b1').delete(13, 3)); // part of the fragment
    const still = await w.owner.client.get<{ id: string; state: string }[]>(`/api/pages/${w.pageId}/comments`);
    expect(still.body.find((t) => t.id === tid)?.state).toBe('open');

    await owner.edit(() => requireText(owner.doc, 'b1').delete(13, 2)); // the rest of it
    const gone = await waitFor(async () => {
      const r = await w.owner.client.get<{ id: string; state: string; comments: unknown[] }[]>(`/api/pages/${w.pageId}/comments`);
      return r.body.find((t) => t.id === tid && t.state === 'detached');
    }, { what: 'the thread becoming detached' });
    expect(gone.comments).toHaveLength(2); // a detached thread is kept, with all its comments
    owner.close();
  });

  it('only people who can comment may comment, and anchors must point at real text', async () => {
    const { w, owner } = await doc();
    const viewer = await mate(w, 'viewer');
    const com = await mate(w, 'commenter');
    const anchor = anchorOf(owner, 0, 5);
    fail(await viewer.client.post(`/api/pages/${w.pageId}/comments`, { anchor, quote: 'hello', body: 'hi' }), 403, 'FORBIDDEN');
    fail(await com.client.post(`/api/pages/${w.pageId}/comments`, { anchor: { start: 'AAAA', end: 'BBBB' }, quote: 'x', body: 'hi' }), 400, 'VALIDATION_FAILED');
    fail(await com.client.post(`/api/pages/${w.pageId}/comments`, { anchor, quote: 'hello', body: '   ' }), 400, 'VALIDATION_FAILED');
    fail(await com.client.post(`/api/pages/${w.pageId}/comments`, { anchor, quote: 'hello', body: 'hi', authorId: randomUUID() }), 400, 'VALIDATION_FAILED');
    const outsider = await registerUser(a.baseUrl);
    fail(await outsider.client.get(`/api/pages/${w.pageId}/comments`), 404, 'NOT_FOUND');
    expect((await viewer.client.get(`/api/pages/${w.pageId}/comments`)).status).toBe(200);
    owner.close();
  });

  it('a mention in a comment queues one notification job, and only for people who can read the page', async () => {
    const { w, owner } = await doc();
    const com = await mate(w, 'commenter');
    const insider = await mate(w, 'viewer');
    const outsider = await registerUser(a.baseUrl);
    const body = `ping @{${insider.id}} and @{${outsider.id}} and again @{${insider.id}}`;
    await com.client.post(`/api/pages/${w.pageId}/comments`, { anchor: anchorOf(owner, 0, 5), quote: 'hello', body });
    const jobs = await a.core.pool.query<{ payload: { recipients: string[] }; wait: number }>("SELECT payload, round(extract(epoch FROM run_after - created_at) * 1000)::int AS wait FROM outbox WHERE kind = 'comment-notify' AND payload->>'docId' = $1", [w.pageId]);
    expect(jobs.rows).toHaveLength(1);
    expect(jobs.rows[0]?.payload.recipients).toEqual([insider.id]);
    expect(jobs.rows[0]?.wait).toBe(a.core.env.MENTION_DELAY_MS);
    owner.close();
  });
});

describe('versions, history and restore', () => {
  it('shows who changed what between two versions and who wrote each part of the text', async () => {
    const { w, owner } = await doc();
    const ed = await mate(w, 'editor', 'Eddie');
    const v1 = await w.owner.client.post<{ id: string }>(`/api/pages/${w.pageId}/versions`, { label: 'first' });
    const e = await openDoc(b.baseUrl, ed.token, w.pageId);
    await e.edit(() => requireText(e.doc, 'b1').insert(5, ' brave'));
    await owner.edit(() => requireText(owner.doc, 'b2').delete(0, 7));
    const v2 = await w.owner.client.post<{ id: string }>(`/api/pages/${w.pageId}/versions`, { label: 'second' });

    const diff = await ed.client.get<{ authorName: string; inserted: string; deleted: string }[]>(`/api/pages/${w.pageId}/versions/diff?from=${v1.body.id}&to=${v2.body.id}`);
    expect(diff.body).toMatchObject([{ authorName: 'Eddie', inserted: ' brave', deleted: '' }, { authorName: 'Owner', inserted: '', deleted: 'second ' }]);

    const runs = await ed.client.get<{ text: string; authorName: string | null }[]>(`/api/pages/${w.pageId}/authorship`);
    const by = (n: string) => runs.body.filter((r) => r.authorName === n).map((r) => r.text).join('');
    expect(by('Eddie')).toBe(' brave');
    expect(by('Owner')).toBe('hello world' + 'block');
    const old = await ed.client.get<{ text: string; authorName: string | null }[]>(`/api/pages/${w.pageId}/authorship?version=${v1.body.id}`);
    expect(old.body.map((r) => r.text).join('')).toBe('hello worldsecond block');
    [owner, e].forEach((x) => x.close());
  });

  it('restoring a version is a normal new edit: history is kept, text and authors come back, threads re-attach', async () => {
    const { w, owner } = await doc();
    const com = await mate(w, 'commenter');
    const created = await com.client.post<{ id: string }>(`/api/pages/${w.pageId}/comments`, {
      anchor: (() => { const r = createAnchor(requireText(owner.doc, 'b1'), 6, 11); if (!r.ok) throw new Error('anchor'); return { start: Buffer.from(r.value.start).toString('base64'), end: Buffer.from(r.value.end).toString('base64') }; })(),
      quote: 'world', body: 'keep this',
    });
    const v = await w.owner.client.post<{ id: string }>(`/api/pages/${w.pageId}/versions`, { label: 'good' });
    const before = (await a.core.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM doc_updates WHERE doc_id = $1', [w.pageId])).rows[0]?.n ?? 0;

    await owner.edit(() => requireText(owner.doc, 'b1').delete(0, 11)); // remove the whole anchored paragraph text
    await waitFor(async () => ((await w.owner.client.get<{ id: string; state: string }[]>(`/api/pages/${w.pageId}/comments`)).body.find((t) => t.id === created.body.id)?.state === 'detached' ? true : undefined), { what: 'the thread to detach' });

    const restored = await onB(w.owner).post<{ versionId: string; seq: number }>(`/api/pages/${w.pageId}/versions/${v.body.id}/restore`);
    expect(restored.status).toBe(200);
    expect(await content(w)).toBe('hello world|second block');
    const after = (await a.core.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM doc_updates WHERE doc_id = $1', [w.pageId])).rows[0]?.n ?? 0;
    expect(after).toBeGreaterThan(before + 1); // the deletion AND the restore are both in the history: nothing was rewritten
    const thread = (await w.owner.client.get<{ id: string; state: string }[]>(`/api/pages/${w.pageId}/comments`)).body.find((t) => t.id === created.body.id);
    expect(thread?.state).toBe('open'); // the fragment is back, and so is the thread's anchor
    const versions = await w.owner.client.get<{ kind: string }[]>(`/api/pages/${w.pageId}/versions`);
    expect(versions.body.map((x) => x.kind)).toContain('restore');
    const runs = await w.owner.client.get<{ text: string; authorName: string | null }[]>(`/api/pages/${w.pageId}/authorship`);
    expect(runs.body.filter((r) => r.authorName === 'Owner').map((r) => r.text).join('')).toBe('hello worldsecond block'); // restored text is still the owner's
    owner.close();
  });

  it('versions are one per point in history, and need edit rights to create or restore', async () => {
    const { w, owner } = await doc();
    const viewer = await mate(w, 'viewer');
    const first = await w.owner.client.post<{ id: string }>(`/api/pages/${w.pageId}/versions`, {});
    const again = await w.owner.client.post<{ id: string }>(`/api/pages/${w.pageId}/versions`, {});
    expect(again.body.id).toBe(first.body.id);
    fail(await viewer.client.post(`/api/pages/${w.pageId}/versions`, {}), 403, 'FORBIDDEN');
    fail(await viewer.client.post(`/api/pages/${w.pageId}/versions/${first.body.id}/restore`), 403, 'FORBIDDEN');
    fail(await w.owner.client.post(`/api/pages/${w.pageId}/versions/${randomUUID()}/restore`), 404, 'NOT_FOUND');
    expect((await viewer.client.get(`/api/pages/${w.pageId}/versions/${first.body.id}/content`)).status).toBe(200);
    const other = await makeWorld(a.baseUrl);
    fail(await other.owner.client.get(`/api/pages/${w.pageId}/versions/${first.body.id}/content`), 404, 'NOT_FOUND');
    fail(await other.owner.client.get(`/api/pages/${w.pageId}/versions/diff?from=${first.body.id}&to=${first.body.id}`), 404, 'NOT_FOUND');
    owner.close();
  });

  it('a restore that would touch a protected section is refused for people who may not change it', async () => {
    const { w, owner } = await doc();
    const ed = await mate(w, 'editor');
    const v = await w.owner.client.post<{ id: string }>(`/api/pages/${w.pageId}/versions`, {});
    await w.owner.client.post(`/api/pages/${w.pageId}/protections`, { blockIds: ['b2'], allowedUserIds: [] });
    fail(await ed.client.post(`/api/pages/${w.pageId}/versions/${v.body.id}/restore`), 403, 'SECTION_PROTECTED');
    owner.close();
  });
});

