/** The access token lives in memory only (the refresh cookie is httpOnly), so a script cannot read a long-lived credential. */
let token: string | undefined;
const listeners = new Set<() => void>();

export const getAccessToken = (): string | undefined => token;
export const setAccessToken = (next: string | undefined): void => {
  token = next;
  listeners.forEach((l) => l());
};
export const onAccessTokenChange = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
