import type { Pool } from 'pg';
import { appendBlock, block } from '@docs/shared/doc/build';
import { joinTeam, makeWorld, registerUser, type TestUser, type World } from './fx';
import { createPeer, type Peer, type PeerOptions } from './peer';
import type { Stack } from './stack';

export type Crowd = {
  readonly world: World;
  readonly users: readonly TestUser[];
  readonly peers: readonly Peer[];
  readonly urls: () => readonly string[];
};

export const liveUrls = (stack: Stack) => (): readonly string[] => stack.apis.filter((a) => a.alive()).map((a) => a.baseUrl);

/** A team with `n` editors (the owner included in the count), all connected through different copies. */
export const makeCrowd = async (
  stack: Stack,
  pool: Pool,
  n: number,
  opts: { role?: string; text?: string; peerOptions?: Partial<PeerOptions> } = {},
): Promise<Crowd> => {
  const base = stack.api(0).baseUrl;
  const world = await makeWorld(base);
  const users: TestUser[] = [world.owner];
  for (let i = 1; i < n; i++) {
    const u = await registerUser(base, { name: `Editor ${i}` });
    await joinTeam(pool as never, world.owner, world.teamId, u);
    await world.owner.client.put(`/api/pages/${world.pageId}/shares/${u.id}`, { role: opts.role ?? 'editor' });
    users.push(u);
  }
  const urls = liveUrls(stack);
  const first = await createPeer({ urls, token: world.owner.token, docId: world.pageId, firstUrl: 0, ...opts.peerOptions });
  await waitForConnected(first);
  first.editBlock((d) => appendBlock(d, block('b1', opts.text ?? 'start ')));
  first.clearUndo();
  const peers = [first];
  for (let i = 1; i < n; i++) peers.push(await createPeer({ urls, token: (users[i] as TestUser).token, docId: world.pageId, firstUrl: i, ...opts.peerOptions }));
  return { world, users, peers, urls };
};

export const waitForConnected = async (p: Peer, timeoutMs = 15_000): Promise<void> => {
  const start = Date.now();
  while (p.engine.saveState() === 'offline') {
    if (Date.now() - start > timeoutMs) throw new Error('peer never connected');
    await new Promise((r) => setTimeout(r, 20));
  }
};

/** A tiny deterministic generator so a failing run can be replayed. */
export const lcg = (seed: number) => {
  let s = seed >>> 0;
  const next = (): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  return { next, int: (n: number): number => Math.floor(next() * n), chance: (p: number): boolean => next() < p };
};
