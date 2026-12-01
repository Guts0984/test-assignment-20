import * as Y from 'yjs';
import { newDoc } from '../doc/build';
import { FRAGMENT } from '../doc/schema';
import { textsOf, walkText } from '../doc/walk';

export type Change = {
  readonly seq: number;
  readonly authorId: string;
  readonly at: number;
  readonly inserted: string;
  readonly deleted: string;
};

export type LoggedChange = { readonly seq: number; readonly authorId: string; readonly at: number; readonly update: Uint8Array };

type Range = { readonly clock: number; readonly len: number };

const inRanges = (ranges: readonly Range[] | undefined, clock: number): boolean => ranges?.some((r) => clock >= r.clock && clock < r.clock + r.len) ?? false;

/** The characters of `doc` (in document order) that the delete set removes. */
const deletedText = (doc: Y.Doc, ds: ReturnType<typeof Y.decodeUpdate>['ds']): string => {
  let out = '';
  for (const { text } of textsOf(doc.getXmlFragment(FRAGMENT))) {
    for (const seg of walkText(text)) {
      for (let i = 0; i < seg.text.length; i++) if (inRanges(ds.clients.get(seg.client), seg.clock + i)) out += seg.text[i] ?? '';
    }
  }
  return out;
};

/**
 * Who changed what across a run of logged updates, starting from `base` (the document at the earlier
 * version). Text typed is read from the update; text removed is looked up in the document as it was
 * just before, because the CRDT keeps deleted text.
 */
export const summarizeChanges = (base: Y.Doc, log: readonly LoggedChange[]): readonly Change[] => {
  const doc = newDoc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(base));
  const out: Change[] = [];
  for (const entry of log) {
    const { structs, ds } = Y.decodeUpdate(entry.update);
    let inserted = '';
    for (const s of structs) if (s instanceof Y.Item && s.content instanceof Y.ContentString && !s.deleted) inserted += s.content.str;
    const deleted = ds.clients.size > 0 ? deletedText(doc, ds) : '';
    Y.applyUpdate(doc, entry.update);
    if (inserted !== '' || deleted !== '') out.push({ seq: entry.seq, authorId: entry.authorId, at: entry.at, inserted, deleted });
  }
  return out;
};
