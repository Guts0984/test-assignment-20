import { readFileSync } from 'node:fs';

/** The assignment forbids ready-made sync servers. Fails if one appears anywhere in the lockfile. */
const FORBIDDEN = [/@hocuspocus\//, /(^|[\s'"/])y-websocket(@|[\s'":/]|$)/, /@liveblocks\//, /(^|[\s'"/])partykit(@|[\s'":/]|$)/, /(^|[\s'"/])y-webrtc(@|[\s'":/]|$)/, /@y-sweet\//];

const lock = readFileSync('pnpm-lock.yaml', 'utf8');
const hits = FORBIDDEN.flatMap((re) =>
  lock
    .split('\n')
    .filter((l) => re.test(l))
    .map((l) => l.trim()),
);

if (hits.length > 0) {
  console.error(`Forbidden sync-server packages found:\n${[...new Set(hits)].join('\n')}`);
  process.exit(1);
}
console.log('No forbidden sync-server packages in pnpm-lock.yaml.');
