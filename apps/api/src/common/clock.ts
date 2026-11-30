/** Every time read in domain code goes through a Clock, so tests control lease, version and trash timing. */
export type Clock = { readonly now: () => Date };

export const systemClock: Clock = { now: () => new Date() };

export type OffsetClock = Clock & { readonly advance: (ms: number) => void; readonly set: (ms: number) => void; readonly offsetMs: () => number };

/** A clock that is real time plus an adjustable offset (used only when CLOCK_MODE=controlled). */
export const createOffsetClock = (base: Clock = systemClock): OffsetClock => {
  let offset = 0;
  return {
    now: () => new Date(base.now().getTime() + offset),
    advance: (ms) => {
      offset += ms;
    },
    set: (ms) => {
      offset = ms;
    },
    offsetMs: () => offset,
  };
};
