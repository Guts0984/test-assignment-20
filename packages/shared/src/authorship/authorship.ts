import * as Y from 'yjs';
import { textsOf, walkText } from '../doc/walk';

/** A contiguous run of Yjs clocks of one client, written by one author at one time. */
export type AuthoredRange = {
  readonly from: number;
  readonly to: number; // exclusive
  readonly authorId: string;
  readonly at: number;
};

export type AuthorshipIndex = ReadonlyMap<number, readonly AuthoredRange[]>;

export const emptyIndex: AuthorshipIndex = new Map();

export type LoggedUpdate = { readonly authorId: string; readonly at: number; readonly update: Uint8Array };

const structLength = (s: { length: number }): number => s.length;

/** Records which clocks of which client a logged update introduced, and who wrote it. */
export const indexUpdate = (index: AuthorshipIndex, u: LoggedUpdate): AuthorshipIndex => {
  const next = new Map(index);
  const { structs } = Y.decodeUpdate(u.update);
  for (const s of structs) {
    if (s instanceof Y.Skip) continue;
    const list = next.get(s.id.client) ?? [];
    const range: AuthoredRange = { from: s.id.clock, to: s.id.clock + structLength(s), authorId: u.authorId, at: u.at };
    const last = list[list.length - 1];
    if (last && last.to === range.from && last.authorId === range.authorId && last.at === range.at) {
      next.set(s.id.client, [...list.slice(0, -1), { ...last, to: range.to }]);
    } else {
      next.set(s.id.client, [...list, range]);
    }
  }
  return next;
};

export const indexLog = (log: readonly LoggedUpdate[], start: AuthorshipIndex = emptyIndex): AuthorshipIndex =>
  log.reduce(indexUpdate, start);

/** Server-written re-attributions (accepted suggestions, restored versions); they win over the log. */
export type Override = { readonly client: number; readonly from: number; readonly to: number; readonly authorId: string; readonly at: number };

export const applyOverrides = (index: AuthorshipIndex, overrides: readonly Override[]): AuthorshipIndex => {
  const next = new Map(index);
  for (const o of overrides) {
    const list = next.get(o.client) ?? [];
    const out: AuthoredRange[] = [];
    for (const r of list) {
      if (r.to <= o.from || r.from >= o.to) {
        out.push(r);
        continue;
      }
      if (r.from < o.from) out.push({ ...r, to: o.from });
      if (r.to > o.to) out.push({ ...r, from: o.to });
    }
    out.push({ from: o.from, to: o.to, authorId: o.authorId, at: o.at });
    out.sort((a, b) => a.from - b.from);
    next.set(o.client, out);
  }
  return next;
};

export type AuthorRun = {
  readonly bid: string | undefined;
  readonly text: string;
  readonly authorId: string | undefined;
  readonly at: number | undefined;
};

const lookup = (list: readonly AuthoredRange[] | undefined, clock: number): AuthoredRange | undefined => {
  if (!list) return undefined;
  let lo = 0;
  let hi = list.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = list[mid];
    if (!r) return undefined;
    if (clock < r.from) hi = mid - 1;
    else if (clock >= r.to) lo = mid + 1;
    else return r;
  }
  return undefined;
};

/** Author and time of every fragment of the current text, merged where they are equal. */
export const authorshipRuns = (fragment: Y.XmlFragment, index: AuthorshipIndex): readonly AuthorRun[] => {
  const runs: AuthorRun[] = [];
  const push = (r: AuthorRun): void => {
    const last = runs[runs.length - 1];
    if (last && last.bid === r.bid && last.authorId === r.authorId && last.at === r.at) {
      runs[runs.length - 1] = { ...last, text: last.text + r.text };
    } else runs.push(r);
  };
  for (const { bid, text } of textsOf(fragment)) {
    for (const seg of walkText(text)) {
      const list = index.get(seg.client);
      for (let i = 0; i < seg.text.length; i++) {
        const r = lookup(list, seg.clock + i);
        push({ bid, text: seg.text[i] ?? '', authorId: r?.authorId, at: r?.at });
      }
    }
  }
  return runs;
};

/** JSON-safe form stored next to a snapshot. */
export const serializeIndex = (index: AuthorshipIndex): readonly [number, readonly AuthoredRange[]][] =>
  [...index.entries()].sort(([a], [b]) => a - b);

export const deserializeIndex = (data: readonly [number, readonly AuthoredRange[]][]): AuthorshipIndex => new Map(data);
