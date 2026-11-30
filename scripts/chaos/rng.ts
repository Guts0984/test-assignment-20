/** A tiny deterministic generator: the same seed gives the same scenario. */
export const lcg = (seed: number) => {
  let s = seed >>> 0;
  const next = (): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const int = (n: number): number => Math.floor(next() * n);
  const hex = (n: number): string => Array.from({ length: n }, () => int(16).toString(16)).join('');
  return {
    next, int,
    chance: (p: number): boolean => next() < p,
    uuid: (): string => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`,
    shuffle: <T>(xs: readonly T[]): T[] => xs.map((x) => ({ x, k: next() })).sort((a, b) => a.k - b.k).map((e) => e.x),
  };
};

export type Rng = ReturnType<typeof lcg>;
