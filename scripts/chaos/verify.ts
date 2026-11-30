import type pg from 'pg';
import * as Y from 'yjs';
import { FRAGMENT } from '@docs/shared/doc/schema';
import { plainText, readBlocks } from '@docs/shared/doc/model';
import { fragmentOf } from '@docs/shared/doc/build';
import type { Scene } from './scenario';

export type Verdict = { readonly ok: boolean; readonly lines: readonly string[] };

const waitUntil = async (fn: () => Promise<boolean> | boolean, ms: number): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
};

/** After the faults stop: everyone settles, then clients, server and a replay of the whole history must be one document. */
export const verify = async (scene: Scene, pool: pg.Pool): Promise<Verdict> => {
  const docId = scene.world.pageId;
  const lines: string[] = [];
  let ok = true;
  const check = (name: string, pass: boolean, detail = ''): void => {
    lines.push(`${pass ? 'PASS' : 'FAIL'}  ${name}${pass ? '' : `  ${detail}`}`);
    ok &&= pass;
  };

  scene.peers.forEach((p) => p.goOnline());
  const head = async (): Promise<number> => (await pool.query<{ n: number | null }>('SELECT max(seq)::int AS n FROM doc_updates WHERE doc_id = $1', [docId])).rows[0]?.n ?? 0;
  const settled = await waitUntil(async () => {
    const h = await head();
    return scene.peers.every((p) => p.engine.saveState() === 'saved' && p.engine.outbox().length === 0 && p.engine.lastSeq() >= h);
  }, 90_000);
  check('every client is connected, saved and caught up', settled, scene.peers.map((p) => `${p.engine.saveState()}/${p.engine.outbox().length}`).join(' '));

  const log = (await pool.query<{ seq: number; client_update_id: string; kind: string; payload: Buffer }>('SELECT seq, client_update_id, kind, payload FROM doc_updates WHERE doc_id = $1 ORDER BY seq', [docId])).rows;
  check('history has no gaps in its sequence numbers', log.every((r, i) => r.seq === i + 1));

  const replay = new Y.Doc({ gc: false });
  for (const r of log) Y.applyUpdate(replay, new Uint8Array(r.payload));
  const replayJson = JSON.stringify(replay.getXmlFragment(FRAGMENT).toJSON());
  check('every client equals the document rebuilt from the whole history', scene.peers.every((p) => JSON.stringify(p.json()) === replayJson), `replay=${replayJson.slice(0, 120)}`);

  const served = await scene.owner.get<{ content: Parameters<typeof plainText>[0][] }>(`/api/pages/${docId}/content`);
  const serverText = served.body.content.map(plainText).join('|');
  const clientText = readBlocks(fragmentOf(scene.peers[0]?.engine.getDoc() as Y.Doc)).map(plainText).join('|');
  check('the server serves the same text as the clients', serverText === clientText, `${serverText.slice(0, 60)} vs ${clientText.slice(0, 60)}`);

  const stored = new Set(log.map((r) => r.client_update_id));
  const snap = Y.snapshot(replay);
  const lost = scene.peers.flatMap((p) => p.acked()).filter((a) => !stored.has(a.id) && !Y.snapshotContainsUpdate(snap, a.update));
  check('every acknowledged edit is in the history', lost.length === 0, `${lost.length} missing`);

  // a refused update leaves a content-free placeholder row of kind 'server' under its id; only real client rows or text count as leaks
  const clientRows = new Set(log.filter((r) => r.kind === 'client').map((r) => r.client_update_id));
  const leaked = scene.attacks.filter((a) => a.status === 'acked' || clientRows.has(a.clientUpdateId) || replayJson.includes(a.marker));
  check(`none of the ${scene.attacks.length} forbidden edits reached the history`, leaked.length === 0, JSON.stringify(leaked));
  return { ok, lines };
};
