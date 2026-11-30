import type * as Y from 'yjs';
import { baseView, type Json, type NodeModel } from '@docs/shared/doc/model';
import { MARK_DELETE, MARK_INSERT, sanitizeHref } from '@docs/shared/doc/schema';

/** What a reader needs to see the page. Everything else (block, section, suggestion, user and file ids) stays inside. */
const VISIBLE_ATTRS: ReadonlySet<string> = new Set(['level', 'start', 'checked', 'colspan', 'rowspan', 'language', 'alt', 'label']);

const publicMark = (name: string, value: Json): readonly [string, Json][] => {
  if (name === MARK_INSERT || name === MARK_DELETE) return [];
  if (name !== 'link') return [[name, {}]];
  const href = sanitizeHref((value as { href?: unknown } | null)?.href);
  return href === undefined ? [] : [['link', { href }]];
};

const publicNode = (n: NodeModel): NodeModel =>
  n.kind === 'text'
    ? { kind: 'text', runs: n.runs.map((r) => ({ text: r.text, marks: Object.fromEntries(Object.entries(r.marks).flatMap(([k, v]) => publicMark(k, v))) })) }
    : { ...n, attrs: Object.fromEntries(Object.entries(n.attrs).filter(([k]) => VISIBLE_ATTRS.has(k))), children: n.children.map(publicNode) };

/** The page as the public sees it: no pending suggestions, nobody's ids. */
export const publicView = (fragment: Y.XmlFragment): readonly NodeModel[] => baseView(fragment).map(publicNode);
