import type { LoginInput, RegisterInput, Session, User } from '@docs/shared/schemas/auth';
import { api, must, refreshSession } from '@/shared/api';
import { setAccessToken } from '@/shared/api';
import { setSession } from '../model/session-store';

const open = (s: Session): User => {
  setAccessToken(s.accessToken);
  setSession({ status: 'authenticated', user: s.user });
  return s.user;
};

export const login = async (input: LoginInput): Promise<User> => open(must(await api.POST('/api/auth/login', { body: input })) as Session);
export const register = async (input: RegisterInput): Promise<User> => open(must(await api.POST('/api/auth/register', { body: input })) as Session);

export const logout = async (): Promise<void> => {
  await api.POST('/api/auth/logout');
  setAccessToken(undefined);
  setSession({ status: 'anonymous' });
};

/** On page load: the refresh cookie (if any) yields an access token, then we learn who the user is. */
export const restoreSession = async (): Promise<void> => {
  if (!(await refreshSession())) return setSession({ status: 'anonymous' });
  const me = await api.GET('/api/me');
  setSession(me.data ? { status: 'authenticated', user: me.data as User } : { status: 'anonymous' });
};

export const requestPasswordReset = async (email: string): Promise<void> => void must(await api.POST('/api/auth/password-reset', { body: { email } }));
export const confirmPasswordReset = async (token: string, password: string): Promise<void> => void must(await api.POST('/api/auth/password-reset/confirm', { body: { token, password } }));
