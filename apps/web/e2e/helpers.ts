import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

const run = promisify(execFile);
export const BASE = process.env.E2E_BASE ?? 'http://localhost:8080';
export const MAILPIT = process.env.MAILPIT_API_URL ?? 'http://localhost:8025';
export const PROJECT = process.env.E2E_PROJECT ?? 'docs';
export const PASSWORD = 'correct-horse-battery';

export type User = { id: string; name: string; email: string; token: string };
type Session = { accessToken: string; user: { id: string } };

const call = async <T>(method: string, path: string, token: string | undefined, body?: unknown): Promise<{ status: number; body: T }> => {
  const res = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
};
export const api = call;

let counter = 0;
export const unique = (): string => `${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
export const newEmail = (name: string): string => `${name.toLowerCase()}-${unique()}@example.test`;

/** A person with a confirmed address. The real mail path has its own spec (account.spec.ts); here the test hook gives the token. */
export const newUser = async (name: string): Promise<User> => {
  const email = newEmail(name);
  const r = await call<unknown>('POST', '/api/auth/register', undefined, { email, password: PASSWORD, name });
  if (r.status !== 202) throw new Error(`register failed: ${r.status} ${JSON.stringify(r.body)}`);
  const t = await call<{ token: string }>('GET', `/api/test/verification-token?email=${encodeURIComponent(email)}`, undefined);
  const s = await call<Session>('POST', '/api/auth/verify-email', undefined, { token: t.body.token, password: PASSWORD });
  if (s.status >= 300) throw new Error(`verification failed: ${s.status} ${JSON.stringify(s.body)}`);
  return { id: s.body.user.id, name, email, token: s.body.accessToken };
};

/** The first link with a token in the newest mail to this address whose subject matches, as the person would find it in the mailbox. */
export const mailedLink = async (email: string, path: string): Promise<string> => {
  let link = '';
  await expect.poll(async () => {
    const found = (await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)).json()) as { messages?: { ID: string }[] };
    for (const { ID } of found.messages ?? []) {
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${ID}`)).json()) as { Text?: string };
      link = new RegExp(`https?://\\S+${path}\\?token=[A-Za-z0-9_-]+`).exec(msg.Text ?? '')?.[0] ?? link;
    }
    return link;
  }, { timeout: 30_000, message: `a mail with ${path} for ${email}` }).not.toBe('');
  return link;
};

/** `members` join through the invitation that arrives by mail. */
export const makeTeam = async (owner: User, members: readonly User[]): Promise<string> => {
  const team = await call<{ id: string }>('POST', '/api/teams', owner.token, { name: `Team ${unique()}` });
  for (const m of members) {
    expect((await call('POST', `/api/teams/${team.body.id}/invitations`, owner.token, { email: m.email })).status).toBe(201);
    const token = new URL(await mailedLink(m.email, '/invitations/accept')).searchParams.get('token');
    expect((await call('POST', '/api/invitations/accept', m.token, { token })).status).toBe(200);
  }
  return team.body.id;
};

export const makePage = async (owner: User, teamId: string, title = 'E2E page'): Promise<string> =>
  (await call<{ id: string }>('POST', `/api/teams/${teamId}/pages`, owner.token, { title })).body.id;

export const share = async (owner: User, pageId: string, user: User, role: 'viewer' | 'commenter' | 'editor'): Promise<void> => {
  expect((await call('PUT', `/api/pages/${pageId}/shares/${user.id}`, owner.token, { role })).status).toBe(204);
};

export type Opened = { ctx: BrowserContext; page: Page };

/** Signs in through the real form, then opens the page and waits until the editor is ready. */
export const openAs = async (browser: Browser, user: User, pageId: string, base = BASE): Promise<Opened> => {
  const ctx = await browser.newContext({ baseURL: base });
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((u) => u.pathname !== '/login');
  await page.goto(`/pages/${pageId}`);
  await ready(page);
  return { ctx, page };
};

/** The editor is there, joined to the server, and everything in it is confirmed. */
export const ready = async (page: Page): Promise<void> => {
  await expect(page.getByTestId('editor')).toBeVisible();
  await saved(page);
};

const indicator = (page: Page) => page.getByTestId('save-indicator');
export const saved = (page: Page) => expect(indicator(page)).toHaveAttribute('data-state', 'saved', { timeout: 30_000 });
export const offline = (page: Page) => expect(indicator(page)).toHaveAttribute('data-state', 'offline', { timeout: 30_000 });

