import * as Y from 'yjs';
import type { Json } from './model';

export type Segment = {
  /** Yjs id of the first character of this segment. */
  readonly client: number;
  readonly clock: number;
  readonly text: string;
  /** Index of the segment's first character inside its XmlText. */
  readonly offset: number;
  readonly marks: Readonly<Record<string, Json>>;
};

/** Live text of one XmlText as segments with their Yjs ids and the marks in force. */
export const walkText = (t: Y.XmlText): readonly Segment[] => {
  const out: Segment[] = [];
  const marks = new Map<string, Json>();
  let offset = 0;
  for (let item = t._start; item !== null; item = item.right) {
    if (item.deleted) continue;
    const c = item.content;
    if (c instanceof Y.ContentFormat) {
      if (c.value === null) marks.delete(c.key);
      else marks.set(c.key, c.value as Json);
    } else if (c instanceof Y.ContentString) {
      out.push({ client: item.id.client, clock: item.id.clock, text: c.str, offset, marks: Object.fromEntries(marks) });
      offset += c.str.length;
    }
  }
  return out;
};

export type TextRef = { readonly bid: string | undefined; readonly text: Y.XmlText };

/** Every XmlText in the fragment with the id of the top-level block it lives in. */
export const textsOf = (fragment: Y.XmlFragment): readonly TextRef[] => {
  const out: TextRef[] = [];
  const visit = (n: Y.XmlElement | Y.XmlText | Y.XmlHook, bid: string | undefined): void => {
    if (n instanceof Y.XmlText) out.push({ bid, text: n });
    else if (n instanceof Y.XmlElement) for (const c of n.toArray()) visit(c as Y.XmlElement, bid);
  };
  for (const top of fragment.toArray()) {
    const bid = top instanceof Y.XmlElement ? (top.getAttribute('bid') as unknown as string | undefined) : undefined;
    visit(top as Y.XmlElement, bid);
  }
  return out;
};
