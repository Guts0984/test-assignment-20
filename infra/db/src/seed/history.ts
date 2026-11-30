import * as Y from 'yjs';
import { emptyIndex, indexUpdate, serializeIndex, type AuthorshipIndex } from '@docs/shared/authorship/authorship';
import { captureUpdate, element, fragmentOf, newDoc, textNode, textOf, topBlocks } from '@docs/shared/doc/build';
import { plainText, readNode } from '@docs/shared/doc/model';
import { MARK_INSERT } from '@docs/shared/doc/schema';
import { createAnchor } from '@docs/shared/anchors/anchors';
import { applyDecision } from '@docs/shared/suggestions/decide';
import { makeBlock, randomKind, sentence } from './content';
import type { Rng } from './rng';
import type { Row } from './types';

export type PageSeed = {
  readonly pageId: string;
  readonly teamId: string;
  readonly ownerId: string;
  /** Other users who may edit, comment or only view. */
  readonly editors: readonly string[];
  readonly commenters: readonly string[];
  readonly banned: boolean;
  readonly protect: boolean;
  readonly suggest: boolean;
  readonly comment: boolean;
  readonly mention: { readonly userId: string; readonly name: string } | undefined;
  readonly edits: number;
  readonly baseTime: number;
};

export type Allocator = { readonly nextClientId: () => number };

export type PageHistory = {
  readonly updates: Row[];
  readonly clients: Row[];
  readonly snapshots: Row[];
  readonly versions: Row[];
  readonly sections: Row[];
  readonly sectionEditors: Row[];
  readonly suggestions: Row[];
  readonly threads: Row[];
  readonly comments: Row[];
  readonly mentions: Row[];
  readonly bodyText: string;
};

const STEP_MS = 47_000;

