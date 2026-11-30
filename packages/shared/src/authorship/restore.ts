import * as Y from 'yjs';
import { textsOf, walkText } from '../doc/walk';
import type { AuthorRun, Override } from './authorship';

/**
 * A restored version re-creates its text as new characters. This maps each of them back to the author
 * and time it had in the old version, so history still says who wrote what.
 * `runs` are the old version's authorship runs in document order; the restored fragment has the same text.
 */
export const restoreOverrides = (restored: Y.XmlFragment, runs: readonly AuthorRun[]): readonly Override[] => {
  const perChar: { authorId: string | undefined; at: number | undefined }[] = [];
  for (const r of runs) for (let i = 0; i < r.text.length; i++) perChar.push({ authorId: r.authorId, at: r.at });
  const out: Override[] = [];
  let pos = 0;
  for (const { text } of textsOf(restored)) {
    for (const seg of walkText(text)) {
      for (let i = 0; i < seg.text.length; i++, pos++) {
        const who = perChar[pos];
        if (!who?.authorId || who.at === undefined) continue;
        const clock = seg.clock + i;
        const last = out[out.length - 1];
        if (last && last.client === seg.client && last.to === clock && last.authorId === who.authorId && last.at === who.at) out[out.length - 1] = { ...last, to: clock + 1 };
        else out.push({ client: seg.client, from: clock, to: clock + 1, authorId: who.authorId, at: who.at });
      }
    }
  }
  return out;
};
