import * as Y from 'yjs';
import { MARK_DELETE, MARK_INSERT, SUGGESTED_BLOCK_ATTR } from './schema';

export type Json = string | number | boolean | null | readonly Json[] | { readonly [k: string]: Json };
export type Marks = Readonly<Record<string, Json>>;
export type Run = { readonly text: string; readonly marks: Marks };

export type BlockModel = {
  readonly kind: 'element';
  readonly type: string;
  readonly attrs: Readonly<Record<string, Json>>;
  readonly children: readonly NodeModel[];
};
export type TextModel = { readonly kind: 'text'; readonly runs: readonly Run[] };
export type NodeModel = BlockModel | TextModel;

type DeltaOp = { readonly insert?: unknown; readonly attributes?: Readonly<Record<string, Json>> };

const asJson = (v: unknown): Json => (v === undefined ? null : (v as Json));

export const readText = (t: Y.XmlText): TextModel => {
  const runs: Run[] = [];
  for (const op of t.toDelta() as readonly DeltaOp[]) {
    if (typeof op.insert === 'string') runs.push({ text: op.insert, marks: op.attributes ?? {} });
    else runs.push({ text: '￼', marks: { __embed: true } }); // embeds are never valid; shape check rejects them
  }
  return { kind: 'text', runs };
};

export const readNode = (n: Y.XmlElement | Y.XmlText | Y.XmlHook): NodeModel => {
  if (n instanceof Y.XmlText) return readText(n);
  if (n instanceof Y.XmlElement) {
    const attrs: Record<string, Json> = {};
    for (const [k, v] of Object.entries(n.getAttributes())) attrs[k] = asJson(v);
    return { kind: 'element', type: n.nodeName, attrs, children: n.toArray().map((c) => readNode(c as Y.XmlElement)) };
  }
  return { kind: 'element', type: '__hook', attrs: {}, children: [] };
};

export const readBlocks = (fragment: Y.XmlFragment): readonly NodeModel[] =>
  fragment.toArray().map((c) => readNode(c as Y.XmlElement));

const sameMarks = (a: Marks, b: Marks): boolean => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
const sortKeys = (m: Marks): [string, Json][] => Object.entries(m).sort(([a], [b]) => (a < b ? -1 : 1));

const mergeRuns = (runs: readonly Run[]): readonly Run[] => {
  const out: Run[] = [];
  for (const r of runs) {
    if (r.text === '') continue;
    const last = out[out.length - 1];
    if (last && sameMarks(last.marks, r.marks)) out[out.length - 1] = { text: last.text + r.text, marks: last.marks };
    else out.push(r);
  }
  return out;
};

const baseNode = (n: NodeModel): NodeModel | undefined => {
  if (n.kind === 'text') {
    const kept = n.runs
      .filter((r) => !(MARK_INSERT in r.marks))
      .map((r) => ({ text: r.text, marks: Object.fromEntries(Object.entries(r.marks).filter(([k]) => k !== MARK_DELETE)) }));
    return { kind: 'text', runs: mergeRuns(kept) };
  }
  if (SUGGESTED_BLOCK_ATTR in n.attrs) return undefined;
  const children = n.children.flatMap((c) => {
    const b = baseNode(c);
    return b ? [b] : [];
  });
  return { ...n, children };
};

/**
 * The document with every pending suggested insertion removed: what the page looked like before
 * any suggestion, with suggested-deletion marks ignored. Used by the direct-edit ban: a non-owner's
 * update may not change this view.
 */
export const baseView = (fragment: Y.XmlFragment): readonly NodeModel[] =>
  readBlocks(fragment).flatMap((n) => {
    const b = baseNode(n);
    return b ? [b] : [];
  });

export const plainText = (n: NodeModel): string =>
  n.kind === 'text' ? n.runs.map((r) => r.text).join('') : n.children.map(plainText).join('\n');
