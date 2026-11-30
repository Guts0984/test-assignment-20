'use client';

import type { Peer } from '@docs/shared/protocol/events';
import { colorFor } from '@/shared/lib';
import { Avatar } from '@/shared/ui';

/** Who else has the page open right now (one avatar per person, even with several tabs). */
export const PresenceBar = ({ peers }: { peers: readonly Peer[] }) => {
  const people = [...new Map(peers.map((p) => [p.userId, p])).values()];
  return (
    <ul aria-label="People here now" className="flex items-center -space-x-1" data-testid="presence">
      {people.map((p) => (
        <li key={p.userId} data-testid="presence-user" data-name={p.name}>
          <Avatar name={p.name} color={colorFor(p.userId)} />
        </li>
      ))}
    </ul>
  );
};
