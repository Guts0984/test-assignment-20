import { captureUpdate, requireText } from '@docs/shared/doc/build';
import { openDoc, type OpenDoc } from '../../apps/api/test/attacker/raw';
import type { Scene } from './scenario';
import type { AttackKind } from './schedule';

/** `answer` is what the server said: `rejected:CODE`, `acked` (a breach), or why no answer came. */
export type Attack = { readonly kind: AttackKind; readonly marker: string; readonly clientUpdateId: string; readonly answer: string; readonly docId: string };

const write = (d: OpenDoc, blocks: readonly string[], marker: string): Uint8Array => {
  const update = captureUpdate(d.doc, () => blocks.forEach((b) => requireText(d.doc, b).insert(0, marker)), 'local');
  if (!update) throw new Error('the attack changed nothing');
  return update;
};

/** One forbidden edit, built by hand and sent past the interface. A temporary answer (a moving document) is tried again. */
export const attack = async (scene: Scene, kind: AttackKind, marker: string): Promise<Attack> => {
  const { viewer, commenter, editor, leaver } = scene.outsiders;
  const token = { viewer, commenter, 'protected section': editor, 'mixed update': editor, 'direct edit under ban': editor, 'forged client id': editor, 'revoked user': leaver }[kind].token;
  const docId = kind === 'direct edit under ban' ? scene.bannedPageId : scene.world.pageId;
  const blocks = kind === 'protected section' ? ['secret'] : kind === 'mixed update' ? ['b1', 'secret'] : ['b1'];
  const clientUpdateId = crypto.randomUUID();
  const done = (answer: string): Attack => ({ kind, marker, clientUpdateId, answer, docId });
  let d: OpenDoc | undefined;
  try {
    d = await openDoc(scene.base, token, docId);
    if (kind === 'forged client id') d.doc.clientID = 1 + (d.joined.yjsClientId % 2_000_000_000);
    const update = write(d, blocks, marker);
    if (kind === 'revoked user') {
      const r = await scene.world.owner.client.del(`/api/pages/${docId}/shares/${leaver.id}`);
      if (r.status !== 204) return done(`could not revoke: ${r.status}`);
    }
    for (let i = 0; i < 20; i++) {
      const ack = (await d.sendRaw(update, clientUpdateId)) as { status?: string; code?: string };
      if (ack.status === 'acked') return done('acked');
      if (ack.status !== 'retry') return done(`rejected:${ack.code ?? 'UNKNOWN'}`);
      await new Promise((r) => setTimeout(r, 300));
    }
    return done('no final answer');
  } catch (e) {
    // a revoked user's connection is cut: no answer is the refusal. Otherwise a fault got in the way.
    return done(kind === 'revoked user' ? 'rejected:CONNECTION_CUT' : `interrupted: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    d?.close();
  }
};
