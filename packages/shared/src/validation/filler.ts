import * as encoding from 'lib0/encoding';
import * as Y from 'yjs';

export type ClockRange = { readonly client: number; readonly from: number; readonly length: number };

/** The clock ranges of every struct an update would introduce, per Yjs client. */
export const clockRanges = (update: Uint8Array): readonly ClockRange[] => {
  const merged = new Map<number, { from: number; to: number }>();
  for (const s of Y.decodeUpdate(update).structs) {
    if (s instanceof Y.Skip) continue;
    const cur = merged.get(s.id.client);
    const to = s.id.clock + s.length;
    merged.set(s.id.client, cur ? { from: Math.min(cur.from, s.id.clock), to: Math.max(cur.to, to) } : { from: s.id.clock, to });
  }
  return [...merged].map(([client, r]) => ({ client, from: r.from, length: r.to - r.from }));
};

/**
 * A Yjs update that occupies the given clock ranges with deleted placeholders (GC structs) and
 * carries no content. When an update is rejected its clocks would otherwise stay missing, and Yjs
 * refuses to integrate that client's later updates behind the gap. Storing the filler closes the
 * gap: later independent edits integrate normally, and only edits that were anchored inside the
 * rejected text become placeholders themselves, identically on the server and on every client.
 */
export const makeFiller = (ranges: readonly ClockRange[]): Uint8Array => {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, ranges.length);
  for (const r of ranges) {
    encoding.writeVarUint(enc, 1); // one struct for this client
    encoding.writeVarUint(enc, r.client);
    encoding.writeVarUint(enc, r.from);
    encoding.writeUint8(enc, 0); // GC struct
    encoding.writeVarUint(enc, r.length);
  }
  encoding.writeVarUint(enc, 0); // empty delete set
  return encoding.toUint8Array(enc);
};

/** Filler for exactly the structs of one rejected update. */
export const fillerFor = (update: Uint8Array): Uint8Array => makeFiller(clockRanges(update));
