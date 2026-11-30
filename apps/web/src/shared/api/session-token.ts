/** The access token lives in memory only (the refresh cookie is httpOnly), so a script cannot read a long-lived credential. */
let token: string | undefined;

export const getAccessToken = (): string | undefined => token;
export const setAccessToken = (next: string | undefined): void => {
  token = next;
};
