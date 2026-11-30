import * as Y from 'yjs';
import { err, ok, type Result } from '../result/result';
import type { Rejection } from './types';

type Struct = Y.Item | Y.GC;

const bad = (code: Rejection['code'], message: string) => err<Rejection>({ code, message });

/** The structs the store holds for one client's clock range. */
const structsIn = function* (doc: Y.Doc, client: number, from: number, to: number): Generator<Struct> {
  const list = (doc.store.clients.get(client) ?? []) as readonly Struct[];
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const s = list[mid] as Struct;
    if (s.id.clock + s.length <= from) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < list.length; i++) {
    const s = list[i] as Struct;
    if (s.id.clock >= to) return;
    yield s;
  }
};

/** What may stand where. Anything else (plain values, embeds, sub-documents, maps, hooks, ...) has no meaning in a page. */
const placeOk = (item: Y.Item, fragment: Y.XmlFragment): boolean => {
  const { content, parent, parentSub } = item;
  if (content instanceof Y.ContentDeleted) return parentSub === null; // carries nothing, but as an attribute it would erase the value before it
  if (parent === fragment) return parentSub === null && content instanceof Y.ContentType && content.type instanceof Y.XmlElement;
  if (parent instanceof Y.XmlText) return parentSub === null && (content instanceof Y.ContentString || content instanceof Y.ContentFormat);
  if (parent instanceof Y.XmlElement) {
    if (parentSub !== null) return content instanceof Y.ContentAny && content.arr.length === 1;
    return content instanceof Y.ContentType && (content.type instanceof Y.XmlElement || content.type instanceof Y.XmlText);
  }
  return false;
};

/**
 * Looks at every struct the update brings, after it was integrated into the scratch copy, deleted ones included:
 *  - content of a kind that does not exist in a page is refused, wherever it was put;
 *  - content that Yjs could only keep as an empty placeholder, because it was attached to something that is not there
 *    (text of a rejected edit), is refused as well: accepting it would confirm an edit that has vanished.
 */
export const checkIntegrity = (scratch: Y.Doc, fragment: Y.XmlFragment, update: Uint8Array): Result<null, Rejection> => {
  for (const s of Y.decodeUpdate(update).structs) {
    if (s instanceof Y.Skip) continue;
    for (const stored of structsIn(scratch, s.id.client, s.id.clock, s.id.clock + s.length)) {
      const vanished = !(stored instanceof Y.Item) || (stored.content instanceof Y.ContentDeleted && !(s instanceof Y.Item && s.content instanceof Y.ContentDeleted));
      if (vanished) return bad('DEPENDS_ON_REJECTED', 'This edit continues one that was not accepted');
      if (!placeOk(stored, fragment)) return bad('INVALID_DOCUMENT_SHAPE', 'Update contains content that cannot be part of a page');
    }
  }
  return ok(null);
};
