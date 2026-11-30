import * as Y from 'yjs';
import { readNode, type Json } from '../doc/model';
import {
  MARK_DELETE,
  MARK_INSERT,
  SUGGESTED_BLOCK_ATTR,
  SUGGESTED_BLOCK_AUTHOR_ATTR,
} from '../doc/schema';
import { textsOf, walkText } from '../doc/walk';

export type Decision = 'accept' | 'reject';

export type ItemRange = { readonly client: number; readonly from: number; readonly to: number };

const sidOf = (v: Json | undefined): string | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? ((v as { sid?: string }).sid ?? undefined) : undefined;

type Cut = { readonly text: Y.XmlText; readonly from: number; readonly len: number };

const marked = (fragment: Y.XmlFragment, mark: string, sid: string) => {
  const hits: (Cut & { readonly ids: ItemRange })[] = [];
  for (const { text } of textsOf(fragment)) {
    for (const seg of walkText(text)) {
      if (sidOf(seg.marks[mark]) !== sid) continue;
      hits.push({
        text,
        from: seg.offset,
        len: seg.text.length,
        ids: { client: seg.client, from: seg.clock, to: seg.clock + seg.text.length },
      });
    }
  }
  return hits;
};

const removeSuggestedBlocks = (fragment: Y.XmlFragment, sid: string): void => {
  const visit = (parent: Y.XmlFragment | Y.XmlElement): void => {
    for (let i = parent.length - 1; i >= 0; i--) {
      const child = parent.get(i);
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.getAttribute(SUGGESTED_BLOCK_ATTR) === sid) parent.delete(i, 1);
      else visit(child);
    }
  };
  visit(fragment);
};

const unmarkBlocks = (fragment: Y.XmlFragment, sid: string): void => {
  const visit = (n: Y.XmlElement): void => {
    if (n.getAttribute(SUGGESTED_BLOCK_ATTR) === sid) {
      n.removeAttribute(SUGGESTED_BLOCK_ATTR);
      n.removeAttribute(SUGGESTED_BLOCK_AUTHOR_ATTR);
    }
    for (const c of n.toArray()) if (c instanceof Y.XmlElement) visit(c);
  };
  for (const c of fragment.toArray()) if (c instanceof Y.XmlElement) visit(c);
};

/**
 * Applies a decision to the whole suggestion, including edits other people made inside it.
 * Accept never re-inserts text, so the original items (and their authors) survive: it only removes
 * the insert marks and deletes the text proposed for deletion. Reject is the mirror image.
 * Returns the ids of the characters that now belong to the suggestion's author (accept only).
 * Must run inside a transaction; running it again is a no-op.
 */
export const applyDecision = (fragment: Y.XmlFragment, sid: string, decision: Decision): readonly ItemRange[] => {
  const keepMark = decision === 'accept' ? MARK_INSERT : MARK_DELETE;
  const dropMark = decision === 'accept' ? MARK_DELETE : MARK_INSERT;

  const kept = marked(fragment, keepMark, sid);
  const attributed = decision === 'accept' ? kept.map((h) => h.ids) : [];
  for (const h of kept) h.text.format(h.from, h.len, { [keepMark]: null });

  const dropped = marked(fragment, dropMark, sid);
  const byText = new Map<Y.XmlText, Cut[]>();
  for (const d of dropped) byText.set(d.text, [...(byText.get(d.text) ?? []), d]);
  for (const [text, cuts] of byText) {
    for (const c of [...cuts].sort((a, b) => b.from - a.from)) text.delete(c.from, c.len);
  }

  if (decision === 'accept') unmarkBlocks(fragment, sid);
  else removeSuggestedBlocks(fragment, sid);

  return attributed;
};

/** True while any mark or block attribute of this suggestion is still in the document. */
export const hasSuggestion = (fragment: Y.XmlFragment, sid: string): boolean => {
  const inBlocks = (n: ReturnType<typeof readNode>): boolean =>
    n.kind === 'element' && (n.attrs[SUGGESTED_BLOCK_ATTR] === sid || n.children.some(inBlocks));
  return (
    marked(fragment, MARK_INSERT, sid).length > 0 ||
    marked(fragment, MARK_DELETE, sid).length > 0 ||
    fragment.toArray().some((c) => inBlocks(readNode(c as Y.XmlElement)))
  );
};
