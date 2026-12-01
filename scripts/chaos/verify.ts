import type pg from 'pg';
import * as Y from 'yjs';
import { FRAGMENT } from '@docs/shared/doc/schema';
import { plainText, readBlocks } from '@docs/shared/doc/model';
import { fragmentOf, newDoc } from '@docs/shared/doc/build';
import type { Attack } from './attacks';
import type { Scene } from './scenario';
import { ATTACK_KINDS } from './schedule';

export type Verdict = { readonly ok: boolean; readonly lines: readonly string[] };
type Row = { seq: number; client_update_id: string; kind: string; payload: Buffer; author_id: string };

const waitUntil = async (fn: () => Promise<boolean> | boolean, ms: number): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
};

/** After the faults stop: everyone settles, then clients, server and a replay of the whole history must be one document. */
export const verify = async (scene: Scene, pool: pg.Pool, attacks: readonly Attack[]): Promise<Verdict> => {
  const docId = scene.world.pageId;
  const lines: string[] = [];
  let ok = true;
  const check = (name: string, pass: boolean, detail = ''): void => {
    lines.push(`${pass ? 'PASS' : 'FAIL'}  ${name}${pass ? '' : `  ${detail}`}`);
    ok &&= pass;
  };
  const logOf = async (id: string): Promise<Row[]> => (await pool.query<Row>('SELECT seq, client_update_id, kind, payload, author_id FROM doc_updates WHERE doc_id = $1 ORDER BY seq', [id])).rows;

  scene.peers.forEach((p) => p.goOnline());
  const head = async (): Promise<number> => (await pool.query<{ n: number | null }>('SELECT max(seq)::int AS n FROM doc_updates WHERE doc_id = $1', [docId])).rows[0]?.n ?? 0;
  const settled = await waitUntil(async () => {
    const h = await head();
    return scene.peers.every((p) => p.engine.saveState() === 'saved' && p.engine.outbox().length === 0 && p.engine.lastSeq() >= h);
  }, 90_000);
  check('every client is connected, saved and caught up', settled, scene.peers.map((p) => `${p.engine.saveState()}/${p.engine.outbox().length}/${p.lastError() ?? ''}`).join(' '));

  const log = await logOf(docId);
  check('history has no gaps in its sequence numbers', log.every((r, i) => r.seq === i + 1));

  const replay = newDoc();
  for (const r of log) Y.applyUpdate(replay, new Uint8Array(r.payload));
  const replayJson = JSON.stringify(replay.getXmlFragment(FRAGMENT).toJSON());
  const firstDiff = (a: string, b: string): number => [...a].findIndex((ch, i) => ch !== b[i]);
  const differing = scene.peers.map((p, i) => ({ i, json: JSON.stringify(p.json()), sv: Y.encodeStateVector(p.engine.getDoc()) })).filter((p) => p.json !== replayJson);
  const describe = differing.map((p) => {
    const at = Math.max(0, firstDiff(p.json, replayJson) - 60);
    const missing = Y.diffUpdate(Y.encodeStateAsUpdate(replay), p.sv).length;
    return `peer ${p.i}: replay-has-extra=${missing}B client="${p.json.slice(at, at + 200)}" replay="${replayJson.slice(at, at + 200)}"`;
  });
  check('every client equals the document rebuilt from the whole history', differing.length === 0, describe.join(' || '));

  const served = await scene.world.owner.client.get<{ content: Parameters<typeof plainText>[0][] }>(`/api/pages/${docId}/content`);
  const serverText = served.body.content.map(plainText).join('|');
  const clientText = readBlocks(fragmentOf(scene.peers[0]?.engine.getDoc() as Y.Doc)).map(plainText).join('|');
  check('the server serves the same text as the clients', serverText === clientText, `${serverText.slice(0, 60)} vs ${clientText.slice(0, 60)}`);

  const stored = new Set(log.map((r) => r.client_update_id));
  const snap = Y.snapshot(replay);
  const lost = scene.peers.flatMap((p) => p.acked()).filter((a) => !stored.has(a.id) && !Y.snapshotContainsUpdate(snap, a.update));
  check('every acknowledged edit is in the history', lost.length === 0, `${lost.length} missing`);

  // a refused update leaves a content-free placeholder row of kind 'server' under its id; a client row or the text itself anywhere is a leak
  const all = [...log, ...(await logOf(scene.bannedPageId))];
  const clientRows = new Set(all.filter((r) => r.kind === 'client').map((r) => r.client_update_id));
  const leaked = attacks.filter((a) => a.answer === 'acked' || clientRows.has(a.clientUpdateId) || all.some((r) => r.payload.includes(a.marker)));
  check(`none of the ${attacks.length} forbidden edits reached the history`, leaked.length === 0, JSON.stringify(leaked));
  const readers = new Set([scene.outsiders.viewer.id, scene.outsiders.commenter.id]);
  check('nothing in the history was written by a viewer or a commenter', !all.some((r) => r.kind === 'client' && readers.has(r.author_id)));
  for (const kind of ATTACK_KINDS) {
    const answers = attacks.filter((a) => a.kind === kind).map((a) => a.answer);
    check(`attack "${kind}" was really made and refused (${answers.filter((x) => x.startsWith('rejected')).length} of ${answers.length})`, answers.some((x) => x.startsWith('rejected')), answers.join(', '));
  }
  return { ok, lines };
};
