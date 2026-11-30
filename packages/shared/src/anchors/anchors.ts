import * as Y from 'yjs';
import { textsOf, walkText } from '../doc/walk';
import { err, ok, type Result } from '../result/result';

/** A comment is anchored to text by two Yjs relative positions, so it moves with the text. */
export type Anchor = { readonly start: Uint8Array; readonly end: Uint8Array };

export type AnchorError = { readonly code: 'EMPTY_RANGE' | 'BAD_RANGE' };

/** Anchors the half-open range [from, to) of one text. */
export const createAnchor = (text: Y.XmlText, from: number, to: number): Result<Anchor, AnchorError> => {
  if (from < 0 || to > text.length || from > to) return err({ code: 'BAD_RANGE' });
  if (from === to) return err({ code: 'EMPTY_RANGE' });
  return ok({
    start: Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, from, 0)),
    end: Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, to, -1)),
  });
};

export type Resolved = { readonly text: Y.XmlText; readonly from: number; readonly to: number };

/** Current absolute range, or undefined once every anchored character has been deleted. */
export const resolveAnchor = (doc: Y.Doc, a: Anchor): Resolved | undefined => {
  let s: Y.AbsolutePosition | null;
  let e: Y.AbsolutePosition | null;
  try {
    s = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(a.start), doc);
    e = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(a.end), doc);
  } catch {
    return undefined;
  }
  if (!s || !e || s.type !== e.type || !(s.type instanceof Y.XmlText)) return undefined;
  if (isInDeletedBranch(s.type)) return undefined;
  if (e.index <= s.index) return undefined;
  return { text: s.type, from: s.index, to: e.index };
};

type Branch = { readonly _item: Y.Item | null };

const isInDeletedBranch = (t: Branch): boolean => {
  let cur: Branch | null = t;
  while (cur && cur._item) {
    if (cur._item.deleted) return true;
    cur = cur._item.parent instanceof Y.AbstractType ? cur._item.parent : null;
  }
  return false;
};

export const anchoredText = (doc: Y.Doc, a: Anchor): string | undefined => {
  const r = resolveAnchor(doc, a);
  if (!r) return undefined;
  return walkText(r.text)
    .map((seg) => seg.text.slice(Math.max(0, r.from - seg.offset), Math.max(0, r.to - seg.offset)))
    .join('');
};

export type Location = { readonly textIndex: number; readonly from: number; readonly to: number };

/** Position of an anchor expressed as (n-th text of the document, offsets), valid for one state. */
export const locate = (doc: Y.Doc, fragment: Y.XmlFragment, a: Anchor): Location | undefined => {
  const r = resolveAnchor(doc, a);
  if (!r) return undefined;
  const textIndex = textsOf(fragment).findIndex((t) => t.text === r.text);
  return textIndex < 0 ? undefined : { textIndex, from: r.from, to: r.to };
};

/** Re-creates an anchor at a location, e.g. after a version restore rebuilt the same content. */
export const anchorAt = (fragment: Y.XmlFragment, loc: Location): Anchor | undefined => {
  const t = textsOf(fragment)[loc.textIndex];
  if (!t) return undefined;
  const r = createAnchor(t.text, loc.from, Math.min(loc.to, t.text.length));
  return r.ok ? r.value : undefined;
};
