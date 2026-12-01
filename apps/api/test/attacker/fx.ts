import { randomUUID } from 'node:crypto';
import type { Session } from '@docs/shared/schemas/auth';
import { createClient, type Client } from './client';

export const PASSWORD = 'correct-horse-battery';

export type TestUser = {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly token: string;
  /** A client that is already authenticated as this user (own cookie jar, own source ip if given). */
  readonly client: Client;
};

const suffix = (): string => randomUUID().slice(0, 8);

/** The token from the newest confirmation mail queued for an address (a test-only route: TEST_HOOKS=1). */
export const verificationToken = async (baseUrl: string, email: string): Promise<string> => {
  const res = await createClient(baseUrl).get<{ token: string }>(`/api/test/verification-token?email=${encodeURIComponent(email)}`);
  if (res.status !== 200) throw new Error(`no verification token for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.token;
};

/** Registers a fresh user through the real API: ask, read the mailed token, verify. Each test creates only the users it needs. */
export const registerUser = async (baseUrl: string, opts: { name?: string; ip?: string; email?: string } = {}): Promise<TestUser> => {
  const anon = createClient(baseUrl, opts.ip ? { ip: opts.ip } : {});
  const name = opts.name ?? `User ${suffix()}`;
  const email = opts.email ?? `u-${suffix()}@example.test`;
  const asked = await anon.post('/api/auth/register', { email, password: PASSWORD, name });
  if (asked.status !== 202) throw new Error(`register failed: ${asked.status} ${JSON.stringify(asked.body)}`);
  const res = await anon.post<Session>('/api/auth/verify-email', { token: await verificationToken(baseUrl, email), password: PASSWORD });
  if (res.status !== 200) throw new Error(`verify failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { id: res.body.user.id, email, name, token: res.body.accessToken, client: anon.as(res.body.accessToken) };
};

export type World = { readonly owner: TestUser; readonly teamId: string; readonly pageId: string };

/** One team, its owner, and one private page owned by them. */
export const makeWorld = async (baseUrl: string): Promise<World> => {
  const owner = await registerUser(baseUrl, { name: 'Owner' });
  const team = await owner.client.post<{ id: string }>('/api/teams', { name: `Team ${suffix()}` });
  const page = await owner.client.post<{ id: string }>(`/api/teams/${team.body.id}/pages`, { title: 'Doc' });
  return { owner, teamId: team.body.id, pageId: page.body.id };
};

/** Adds `user` to the team through the real invitation flow (read from the outbox, as the worker would). */
export const joinTeam = async (
  pool: { query: (sql: string, values: unknown[]) => Promise<{ rows: { payload: { token: string } }[] }> },
  owner: TestUser,
  teamId: string,
  user: TestUser,
): Promise<void> => {
  const inv = await owner.client.post(`/api/teams/${teamId}/invitations`, { email: user.email });
  if (inv.status !== 201) throw new Error(`invite failed: ${inv.status} ${JSON.stringify(inv.body)}`);
  const row = await pool.query("SELECT payload FROM outbox WHERE kind = 'invitation-email' AND payload->>'email' = $1 AND payload->>'teamId' = $2 ORDER BY id DESC LIMIT 1", [user.email, teamId]);
  const res = await user.client.post('/api/invitations/accept', { token: row.rows[0]?.payload.token });
  if (res.status !== 200) throw new Error(`accept failed: ${res.status}`);
};

/** After the injected clock has been moved, old access tokens are expired: log in again for a fresh one. */
export const relogin = async (baseUrl: string, user: TestUser): Promise<TestUser> => {
  const anon = createClient(baseUrl);
  const res = await anon.post<Session>('/api/auth/login', { email: user.email, password: PASSWORD });
  if (res.status !== 200) throw new Error(`login failed: ${res.status}`);
  return { ...user, token: res.body.accessToken, client: anon.as(res.body.accessToken) };
};
