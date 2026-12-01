import * as Y from 'yjs';
import { BLOCK_ID_ATTR, FRAGMENT } from './schema';

export type AttrValue = string | number | boolean;
export type Attrs = Readonly<Record<string, AttrValue>>;

type CleanupFlag = { _needFormattingCleanup: boolean };

/**
 * After a remote change to formatted text, Yjs deletes formatting it finds redundant, in a new local transaction of its
 * own. Every copy (server, client, confirmed-state mirror, replay) would do that by itself, outside the update log, so two
 * copies holding the same updates could disagree on where a mark ends. The flag is cleared on `afterTransaction`, which
 * Yjs emits just before that clean-up step: a document is then exactly the sum of its updates.
 */
const keepFormattingAsWritten = (doc: Y.Doc): void => {
  doc.on('afterTransaction', (t: Y.Transaction) => {
    (t as unknown as CleanupFlag)._needFormattingCleanup = false;
  });
};

/** A document that keeps deleted items (needed for authorship, anchors and versions) and changes only by its updates. */
export const newDoc = (clientID?: number): Y.Doc => {
  const doc = new Y.Doc({ gc: false });
  keepFormattingAsWritten(doc);
  if (clientID !== undefined) doc.clientID = clientID;
  return doc;
};

export const fragmentOf = (doc: Y.Doc): Y.XmlFragment => doc.getXmlFragment(FRAGMENT);

export const element = (type: string, attrs: Attrs = {}, children: readonly (Y.XmlElement | Y.XmlText)[] = []): Y.XmlElement => {
  const el = new Y.XmlElement(type);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v as string);
  if (children.length > 0) el.insert(0, [...children]);
  return el;
};

export const textNode = (text: string): Y.XmlText => new Y.XmlText(text);

export const paragraph = (text: string, attrs: Attrs = {}): Y.XmlElement =>
  element('paragraph', attrs, [textNode(text)]);

export const block = (bid: string, text: string, attrs: Attrs = {}): Y.XmlElement =>
  paragraph(text, { [BLOCK_ID_ATTR]: bid, ...attrs });

export const appendBlock = (doc: Y.Doc, el: Y.XmlElement): void => {
  fragmentOf(doc).insert(fragmentOf(doc).length, [el]);
};

/** Runs `fn` in one transaction and returns the Yjs update it produced (undefined if nothing changed). */
export const captureUpdate = (doc: Y.Doc, fn: () => void, origin?: unknown): Uint8Array | undefined => {
  let captured: Uint8Array | undefined;
  const onUpdate = (u: Uint8Array): void => {
    captured = captured === undefined ? u : Y.mergeUpdates([captured, u]);
  };
  doc.on('update', onUpdate);
  try {
    doc.transact(fn, origin);
  } finally {
    doc.off('update', onUpdate);
  }
  return captured;
};

export const cloneDoc = (doc: Y.Doc): Y.Doc => {
  const copy = newDoc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
};

export const topBlocks = (doc: Y.Doc): readonly (Y.XmlElement | Y.XmlText)[] =>
  fragmentOf(doc).toArray() as (Y.XmlElement | Y.XmlText)[];

export const blockByBid = (doc: Y.Doc, bid: string): Y.XmlElement | undefined =>
  topBlocks(doc).find((b): b is Y.XmlElement => b instanceof Y.XmlElement && b.getAttribute(BLOCK_ID_ATTR) === bid);

/** The XmlText holding the characters of the first text child of a block. */
export const textOf = (el: Y.XmlElement): Y.XmlText | undefined =>
  el.toArray().find((c): c is Y.XmlText => c instanceof Y.XmlText);

/** Like `blockByBid` but throws, so callers need no non-null assertions. */
export const requireBlock = (doc: Y.Doc, bid: string): Y.XmlElement => {
  const b = blockByBid(doc, bid);
  if (!b) throw new Error(`No block with bid "${bid}"`);
  return b;
};

export const requireText = (doc: Y.Doc, bid: string): Y.XmlText => {
  const t = textOf(requireBlock(doc, bid));
  if (!t) throw new Error(`Block "${bid}" has no text`);
  return t;
};

export const mustCapture = (doc: Y.Doc, fn: () => void, origin?: unknown): Uint8Array => {
  const u = captureUpdate(doc, fn, origin);
  if (!u) throw new Error('The edit produced no update');
  return u;
};