/** Builds one page's document the way real clients and the server would: one logged update per edit. */
export const buildHistory = (p: PageSeed, rng: Rng, alloc: Allocator): PageHistory => {
  const doc = newDoc();
  const h: Omit<PageHistory, 'bodyText'> = { updates: [], clients: [], snapshots: [], versions: [], sections: [], sectionEditors: [], suggestions: [], threads: [], comments: [], mentions: [] };
  const clientIds = new Map<string, number>();
  const clientOf = (userId: string): number => {
    const known = clientIds.get(userId);
    if (known !== undefined) return known;
    const id = alloc.nextClientId();
    clientIds.set(userId, id);
    h.clients.push({ yjs_client_id: id, doc_id: p.pageId, user_id: userId, tab_id: rng.uuid(), created_at: new Date(p.baseTime) });
    return id;
  };
  let seq = 0;
  let index: AuthorshipIndex = emptyIndex;
  const at = (): Date => new Date(p.baseTime + seq * STEP_MS);

  const commit = (userId: string, kind: 'client' | 'server', fn: () => void): number | undefined => {
    doc.clientID = clientOf(userId);
    const update = captureUpdate(doc, fn);
    if (!update) return undefined;
    seq += 1;
    h.updates.push({
      doc_id: p.pageId, seq, client_id: rng.uuid(), client_update_id: rng.uuid(), author_id: userId, yjs_client_id: doc.clientID,
      lease_epoch: 0, acl_version: 0, kind, payload: update, created_at: at(),
    });
    index = indexUpdate(index, { authorId: userId, at: at().getTime(), update });
    return seq;
  };

  const protectedBids = new Set<string>();
  const freeBlocks = (): Y.XmlElement[] => topBlocks(doc).filter((b): b is Y.XmlElement => b instanceof Y.XmlElement && !protectedBids.has(String(b.getAttribute('bid'))) && textOf(b) !== undefined);
  const editorsForPlain = p.banned ? [] : p.editors;
  const authors = [p.ownerId, ...editorsForPlain];
  let bidCounter = 0;
  const nextBid = (): string => `b${++bidCounter}`;

  commit(p.ownerId, 'client', () => {
    for (let i = 0; i < rng.int(3, 6); i++) fragmentOf(doc).insert(fragmentOf(doc).length, [makeBlock(rng, nextBid(), i === 0 ? 'heading' : randomKind(rng))]);
  });

  const editOnce = (): void => {
    const who = rng.pick(authors);
    const isOwner = who === p.ownerId;
    const targets = isOwner ? topBlocks(doc).filter((b): b is Y.XmlElement => b instanceof Y.XmlElement && textOf(b) !== undefined) : freeBlocks();
    const target = targets.length > 0 ? rng.pick(targets) : undefined;
    const r = rng.next();
    commit(who, 'client', () => {
      if (target && r < 0.55) {
        const t = textOf(target);
        t?.insert(t.length, ` ${sentence(rng, rng.int(3, 7))}`);
      } else if (target && r < 0.7) {
        const t = textOf(target);
        if (t && t.length > 12) t.delete(rng.int(0, t.length - 6), rng.int(1, 5));
      } else if (target && r < 0.8) {
        const t = textOf(target);
        if (t && t.length > 6) t.format(0, rng.int(2, 5), { bold: {} });
      } else if (!isOwner || r < 0.95) {
        fragmentOf(doc).insert(fragmentOf(doc).length, [makeBlock(rng, nextBid(), randomKind(rng))]);
      }
    });
  };

  const total = p.edits;
  for (let i = 0; i < Math.floor(total / 2); i++) editOnce();

  if (p.mention) {
    const target = freeBlocks().find((b) => b.nodeName === 'paragraph');
    if (target) {
      const mid = `m-${p.pageId.slice(0, 8)}`;
      const s = commit(p.ownerId, 'client', () => target.insert(target.length, [element('mention', { mid, userId: p.mention?.userId ?? '', label: p.mention?.name ?? '' }), textNode(' ')]));
      if (s !== undefined) h.mentions.push({ doc_id: p.pageId, mention_id: mid, recipient_id: p.mention.userId, first_seq: s, created_at: at() });
    }
  }

  if (p.protect) {
    const tops = topBlocks(doc).filter((b): b is Y.XmlElement => b instanceof Y.XmlElement);
    const start = rng.int(0, Math.max(0, tops.length - 2));
    const span = tops.slice(start, start + 2);
    const sid = rng.uuid();
    const s = commit(p.ownerId, 'client', () => span.forEach((b) => b.setAttribute('sid', sid)));
    if (s !== undefined) {
      span.forEach((b) => protectedBids.add(String(b.getAttribute('bid'))));
      h.sections.push({ id: sid, doc_id: p.pageId, created_by: p.ownerId, from_seq: s, to_seq: null, created_at: at() });
      const allowed = p.editors[0];
      if (allowed) h.sectionEditors.push({ section_id: sid, user_id: allowed });
    }
  }

  const suggester = p.editors[0];
  if (p.suggest && suggester) {
    const target = freeBlocks().find((b) => b.nodeName === 'paragraph');
    if (target) {
      const sid = rng.uuid();
      const s = commit(suggester, 'client', () => {
        const t = textOf(target);
        t?.insert(t.length, ` ${sentence(rng, 4)}`, { [MARK_INSERT]: { sid, author: suggester } });
      });
      if (s !== undefined) {
        let state: 'open' | 'accepted' | 'rejected' = 'open';
        let decidedSeq: number | null = null;
        const roll = rng.next();
        if (roll < 0.35 || roll > 0.7) {
          const decision = roll < 0.35 ? 'accept' : 'reject';
          const d = commit(p.ownerId, 'server', () => void applyDecision(fragmentOf(doc), sid, decision));
          if (d !== undefined) {
            state = decision === 'accept' ? 'accepted' : 'rejected';
            decidedSeq = d;
          }
        }
        h.suggestions.push({
          id: sid, doc_id: p.pageId, author_id: suggester, state, decided_by: state === 'open' ? null : p.ownerId,
          decided_at: state === 'open' ? null : at(), decided_seq: decidedSeq, created_seq: s, created_at: at(),
        });
      }
    }
  }

  if (p.comment) {
    const commenters = [p.ownerId, ...p.editors, ...p.commenters];
    const target = freeBlocks().find((b) => (textOf(b)?.length ?? 0) > 20);
    const t = target ? textOf(target) : undefined;
    if (target && t) {
      const from = rng.int(0, 5);
      const to = from + rng.int(5, 12);
      const anchor = createAnchor(t, from, Math.min(to, t.length));
      if (anchor.ok) {
        const threadId = rng.uuid();
        const author = rng.pick(commenters);
        const quote = t.toString().slice(from, Math.min(to, t.length));
        const detach = rng.chance(0.25);
        let detachedAt: number | null = null;
        if (detach) detachedAt = commit(p.ownerId, 'client', () => t.delete(from, Math.min(to, t.length) - from)) ?? null;
        const state = detachedAt !== null ? 'detached' : rng.chance(0.3) ? 'resolved' : 'open';
        h.threads.push({
          id: threadId, doc_id: p.pageId, state, anchor_start: anchor.value.start, anchor_end: anchor.value.end, quote, created_by: author,
          created_at: at(), resolved_by: state === 'resolved' ? p.ownerId : null, detached_at_seq: detachedAt,
        });
        for (let c = 0; c < rng.int(1, 3); c++) h.comments.push({ id: rng.uuid(), thread_id: threadId, author_id: rng.pick(commenters), body: sentence(rng, 6), created_at: new Date(at().getTime() + c * 1000) });
      }
    }
  }

  for (let i = Math.floor(total / 2); i < total; i++) editOnce();

  const head = seq;
  if (head > 3) {
    const cut = rng.int(2, head - 1);
    const mid = createDocUpTo(h.updates, cut);
    h.snapshots.push({ doc_id: p.pageId, up_to_seq: cut, state: Y.encodeStateAsUpdate(mid), authorship: serializeIndexAt(h.updates, cut), created_at: new Date(p.baseTime + cut * STEP_MS) });
  }
  h.versions.push({ id: rng.uuid(), doc_id: p.pageId, up_to_seq: Math.max(1, Math.floor(head / 2)), kind: 'auto', label: null, created_by: null, created_at: new Date(p.baseTime + head * STEP_MS) });
  if (head > 2) h.versions.push({ id: rng.uuid(), doc_id: p.pageId, up_to_seq: head, kind: 'manual', label: 'Reviewed', created_by: p.ownerId, created_at: new Date(p.baseTime + head * STEP_MS) });

  const bodyText = topBlocks(doc).map((b) => (b instanceof Y.XmlElement || b instanceof Y.XmlText ? plainText(readNode(b)) : '')).join('\n');
  return { ...h, bodyText };
};

const createDocUpTo = (updates: readonly Row[], upTo: number): Y.Doc => {
  const d = newDoc();
  for (const u of updates) if ((u.seq as number) <= upTo) Y.applyUpdate(d, u.payload as Uint8Array);
  return d;
};

const serializeIndexAt = (updates: readonly Row[], upTo: number) => {
  let idx: AuthorshipIndex = emptyIndex;
  for (const u of updates) {
    if ((u.seq as number) > upTo) break;
    idx = indexUpdate(idx, { authorId: u.author_id as string, at: (u.created_at as Date).getTime(), update: u.payload as Uint8Array });
  }
  return serializeIndex(idx);
};
