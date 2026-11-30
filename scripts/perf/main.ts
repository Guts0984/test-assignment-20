import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import pg from 'pg';
import { joinTeam, makeWorld, registerUser, type TestUser } from '../../apps/api/test/attacker/fx';
import { createPeer, type Peer } from '../../apps/api/test/attacker/peer';
import { appendBlock, block } from '@docs/shared/doc/build';

const run = promisify(execFile);
const BASE = process.env.PERF_BASE ?? `http://localhost:${process.env.HTTP_PORT ?? '8080'}`;
const PROJECT = process.env.E2E_PROJECT ?? 'docs';
const EDITORS = Number(process.env.PERF_EDITORS ?? 20);
const EDITS = Number(process.env.PERF_EDITS ?? 15);
const DB = process.env.DATABASE_URL ?? 'postgres://app:app-local-password@localhost:5432/app';

/** An edit that was never acknowledged or never arrived counts as a huge latency: it must not vanish from the percentile. */
const LOST = 999_999;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const p95 = (xs: readonly number[]): number => [...xs].sort((a, b) => a - b)[Math.max(0, Math.ceil(xs.length * 0.95) - 1)] ?? 0;
const say = (m: string): void => void process.stdout.write(`${m}\n`);
const poll = async (fn: () => boolean | Promise<boolean>, ms: number): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(10);
  }
  return false;
};

/** Ack latency: from a local edit until its acknowledgement. Fan-out: from the edit until another client's document shows it. */
const measureEdits = async (peers: readonly Peer[]): Promise<{ ack: number[]; fanout: number[] }> => {
  const ack: number[] = [];
  const fanout: number[] = [];
  for (let round = 0; round < EDITS; round++) {
    await Promise.all(peers.map(async (writer, i) => {
      const reader = peers[(i + 7) % peers.length] as Peer;
      const mark = `<${i}.${round}>`;
      const before = writer.acked().length;
      const t0 = performance.now();
      writer.type(0, mark);
      const gotAck = poll(() => writer.acked().length > before, 5000).then((ok) => ack.push(ok ? performance.now() - t0 : LOST));
      const gotRemote = poll(() => reader.text().includes(mark), 5000).then((ok) => fanout.push(ok ? performance.now() - t0 : LOST));
      await Promise.all([gotAck, gotRemote]);
    }));
    await sleep(150);
  }
  return { ack, fanout };
};

const main = async (): Promise<number> => {
  const pool = new pg.Pool({ connectionString: DB, max: 3 });
  const world = await makeWorld(BASE);
  const users: TestUser[] = [world.owner];
  for (let i = 1; i < EDITORS; i++) {
    const u = await registerUser(BASE, { name: `Perf ${i}` });
    await joinTeam(pool as never, world.owner, world.teamId, u);
    await world.owner.client.put(`/api/pages/${world.pageId}/shares/${u.id}`, { role: 'editor' });
    users.push(u);
  }
  const urls = () => [BASE];
  const peers: Peer[] = [];
  for (const u of users) peers.push(await createPeer({ urls, token: u.token, docId: world.pageId }));
  while (peers.some((p) => p.engine.saveState() === 'offline')) await sleep(50);
  peers[0]?.editBlock((d) => appendBlock(d, block('b1', 'perf ')));
  await poll(() => peers.every((p) => p.text().includes('perf')), 20_000);
  peers[0]?.clearUndo();

  const { ack, fanout } = await measureEdits(peers);
  const ackP95 = p95(ack);
  const fanP95 = p95(fanout);
  say(`${EDITORS} editors, ${ack.length} acked edits: ack p95 = ${ackP95.toFixed(1)} ms (budget 100), fan-out p95 = ${fanP95.toFixed(1)} ms (budget 150)`);

  // Takeover: the copy holding the document disappears; time until the document accepts an edit again.
  const holder = (await pool.query<{ holder: string }>('SELECT holder FROM doc_leases WHERE doc_id = $1', [world.pageId])).rows[0]?.holder ?? '';
  const service = holder.split('#')[0] ?? '';
  const writer = peers[1] as Peer;
  const t0 = performance.now();
  await run('docker', ['compose', '-p', PROJECT, 'kill', '-s', 'KILL', service]);
  const before = writer.acked().length;
  writer.type(0, 'after-kill ');
  const recovered = await poll(() => writer.acked().length > before, 30_000);
  const takeover = performance.now() - t0;
  await run('docker', ['compose', '-p', PROJECT, 'start', service]);
  say(`takeover after kill -9 of ${service}: ${(takeover / 1000).toFixed(2)} s (budget 5 s)${recovered ? '' : ' (never recovered)'}`);

  peers.forEach((p) => p.close());
  await pool.end();
  const ok = ackP95 < 100 && fanP95 < 150 && recovered && takeover < 5000;
  say(ok ? 'PERF WITHIN BUDGET' : 'PERF OVER BUDGET');
  return ok ? 0 : 1;
};

main().then((c) => process.exit(c), (e: unknown) => {
  process.stderr.write(`perf crashed: ${e instanceof Error ? e.stack : String(e)}\n`);
  process.exit(2);
});
