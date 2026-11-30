import * as Y from 'yjs';
import { SECTION_ATTR } from '../doc/schema';
import type { Rejection, Sender } from './types';

export type SectionGuard = {
  /** Top-level block (by item id) -> section id, for blocks protected before the update. */
  readonly protectedBefore: ReadonlyMap<string, string>;
  readonly protections: ReadonlyMap<string, ReadonlySet<string>>;
  readonly sender: Sender;
};

export const itemKey = (i: Y.Item): string => `${i.id.client}:${i.id.clock}`;

const sidOf = (n: unknown): string | undefined => {
  if (!(n instanceof Y.XmlElement)) return undefined;
  const v = n.getAttribute(SECTION_ATTR) as unknown;
  return typeof v === 'string' ? v : undefined;
};

export const protectedBlocks = (
  fragment: Y.XmlFragment,
  protections: ReadonlyMap<string, ReadonlySet<string>>,
): ReadonlyMap<string, string> => {
  const out = new Map<string, string>();
  for (const child of fragment.toArray()) {
    const sid = sidOf(child);
    if (sid !== undefined && protections.has(sid) && child._item) out.set(itemKey(child._item), sid);
  }
  return out;
};

export const mayEditSection = (g: SectionGuard, sid: string): boolean =>
  g.sender.role === 'owner' || (g.protections.get(sid)?.has(g.sender.userId) ?? false);

const deny = (message: string): Rejection => ({ code: 'SECTION_PROTECTED', message });

/** The top-level child of `fragment` that contains `target` (or is `target`). */
export const topLevelItem = (target: Y.AbstractType<unknown>, fragment: Y.XmlFragment): Y.Item | null => {
  let cur: Y.AbstractType<unknown> = target;
  for (let guard = 0; guard < 10_000; guard++) {
    const item = cur._item;
    if (!item) return null;
    if (item.parent === fragment) return item;
    if (!(item.parent instanceof Y.AbstractType)) return null;
    cur = item.parent as Y.AbstractType<unknown>;
  }
  return null;
};

export type Analysis = { readonly violation: Rejection | undefined; readonly touched: ReadonlyMap<string, Y.Item> };

type AnyEvent = Y.YEvent<Y.AbstractType<unknown>>;

/**
 * Walks the change events of a scratch document that had the update applied and reports the first
 * change the sender may not make: inside a protected block, deleting one, changing a section id, or
 * inserting a block into the middle of a section. All of the update is rejected on any violation.
 */
export const analyzeEvents = (events: readonly AnyEvent[], fragment: Y.XmlFragment, g: SectionGuard): Analysis => {
  const touched = new Map<string, Y.Item>();
  const isOwner = g.sender.role === 'owner';

  for (const ev of events) {
    if (ev.target === fragment) {
      const { added, deleted } = ev.changes;
      for (const item of deleted) {
        const sid = g.protectedBefore.get(itemKey(item));
        if (sid !== undefined && !mayEditSection(g, sid)) return { violation: deny('Update deletes a protected section'), touched };
      }
      const children = fragment.toArray();
      for (const item of added) {
        if (!(item.content instanceof Y.ContentType)) continue;
        const node = item.content.type;
        touched.set(itemKey(item), item);
        const ownSid = sidOf(node);
        const idx = children.indexOf(node as Y.XmlElement);
        const prev = idx > 0 ? sidOf(children[idx - 1]) : undefined;
        const next = idx >= 0 && idx < children.length - 1 ? sidOf(children[idx + 1]) : undefined;
        const inside = prev !== undefined && prev === next && g.protections.has(prev) ? prev : undefined;
        if (inside !== undefined) {
          if (!mayEditSection(g, inside)) return { violation: deny('Update inserts a block into a protected section'), touched };
          if (ownSid !== inside) return { violation: deny('A block inserted into a section must belong to it'), touched };
        } else if (ownSid !== undefined && !isOwner) {
          return { violation: deny('Only the page owner can create protected sections'), touched };
        }
      }
      continue;
    }

    const top = topLevelItem(ev.target, fragment);
    if (!top) continue;
    const key = itemKey(top);
    touched.set(key, top);
    const sid = g.protectedBefore.get(key);
    if (sid !== undefined && !mayEditSection(g, sid)) {
      return { violation: deny('Update changes a protected section'), touched };
    }
    if (ev.target instanceof Y.XmlElement && ev.changes.keys.has(SECTION_ATTR) && !isOwner) {
      return { violation: deny('Only the page owner can change section protection'), touched };
    }
  }
  return { violation: undefined, touched };
};
