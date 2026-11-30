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

type Struct = Y.Item | Y.GC | Y.Skip;

const writeId = (enc: encoding.Encoder, id: Y.ID): void => {
  encoding.writeVarUint(enc, id.client);
  encoding.writeVarUint(enc, id.clock);
};

const CONTENT_DELETED = 1;
const HAS_ORIGIN = 0x80;
const HAS_RIGHT_ORIGIN = 0x40;

/** Text and children keep their place (an empty deleted item); attributes and everything else become a bare gap. */
const keepsPlace = (s: Struct): s is Y.Item =>
  s instanceof Y.Item && s.parentSub === null && (s.content instanceof Y.ContentString || s.content instanceof Y.ContentFormat || s.content instanceof Y.ContentType || s.content instanceof Y.ContentDeleted);

const writeStruct = (enc: encoding.Encoder, s: Struct): void => {
  if (!keepsPlace(s)) {
    encoding.writeUint8(enc, s instanceof Y.Skip ? 10 : 0);
    encoding.writeVarUint(enc, s.length);
    return;
  }
  encoding.writeUint8(enc, CONTENT_DELETED | (s.origin ? HAS_ORIGIN : 0) | (s.rightOrigin ? HAS_RIGHT_ORIGIN : 0));
  if (s.origin) writeId(enc, s.origin);
  if (s.rightOrigin) writeId(enc, s.rightOrigin);
  if (!s.origin && !s.rightOrigin) {
    const parent = s.parent as unknown;
    if (typeof parent === 'string') {
      encoding.writeVarUint(enc, 1);
      encoding.writeVarString(enc, parent);
    } else {
      encoding.writeVarUint(enc, 0);
      writeId(enc, parent as Y.ID);
    }
  }
  encoding.writeVarUint(enc, s.length);
};

/**
 * When an update is refused its clocks would stay missing, and Yjs could not integrate anything that author writes later.
 * This is the update with everything in it replaced by empty, deleted placeholders: it has no content and changes nothing
 * visible, but it keeps the positions, so later independent edits, even right next to the refused text, find their place.
 */
export const fillerFor = (update: Uint8Array): Uint8Array => {
  const byClient = new Map<number, Struct[]>();
  for (const s of Y.decodeUpdate(update).structs as readonly Struct[]) byClient.set(s.id.client, [...(byClient.get(s.id.client) ?? []), s]);
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, byClient.size);
  for (const [client, structs] of byClient) {
    encoding.writeVarUint(enc, structs.length);
    encoding.writeVarUint(enc, client);
    encoding.writeVarUint(enc, structs[0]?.id.clock ?? 0);
    for (const s of structs) writeStruct(enc, s);
  }
  encoding.writeVarUint(enc, 0); // empty delete set
  return encoding.toUint8Array(enc);
};

/** The smallest placeholder: bare gaps. Later edits next to them cannot be placed, but independent ones elsewhere can. */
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

/** What a client uses (and sends, for an edit too large to send): placeholders with positions if those fit, bare gaps otherwise. */
export const placeholderOf = (update: Uint8Array, maxBytes: number): Uint8Array => {
  const full = fillerFor(update);
  return full.byteLength <= maxBytes ? full : makeFiller(clockRanges(update));
};
