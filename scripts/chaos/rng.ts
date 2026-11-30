/** A tiny deterministic generator: the same seed gives the same scenario. */
export const lcg = (seed: number) => {
  let s = seed >>> 0;
  const next = (): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  return { next, int: (n: number): number => Math.floor(next() * n), chance: (p: number): boolean => next() < p };
};
