import type pg from 'pg';
import { appendBlock, block, requireText } from '@docs/shared/doc/build';
import { MARK_INSERT } from '@docs/shared/doc/schema';
import type { Client } from '../../apps/api/test/attacker/client';
import { joinTeam, makeWorld, registerUser, type TestUser, type World } from '../../apps/api/test/attacker/fx';
import { createPeer, type Peer } from '../../apps/api/test/attacker/peer';
import type { Action, Schedule } from './schedule';

export type Scene = {
  readonly base: string;
  readonly world: World;
  /** A second page where direct edits are banned. */
  readonly bannedPageId: string;
  readonly users: readonly TestUser[];
  readonly peers: readonly Peer[];
  readonly outsiders: Readonly<Record<'viewer' | 'commenter' | 'editor' | 'leaver', TestUser>>;
};

const waitUntil = async (what: string, ok: () => boolean): Promise<void> => {
  for (const end = Date.now() + 30_000; Date.now() < end; ) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`setup: ${what}`);
};
const must = (r: { status: number; body: unknown }, what: string): void => {
  if (r.status >= 300) throw new Error(`setup: ${what}: ${r.status} ${JSON.stringify(r.body)}`);
};

/** A page with a shared paragraph (b1) and a protected one (secret), a banned page, N editing clients, and people who will try what they may not. */
export const setup = async (base: string, pool: pg.Pool, n: number, schedule: Schedule): Promise<Scene> => {
  const world = await makeWorld(base);
  const mate = async (name: string, role: string): Promise<TestUser> => {
    const u = await registerUser(base, { name });
    await joinTeam(pool as never, world.owner, world.teamId, u);
    must(await world.owner.client.put(`/api/pages/${world.pageId}/shares/${u.id}`, { role }), `share with ${name}`);
    return u;
  };
  const users: TestUser[] = [world.owner];
  for (let i = 1; i < n; i++) users.push(await mate(`Chaos ${i}`, 'editor'));
  const outsiders = { viewer: await mate('Viewer', 'viewer'), commenter: await mate('Commenter', 'commenter'), editor: await mate('Intruder', 'editor'), leaver: await mate('Leaver', 'editor') };

  const banned = await world.owner.client.post<{ id: string }>(`/api/teams/${world.teamId}/pages`, { title: 'Suggestions only' });
  must(banned, 'second page');
  const bannedPageId = banned.body.id;
  must(await world.owner.client.put(`/api/pages/${bannedPageId}/shares/${outsiders.editor.id}`, { role: 'editor' }), 'share the second page');

  const urls = () => [base];
  const bannedPeer = await createPeer({ urls, token: world.owner.token, docId: bannedPageId });
  const first = await createPeer({ urls, token: world.owner.token, docId: world.pageId, tabId: schedule.tabIds[n] as string });
  await waitUntil('the owner connects', () => first.engine.saveState() === 'saved' && bannedPeer.engine.saveState() === 'saved');
  bannedPeer.editBlock((d) => appendBlock(d, block('b1', 'only suggestions here')));
  first.editBlock((d) => {
    appendBlock(d, block('b1', 'chaos '));
    appendBlock(d, block('secret', 'protected '));
  });
  await waitUntil('the first text is saved', () => [first, bannedPeer].every((p) => p.acked().length > 0 && p.engine.saveState() === 'saved'));
  bannedPeer.close();
  must(await world.owner.client.patch(`/api/pages/${bannedPageId}`, { directEditBanned: true }), 'ban');
  must(await world.owner.client.post(`/api/pages/${world.pageId}/protections`, { blockIds: ['secret'], allowedUserIds: [] }), 'protect');

  const peers: Peer[] = [first];
  for (let i = 0; i < n; i++) peers.push(await createPeer({ urls, token: (users[i] as TestUser).token, docId: world.pageId, tabId: schedule.tabIds[i] as string }));
  await waitUntil('every client has the first text', () => peers.every((p) => p.text().includes('chaos') && p.text().includes('protected')));
  first.clearUndo(); // undoing the creation of the first paragraph is not part of the scenario
  return { base, world, bannedPageId, users, peers, outsiders };
};

/** Does one step of one client. Attacks and decisions are done elsewhere. */
export const act = (scene: Scene, client: number, action: Action): void => {
  const peer = scene.peers[client + 1];
  if (!peer) return;
  switch (action.kind) {
    case 'type': return peer.type(action.pos, action.text);
    case 'delete': return peer.del(action.pos, action.count);
    case 'format': return peer.format(action.pos, action.count);
    case 'undo': return void peer.undo();
    case 'drop': return peer.drop();
    case 'offline':
      peer.goOffline();
      return void setTimeout(() => peer.goOnline(), action.forMs);
    case 'suggest': {
      const author = scene.users[client]?.id ?? '';
      return peer.editBlock((d) => {
        const t = requireText(d, 'b1');
        t.insert(Math.min(action.pos, t.length), 'S', { [MARK_INSERT]: { sid: action.sid, author } });
      });
    }
    default: return undefined;
  }
};

/** The owner accepts or rejects up to three open suggestions, as a person would. Returns how many decisions the server took. */
export const decideSome = async (owner: Client, pageId: string, accept: boolean): Promise<number> => {
  const open = await owner.get<{ id: string }[]>(`/api/pages/${pageId}/suggestions?state=open`);
  const results = await Promise.all(
    (Array.isArray(open.body) ? open.body.slice(0, 3) : []).map((s) => owner.post(`/api/pages/${pageId}/suggestions/${s.id}/decision`, { decision: accept ? 'accept' : 'reject' })),
  );
  return results.filter((r) => r.status === 200).length;
};
