import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type * as Y from 'yjs';
import { appendBlock, block, requireText } from '@docs/shared/doc/build';
import { MARK_INSERT } from '@docs/shared/doc/schema';
import { createClient, type Client } from '../../apps/api/test/attacker/client';
import { joinTeam, makeWorld, registerUser, type TestUser, type World } from '../../apps/api/test/attacker/fx';
import { createPeer, type Peer } from '../../apps/api/test/attacker/peer';
import { openDoc } from '../../apps/api/test/attacker/raw';
import { lcg } from './rng';

export type Rng = ReturnType<typeof lcg>;
export type Attack = { readonly clientUpdateId: string; readonly marker: string; readonly status: string };
export type Scene = { readonly world: World; readonly users: readonly TestUser[]; readonly peers: Peer[]; readonly owner: Client; readonly attacker: TestUser; readonly attacks: Attack[] };

/** A team with N editors, one viewer used for forbidden edits, and N connected virtual clients (two tabs of the first editor). */
export const setup = async (base: string, pool: pg.Pool, n: number): Promise<Scene> => {
  const world = await makeWorld(base);
  const users: TestUser[] = [world.owner];
  for (let i = 1; i < n; i++) {
    const u = await registerUser(base, { name: `Chaos ${i}` });
    await joinTeam(pool as never, world.owner, world.teamId, u);
    await world.owner.client.put(`/api/pages/${world.pageId}/shares/${u.id}`, { role: 'editor' });
    users.push(u);
  }
  const attacker = await registerUser(base, { name: 'Viewer' });
  await joinTeam(pool as never, world.owner, world.teamId, attacker);
  await world.owner.client.put(`/api/pages/${world.pageId}/shares/${attacker.id}`, { role: 'viewer' });

  const urls = () => [base];
  const first = await createPeer({ urls, token: world.owner.token, docId: world.pageId });
  while (first.engine.saveState() === 'offline') await new Promise((r) => setTimeout(r, 50));
  first.editBlock((d) => appendBlock(d, block('b1', 'chaos ')));
  const peers: Peer[] = [first];
  for (let i = 0; i < n; i++) peers.push(await createPeer({ urls, token: (users[i % users.length] as TestUser).token, docId: world.pageId }));
  // everyone starts from the same first paragraph
  const start = Date.now();
  while (!peers.every((p) => p.text().includes('chaos'))) {
    if (Date.now() - start > 30_000) throw new Error('clients did not receive the first paragraph');
    await new Promise((r) => setTimeout(r, 100));
  }
  first.clearUndo(); // undoing the creation of the first paragraph is not part of the scenario
  return { world, users, peers, owner: world.owner.client, attacker, attacks: [] };
};

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

/** One random thing one client does: type, delete, format, undo, suggest, or go offline/online. */
export const act = (peer: Peer, rng: Rng, author: string): void => {
  const roll = rng.next();
  if (roll < 0.4) peer.type(rng.int(60), LETTERS[rng.int(26)] ?? 'x');
  else if (roll < 0.55) peer.del(rng.int(60), 1 + rng.int(3));
  else if (roll < 0.65) peer.format(rng.int(40), 1 + rng.int(5));
  else if (roll < 0.75) peer.undo();
  else if (roll < 0.85) {
    const sid = randomUUID();
    peer.editBlock((d: Y.Doc) => {
      const t = requireText(d, 'b1');
      t.insert(Math.min(rng.int(60), t.length), 'S', { [MARK_INSERT]: { sid, author } });
    });
  } else if (roll < 0.93) {
    peer.goOffline();
    setTimeout(() => peer.goOnline(), 500 + rng.int(2500));
  } else peer.drop();
};

/** The owner accepts or rejects whatever is open, as a person would. */
export const decideSome = async (owner: Client, pageId: string, rng: Rng): Promise<void> => {
  const open = await owner.get<{ id: string }[]>(`/api/pages/${pageId}/suggestions?state=open`);
  for (const s of Array.isArray(open.body) ? open.body.slice(0, 3) : []) {
    await owner.post(`/api/pages/${pageId}/suggestions/${s.id}/decision`, { decision: rng.chance(0.6) ? 'accept' : 'reject' });
  }
};

/** A viewer tries to write. Whatever happens it must never reach the history. */
export const attack = async (scene: Scene, base: string, n: number): Promise<void> => {
  const marker = `FORBIDDEN-${n}-${randomUUID().slice(0, 6)}`;
  try {
    const d = await openDoc(base, scene.attacker.token, scene.world.pageId);
    const r = await d.edit(() => requireText(d.doc, 'b1').insert(0, marker));
    scene.attacks.push({ clientUpdateId: r.clientUpdateId, marker, status: r.ack.status });
    d.close();
  } catch {
    // a fault interrupted the attempt: nothing was acknowledged, nothing to check
  }
};

export const restClient = (base: string, token: string): Client => createClient(base, { token });
