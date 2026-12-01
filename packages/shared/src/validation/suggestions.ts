import * as Y from 'yjs';
import {
  MARK_DELETE,
  MARK_INSERT,
  SUGGESTED_BLOCK_ATTR,
  SUGGESTED_BLOCK_AUTHOR_ATTR,
} from '../doc/schema';
import { baseView, readBlocks, type Json, type NodeModel } from '../doc/model';
import { err, ok, type Result } from '../result/result';
import type { NewSuggestion, Rejection, Sender } from './types';

export type SuggestionInfo = {
  readonly author: string;
  /** True if its marks name different authors (which no honest client produces). */
  readonly mixed: boolean;
  /** Text currently carrying a suggested-deletion mark for this suggestion. */
  readonly deletedText: string;
};

const asObj = (v: Json | undefined): { sid?: string; author?: string } =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as { sid?: string; author?: string }) : {};

/** Every suggestion id present in the document, with its author. */
export const collectSuggestions = (nodes: readonly NodeModel[]): ReadonlyMap<string, SuggestionInfo> => {
  const out = new Map<string, { author: string; mixed: boolean; deletedText: string }>();
  const touch = (sid: string, author: string): { author: string; mixed: boolean; deletedText: string } => {
    const cur = out.get(sid) ?? { author, mixed: false, deletedText: '' };
    cur.mixed ||= cur.author !== author;
    out.set(sid, cur);
    return cur;
  };
  const walk = (n: NodeModel): void => {
    if (n.kind === 'text') {
      for (const r of n.runs) {
        for (const mark of [MARK_INSERT, MARK_DELETE]) {
          const m = asObj(r.marks[mark]);
          if (m.sid === undefined || m.author === undefined) continue;
          const cur = touch(m.sid, m.author);
          if (mark === MARK_DELETE) cur.deletedText += r.text;
        }
      }
      return;
    }
    const sg = n.attrs[SUGGESTED_BLOCK_ATTR];
    const sga = n.attrs[SUGGESTED_BLOCK_AUTHOR_ATTR];
    if (typeof sg === 'string' && typeof sga === 'string') touch(sg, sga);
    n.children.forEach(walk);
  };
  nodes.forEach(walk);
  return out;
};

const bad = (code: Rejection['code'], message: string) => err<Rejection>({ code, message });

/**
 * Suggestion rules, enforced for every editor:
 *  - a suggestion id that did not exist before must be authored by the sender (no forged authorship);
 *  - the author of an existing suggestion never changes, whoever edits its text or marks;
 *  - under the direct-edit ban, the document without pending suggested insertions must not change,
 *    and other people's suggested deletions must keep exactly the text they cover.
 */
export const checkSuggestionRules = (
  fragment: Y.XmlFragment,
  before: { readonly view: readonly NodeModel[]; readonly suggestions: ReadonlyMap<string, SuggestionInfo> },
  sender: Sender,
  banned: boolean,
): Result<readonly NewSuggestion[], Rejection> => {
  const afterNodes = readBlocks(fragment);
  const after = collectSuggestions(afterNodes);
  const created: NewSuggestion[] = [];

  for (const [sid, info] of after) {
    const known = before.suggestions.get(sid);
    if (info.mixed || (known && known.author !== info.author)) return bad('SUGGESTION_AUTHOR_FORGED', 'The author of a suggestion cannot be changed');
    if (known) continue;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sid)) return bad('INVALID_DOCUMENT_SHAPE', 'A suggestion id must be a UUID');
    if (info.author !== sender.userId) {
      return bad('SUGGESTION_AUTHOR_FORGED', 'A new suggestion must be authored by the sender');
    }
    created.push({ sid, authorId: info.author });
  }

  if (banned && sender.role !== 'owner') {
    if (JSON.stringify(baseView(fragment)) !== JSON.stringify(before.view)) {
      return bad('DIRECT_EDIT_BANNED', 'Direct edits are disabled for this page; propose a suggestion instead');
    }
    for (const [sid, info] of before.suggestions) {
      if (info.author === sender.userId) continue;
      if ((after.get(sid)?.deletedText ?? '') !== info.deletedText) {
        return bad('DIRECT_EDIT_BANNED', "Another person's suggested deletion cannot be changed directly");
      }
    }
  }
  return ok(created);
};
