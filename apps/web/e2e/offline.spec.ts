import { expect, test } from '@playwright/test';
import { BASE, editorText, makePage, makeTeam, newUser, offline, once, openAs, outage, outbox, ready, saved, serverText, settleAll, storedOutbox, typeInto } from './helpers';

test('an edit made without the network survives a reload and reaches the server exactly once', async ({ browser }) => {
  const ann = await newUser('Ann');
  const pageId = await makePage(ann, await makeTeam(ann, []));
  const s = await openAs(browser, ann, pageId);
  await typeInto(s.page, 'online ');
  await saved(s.page);
  await expect.poll(() => s.page.evaluate(async (p) => !!(await caches.match(p)) && !!navigator.serviceWorker.controller, `/pages/${pageId}`)).toBe(true);

  await outage(async () => {
    await offline(s.page);
    await typeInto(s.page, 'offline-edit ');
    await expect.poll(() => outbox(s.page)).toBeGreaterThan(0);
    await expect(s.page.getByTestId('save-indicator')).toContainText('waiting');
    await expect.poll(() => storedOutbox(s.page)).toBeGreaterThan(0);

    await s.page.reload(); // still no network
    await expect(s.page.getByTestId('editor')).toBeVisible();
    await expect.poll(() => editorText(s.page)).toContain('offline-edit');
    expect(await outbox(s.page)).toBeGreaterThan(0);
    await offline(s.page);

    await typeInto(s.page, 'after-reload '); // and it can still be edited
    await expect.poll(() => editorText(s.page)).toContain('after-reload');
    await expect.poll(() => outbox(s.page)).toBeGreaterThan(1);
  });

  const text = await settleAll([s.page], ann.token, pageId);
  expect(await outbox(s.page)).toBe(0);
  await expect(s.page.getByTestId('rejected-notice')).toHaveCount(0);
  for (const part of ['online', 'offline-edit', 'after-reload']) expect(once(text, part), `${part} in "${text}"`).toBe(1);
  await s.ctx.close();
});

test('an edit made without the network in a tab that was then closed is sent by the next tab, once', async ({ browser }) => {
  const ann = await newUser('Ann');
  const pageId = await makePage(ann, await makeTeam(ann, []));
  const s = await openAs(browser, ann, pageId);
  await typeInto(s.page, 'start ');
  await saved(s.page);

  await outage(async () => {
    await offline(s.page);
    await typeInto(s.page, 'closed-tab ');
    await expect.poll(() => storedOutbox(s.page)).toBeGreaterThan(0);
    await s.page.close();
  });

  const next = await s.ctx.newPage();
  await next.goto(`${BASE}/pages/${pageId}`);
  await expect.poll(async () => once(await serverText(ann.token, pageId), 'closed-tab'), { timeout: 30_000 }).toBe(1);
  await ready(next);
  expect(once(await settleAll([next], ann.token, pageId), 'closed-tab')).toBe(1);
  await s.ctx.close();
});
