import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createOffsetClock } from '../../common/clock';
import { createLocalBucket, perWindow } from './token-bucket';

const setup = () => {
  const clock = createOffsetClock({ now: () => new Date(1_700_000_000_000) });
  return { clock, bucket: createLocalBucket(clock) };
};

describe('local token bucket', () => {
  it('allows exactly `capacity` at once and denies the next (no off-by-one)', () => {
    const { bucket } = setup();
    const rule = { capacity: 5, refillPerSec: 1 };
    const results = Array.from({ length: 6 }, () => bucket.consume('k', rule));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, true, true, false]);
    expect(results[5]?.retryAfterMs).toBeGreaterThan(0);
    expect(results[5]?.retryAfterMs).toBeLessThanOrEqual(1000);
  });

  it('refills over time and recovers after the window', () => {
    const { bucket, clock } = setup();
    const rule = perWindow(10, 10); // 10 per 10 s = 1 per second
    for (let i = 0; i < 10; i++) bucket.consume('k', rule);
    expect(bucket.consume('k', rule).allowed).toBe(false);
    clock.advance(999);
    expect(bucket.consume('k', rule).allowed).toBe(false);
    clock.advance(1);
    expect(bucket.consume('k', rule).allowed).toBe(true);
    clock.advance(60_000);
    expect(Array.from({ length: 10 }, () => bucket.consume('k', rule).allowed).every(Boolean)).toBe(true);
    expect(bucket.consume('k', rule).allowed).toBe(false);
  });

  it('keys are independent: one noisy key never affects another', () => {
    const { bucket } = setup();
    const rule = { capacity: 2, refillPerSec: 0.001 };
    for (let i = 0; i < 100; i++) bucket.consume('attacker', rule);
    expect(bucket.consume('victim', rule).allowed).toBe(true);
  });

  it('never allows more than capacity + refill over any interval (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 20 }), fc.double({ min: 0.1, max: 20, noNaN: true }), fc.array(fc.integer({ min: 0, max: 3000 }), { maxLength: 80 }), (capacity, rate, gaps) => {
        const { bucket, clock } = setup();
        let allowed = 0;
        let elapsedMs = 0;
        for (const gap of gaps) {
          clock.advance(gap);
          elapsedMs += gap;
          if (bucket.consume('k', { capacity, refillPerSec: rate }).allowed) allowed++;
        }
        expect(allowed).toBeLessThanOrEqual(capacity + Math.ceil((elapsedMs / 1000) * rate));
      }),
    );
  });

  it('bounds memory under a flood of unique keys', () => {
    const clock = createOffsetClock({ now: () => new Date(1_700_000_000_000) });
    const bucket = createLocalBucket(clock, 1000);
    for (let i = 0; i < 20_000; i++) bucket.consume(`ip-${i}`, { capacity: 1, refillPerSec: 1 });
    expect(bucket.size()).toBeLessThanOrEqual(1000);
  });

  it('failure counters reserve within a window, can be given back, expire after it and can be cleared', () => {
    const { bucket, clock } = setup();
    const tries = (n: number) => Array.from({ length: n }, () => bucket.reserve('f', 3, 10_000).allowed);
    expect(tries(4)).toEqual([true, true, true, false]);
    bucket.release('f');
    expect(tries(2)).toEqual([true, false]);
    clock.advance(10_001);
    expect(tries(4)).toEqual([true, true, true, false]);
    bucket.clear('f');
    expect(tries(1)).toEqual([true]);
  });
});
