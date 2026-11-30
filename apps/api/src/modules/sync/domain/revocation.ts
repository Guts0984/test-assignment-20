import type { RevocationPort } from '../../acl/domain/acl-service';
import type { Hub } from './hub';
import type { Instance } from './instance';
import type { InternalClient } from './internal';

export type RevocationDeps = {
  readonly hub: Hub;
  readonly instance: Instance;
  readonly internal: InternalClient;
  /** A copy whose last heartbeat is older than this is treated as gone (it fences itself on resume). */
  readonly liveWithinMs: number;
};

/**
 * Cuts a user off from a document on every api copy, and returns only when that is done. The ACL
 * change has already committed, so any write by that user from now on is rejected by the database
 * check; this removes their live connections so they stop receiving updates, cursors and comments.
 */
export const createRevocation = (d: RevocationDeps): RevocationPort => ({
  accessChanged: async ({ pageId, userId, role }) => {
    if (role !== null) return;
    await d.hub.kick(pageId, userId);
    const peers = await d.instance.peers(d.liveWithinMs);
    await Promise.allSettled(peers.map((p) => d.internal.revoke(p.addr, pageId, userId)));
  },
});
