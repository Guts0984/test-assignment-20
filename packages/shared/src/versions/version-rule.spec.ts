import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isVersionDue, nextVersionCheckAt } from './version-rule';

const cfg = { activeMs: 600_000, idleMs: 300_000 };

describe('automatic version rule', () => {
  it('nothing is due without unversioned edits', () => {
    expect(isVersionDue({ firstUnversionedEditAt: undefined, lastEditAt: undefined, now: 9e12 }, cfg)).toBe(false);
  });

  it('is due after 5 minutes of quiet, not before (boundary)', () => {
    const base = { firstUnversionedEditAt: 0, lastEditAt: 100_000 };
    expect(isVersionDue({ ...base, now: 100_000 + 299_999 }, cfg)).toBe(false);
    expect(isVersionDue({ ...base, now: 100_000 + 300_000 }, cfg)).toBe(true);
  });

  it('is due after 10 minutes of continuous editing even without quiet', () => {
    const base = { firstUnversionedEditAt: 0 };
    expect(isVersionDue({ ...base, lastEditAt: 599_999, now: 599_999 }, cfg)).toBe(false);
    expect(isVersionDue({ ...base, lastEditAt: 600_000, now: 600_000 }, cfg)).toBe(true);
  });

  it('nextVersionCheckAt is exactly the first instant isVersionDue turns true', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1e6 }), fc.integer({ min: 0, max: 1e6 }), (a, d) => {
        const c = { firstUnversionedEditAt: a, lastEditAt: a + d };
        const at = nextVersionCheckAt(c, cfg);
        expect(at).toBeDefined();
        if (at === undefined) return;
        expect(isVersionDue({ ...c, now: at }, cfg)).toBe(true);
        expect(isVersionDue({ ...c, now: at - 1 }, cfg)).toBe(false);
      }),
    );
  });
});
