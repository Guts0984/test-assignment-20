import type * as Y from 'yjs';
import { readBlocks, type NodeModel } from '../doc/model';
import { parseDocMentions, type DocMention } from './parse';

type PmLike = { type: string; attrs: Readonly<Record<string, unknown>>; content: PmLike[] };

const toPm = (n: NodeModel): PmLike | undefined => (n.kind === 'text' ? undefined : { type: n.type, attrs: n.attrs, content: n.children.flatMap((c) => { const p = toPm(c); return p ? [p] : []; }) });

/** Every valid mention atom currently in the document. */
export const mentionsOfFragment = (fragment: Y.XmlFragment): readonly DocMention[] =>
  parseDocMentions({ type: 'doc', content: readBlocks(fragment).flatMap((b) => { const p = toPm(b); return p ? [p] : []; }) });
