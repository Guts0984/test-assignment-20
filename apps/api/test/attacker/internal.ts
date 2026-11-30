import { randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import { appendBlock, block } from '@docs/shared/doc/build';
import { newDoc } from '@docs/shared/doc/build';

/** Talks to a copy's internal port the way another copy would (used to poke a frozen-then-woken copy). */
export const createClientFor = (addr: string) => ({
  forwardEdit: async (docId: string, userId: string, tabId: string): Promise<{ status: string }> => {
    const d = newDoc();
    appendBlock(d, block('stale', 'written by a copy that lost its lease'));
    const res = await fetch(`${addr}/internal/forward`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-internal-secret': process.env.INTERNAL_SECRET ?? '' },
      body: JSON.stringify({ docId, userId, tabId, clientUpdateId: randomUUID(), update: Buffer.from(Y.encodeStateAsUpdate(d)).toString('base64') }),
      signal: AbortSignal.timeout(8000),
    });
    return (await res.json()) as { status: string };
  },
});
