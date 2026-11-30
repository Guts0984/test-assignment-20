import { describe, expect, it } from 'vitest';
import { appendBlock, block, fragmentOf, mustCapture, newDoc, requireText } from '../doc/build';
import { applyOverrides, authorshipRuns, deserializeIndex, indexLog, serializeIndex, type LoggedUpdate } from './authorship';

const build = () => {
  const doc = newDoc(1);
  const log: LoggedUpdate[] = [];
  const by = (author: string, client: number, at: number, fn: () => void) => {
    doc.clientID = client;
    log.push({ authorId: author, at, update: mustCapture(doc, fn) });
  };
  const t = () => requireText(doc, 'b1');
  by('ann', 1, 10, () => appendBlock(doc, block('b1', 'Hello')));
  by('bob', 2, 20, () => t().insert(5, ' World'));
  by('ann', 1, 30, () => t().insert(0, '>> '));
  by('bob', 2, 40, () => t().delete(0, 2));
  return { doc, log };
};

const flat = (runs: ReturnType<typeof authorshipRuns>) => runs.map((r) => [r.text, r.authorId, r.at]);

describe('authorship', () => {
  it('knows the author and time of every fragment of the current text', () => {
    const { doc, log } = build();
    expect(flat(authorshipRuns(fragmentOf(doc), indexLog(log)))).toEqual([
      [' ', 'ann', 30],
      ['Hello', 'ann', 10],
      [' World', 'bob', 20],
    ]);
  });

  it('a snapshot index plus the tail equals a full replay', () => {
    const { log } = build();
    const full = serializeIndex(indexLog(log));
    for (let cut = 0; cut <= log.length; cut++) {
      const snap = deserializeIndex(JSON.parse(JSON.stringify(serializeIndex(indexLog(log.slice(0, cut))))));
      expect(serializeIndex(indexLog(log.slice(cut), snap))).toEqual(full);
    }
  });

  it('overrides split ranges precisely and win over the log', () => {
    const { doc, log } = build();
    const idx = applyOverrides(indexLog(log), [{ client: 1, from: 3, to: 5, authorId: 'carl', at: 99 }]);
    const runs = authorshipRuns(fragmentOf(doc), idx);
    expect(runs.filter((r) => r.authorId === 'carl').map((r) => r.text).join('')).toHaveLength(2);
    expect(runs.map((r) => r.text).join('')).toBe(' Hello World');
  });
});
