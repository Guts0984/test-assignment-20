import type { Store } from '@docs/shared/sync-client/types';

/** Writes one at a time, in order; after `close` (which waits for the last one) nothing is written any more, so a closed session can never overwrite the next one's record. */
export const orderedStore = (inner: Store): Store & { readonly close: () => Promise<void> } => {
  let last = Promise.resolve();
  let closed = false;
  return {
    load: inner.load,
    save: (p) => {
      if (closed) return Promise.resolve();
      last = last.then(() => inner.save(p));
      return last;
    },
    close: () => {
      closed = true;
      return last;
    },
  };
};

/** Resolves when `done()` holds (checked now and on every change) or after `ms`, whichever is first. */
export const settledWithin = (ms: number, done: () => boolean, subscribe: (fn: () => void) => () => void): Promise<void> =>
  new Promise((resolve) => {
    if (done()) return resolve();
    const finish = (): void => {
      clearTimeout(timer);
      off();
      resolve();
    };
    const off = subscribe(() => done() && finish());
    const timer = setTimeout(finish, ms);
  });
