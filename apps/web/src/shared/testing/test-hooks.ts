import { publicEnv } from '../config/public-env';

export type TestHooks = {
  docJSON: () => unknown;
  outboxSize: () => number;
  syncState: () => string;
  leaseEpochSeen: () => number;
};

declare global {
  interface Window {
    __testHooks?: TestHooks;
  }
}

/** Only exists when the build was made with NEXT_PUBLIC_TEST_HOOKS=1; production builds never expose it. */
export const installTestHooks = (hooks: TestHooks): (() => void) => {
  if (publicEnv.NEXT_PUBLIC_TEST_HOOKS !== '1' || typeof window === 'undefined') return () => undefined;
  window.__testHooks = hooks;
  return () => {
    if (window.__testHooks === hooks) delete window.__testHooks;
  };
};