export const outbox = (page: Page): Promise<number | undefined> => page.evaluate(() => window.__testHooks?.outboxSize());
/** How many unconfirmed edits are written to this device (not just in memory), over all tabs. */
export const storedOutbox = (page: Page): Promise<number> =>
  page.evaluate(() => new Promise<number>((resolve, reject) => {
    const open = indexedDB.open('docs-local');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const all = open.result.transaction('docs').objectStore('docs').getAll() as IDBRequest<{ data: { outbox: unknown[] } }[]>;
      all.onsuccess = () => resolve(all.result.reduce((n, r) => n + r.data.outbox.length, 0));
      all.onerror = () => reject(all.error);
    };
  }));

/** Text as drawn, without other people's cursor labels. */
const drawnText = (page: Page, selector: string): Promise<string> =>
  page.getByTestId('editor').evaluate((el, sel) => {
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('.remote-caret, .ProseMirror-separator, .ProseMirror-trailingBreak').forEach((n) => n.remove());
    return sel === '' ? (copy.textContent ?? '') : [...copy.querySelectorAll(sel)].map((n) => n.textContent ?? '').join('');
  }, selector);
export const editorText = (page: Page): Promise<string> => drawnText(page, '');
/** What is currently proposed as an insertion. */
export const suggestedText = (page: Page): Promise<string> => drawnText(page, '[data-suggest-insert]');

/** Focus the editor by its test id (never by clicking pixels or CSS chains) and put the caret at the very end. */
export const caretAtEnd = async (page: Page): Promise<void> => {
  await page.getByTestId('editor').focus();
  await page.keyboard.press('Control+End');
};

export const typeInto = async (page: Page, text: string): Promise<void> => {
  await caretAtEnd(page);
  await page.keyboard.type(text);
};

/** The plain text of the page as the server serves it. */
export const serverText = async (token: string, pageId: string): Promise<string> => {
  const r = await call<{ content: unknown[] }>('GET', `/api/pages/${pageId}/content`, token);
  const flat = (n: unknown): string => {
    const o = n as { runs?: { text: string }[]; children?: unknown[] };
    return (o.runs ?? []).map((x) => x.text).join('') + (o.children ?? []).map(flat).join('');
  };
  return (Array.isArray(r.body.content) ? r.body.content : []).map(flat).join('|');
};

/** The server's document, in the same normalised form as `__testHooks.docJSON()` (test-only route). */
export const serverDoc = async (pageId: string): Promise<string> => (await call<{ xml: string }>('GET', `/api/test/doc/${pageId}`, undefined)).body.xml;
export const docJSON = (page: Page): Promise<unknown> => page.evaluate(() => window.__testHooks?.docJSON());

/**
 * The skill's convergence point: every outbox is empty, every page shows "saved", and every client's document deep-equals
 * the server's. Returns the server's plain text for content assertions.
 */
export const settleAll = async (pages: readonly Page[], token: string, pageId: string): Promise<string> => {
  await expect.poll(async () => {
    const [server, ...clients] = await Promise.all([serverDoc(pageId), ...pages.map(docJSON)]);
    const outboxes = await Promise.all(pages.map(outbox));
    return outboxes.every((n) => n === 0) && clients.every((c) => c === server) ? 'converged' : JSON.stringify({ outboxes, server, clients });
  }, { timeout: 30_000 }).toBe('converged');
  for (const p of pages) await saved(p);
  return serverText(token, pageId);
};

export const once = (text: string, part: string): number => text.split(part).length - 1;

export const compose = (...args: string[]): Promise<unknown> => run('docker', ['compose', '-p', PROJECT, ...args], { timeout: 60_000 });

/** The whole service becomes unreachable (the only entry point is stopped): pages, REST and the realtime connection. */
export const outage = async <T>(during: () => Promise<T>): Promise<T> => {
  await compose('stop', '-t', '0', 'nginx');
  try {
    return await during();
  } finally {
    await compose('start', 'nginx');
    // the entry point is back only once it answers: until then the test's own API reads would hit a closed socket
    await expect.poll(() => fetch(`${BASE}/docs-json`).then((r) => r.status, () => 0), { timeout: 30_000 }).toBe(200);
  }
};

/** Which api copy holds the document's lease right now (read through the admin API, as the admin page does). */
export const ownerCopy = async (pageId: string): Promise<string> => {
  const admin = await call<Session>('POST', '/api/auth/login', undefined, { email: 'admin@example.test', password: 'DemoPass123!' });
  let copy = '';
  await expect.poll(async () => {
    const leases = await call<{ docId: string; holder: string | null }[]>('GET', '/api/admin/leases?limit=100', admin.body.accessToken);
    const holder = Array.isArray(leases.body) ? leases.body.find((l) => l.docId === pageId)?.holder : undefined;
    copy = holder?.split('#')[0] ?? '';
    return copy;
  }, { timeout: 15_000 }).not.toBe('');
  return copy;
};
