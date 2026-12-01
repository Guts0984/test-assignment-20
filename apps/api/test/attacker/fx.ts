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

/** The confirmation link's token as the person would get it: from the mailbox (Mailpit's API). */
const tokenFromMailbox = async (email: string): Promise<string | undefined> => {
  const mailpit = process.env.MAILPIT_API_URL ?? 'http://localhost:8025';
  for (let i = 0; i < 40; i++) {
    const found = (await (await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)).json()) as { messages?: { ID: string }[] };
    const id = found.messages?.[0]?.ID;
    if (id) {
      const msg = (await (await fetch(`${mailpit}/api/v1/message/${id}`)).json()) as { Text?: string };
      const m = /verify-email\?token=([A-Za-z0-9_-]+)/.exec(msg.Text ?? '');
      if (m?.[1]) return m[1];
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return undefined;
};

/** The token of the newest confirmation mail for an address: the test-only route when it exists (TEST_HOOKS=1), else the mailbox. */
export const verificationToken = async (baseUrl: string, email: string): Promise<string> => {
  const res = await createClient(baseUrl).get<{ token: string }>(`/api/test/verification-token?email=${encodeURIComponent(email)}`);
  if (res.status === 200) return res.body.token;
  const mailed = await tokenFromMailbox(email);
  if (!mailed) throw new Error(`no verification token for ${email}: the test route answered ${res.status} and no mail arrived`);
  return mailed;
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
