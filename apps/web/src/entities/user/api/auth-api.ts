import { userSchema, type LoginInput, type RegisterInput, type Session, type User } from '@docs/shared/schemas/auth';
import { api, must, refreshSession, setAccessToken } from '@/shared/api';
import { forget, recall, remember } from '@/shared/lib';
import { setSession } from '../model/session-store';

const LAST_USER = 'last-user';

const signedIn = (user: User): User => {
  remember(LAST_USER, user);
  setSession({ status: 'authenticated', user });
  return user;
};

const open = (s: Session): User => {
  setAccessToken(s.accessToken);
  return signedIn(s.user);
};

export const login = async (input: LoginInput): Promise<User> => open(must(await api.POST('/api/auth/login', { body: input })));
/** The answer is the same whether or not the address already has an account: the mail says what to do next. */
export const register = async (input: RegisterInput): Promise<void> => void must(await api.POST('/api/auth/register', { body: input }));
export const verifyEmail = async (token: string, password: string): Promise<User> => open(must(await api.POST('/api/auth/verify-email', { body: { token, password } })));

export const signedOut = (): void => {
  forget(LAST_USER);
  setAccessToken(undefined);
  setSession({ status: 'anonymous' });
};

export const logout = async (): Promise<void> => {
  await api.POST('/api/auth/logout').catch(() => undefined);
  signedOut();
};

/**
 * On page load the refresh cookie (if any) yields an access token, then we learn who the user is. Without a network
 * nothing says the session ended, so the last person on this device continues with their local copies.
 */
export const restoreSession = async (): Promise<void> => {
  const refreshed = await refreshSession();
  if (refreshed === 'denied') return signedOut();
  if (refreshed === 'ok') {
    try {
      return void signedIn(must(await api.GET('/api/me')));
    } catch {
      // the server went away between the two calls: fall through to the remembered user
    }
  }
  const last = recall(LAST_USER, userSchema);
  setSession(last ? { status: 'authenticated', user: last } : { status: 'anonymous' });
};

export const requestPasswordReset = async (email: string): Promise<void> => void must(await api.POST('/api/auth/password-reset', { body: { email } }));
export const confirmPasswordReset = async (token: string, password: string): Promise<void> => void must(await api.POST('/api/auth/password-reset/confirm', { body: { token, password } }));
