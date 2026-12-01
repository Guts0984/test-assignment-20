import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { makePage, makeTeam, newUser, offline, once, openAs, outage, outbox, ready, settleAll, storedOutbox, typeInto } from './helpers';

/** "Duplicate tab": the browser copies sessionStorage into the new tab, with the id this tab writes under. */
const duplicate = async (ctx: BrowserContext, page: Page): Promise<Page> => {
  const opening = ctx.waitForEvent('page');
  await page.evaluate(() => void window.open(location.href));
  const copy = await opening;
  await ready(copy);
  return copy;
};
const copiedId = (p: Page): Promise<string | null> => p.evaluate(() => sessionStorage.getItem('tab-id'));

const setup = async (browser: Parameters<typeof openAs>[0]) => {
  const ann = await newUser('Ann');
  const pageId = await makePage(ann, await makeTeam(ann, []));
  const s = await openAs(browser, ann, pageId);
  await typeInto(s.page, 'base ');
  await settleAll([s.page], ann.token, pageId);
  return { ann, pageId, ctx: s.ctx, first: s.page };
};

test('a duplicated tab that starts with the same copied id loses no text, typing at the same time and after a reload', async ({ browser }) => {
  const { ann, pageId, ctx, first } = await setup(browser);
  const id = await copiedId(first);
  const second = await ctx.newPage();
  await second.addInitScript((v) => {
    if (sessionStorage.getItem('tab-id') === null && v) sessionStorage.setItem('tab-id', v);
  }, id);
  await second.goto(`/pages/${pageId}`);
  await ready(second);
  await expect.poll(() => copiedId(second)).not.toBe(id); // it was a copy, and it no longer is

  await typeInto(first, 'one ');
  await settleAll([first, second], ann.token, pageId); // whole words are only compared when they were typed one after the other
  await typeInto(second, 'two ');
  await settleAll([first, second], ann.token, pageId);
  await Promise.all([typeInto(first, 'AAA '), typeInto(second, 'BBB ')]);
  await settleAll([first, second], ann.token, pageId);
  await second.reload();
  await ready(second);
  await Promise.all([typeInto(first, 'CCC '), typeInto(second, 'DDD ')]);
  const text = await settleAll([first, second], ann.token, pageId);
  // interleaved letters of two tabs are fine (the CRDT decides the order); lost letters are not
  for (const [letter, n] of [['A', 3], ['B', 3], ['C', 3], ['D', 3]] as const) expect(once(text, letter), `${letter} in "${text}"`).toBe(n);
  for (const part of ['base', 'one', 'two']) expect(once(text, part), `${part} in "${text}"`).toBe(1);
  await ctx.close();
});

test('two tabs of one duplicated pair edit without the network, one is reloaded, and all their text arrives once', async ({ browser }) => {
  const { ann, pageId, ctx, first } = await setup(browser);
  const second = await duplicate(ctx, first);
  await expect.poll(() => second.evaluate(async (p) => !!(await caches.match(p)) && !!navigator.serviceWorker.controller, `/pages/${pageId}`)).toBe(true);
  await outage(async () => {
    await offline(first);
    await offline(second);
    await typeInto(first, 'first-offline ');
    await typeInto(second, 'second-offline ');
    for (const p of [first, second]) await expect.poll(() => outbox(p)).toBeGreaterThan(0);
    await expect.poll(() => storedOutbox(second)).toBeGreaterThan(1);
    await second.reload();
    await expect(second.getByTestId('editor')).toContainText('second-offline');
    await typeInto(second, 'reloaded ');
    await expect.poll(() => outbox(second)).toBeGreaterThan(1);
  });
  const text = await settleAll([first, second], ann.token, pageId);
  for (const part of ['base', 'first-offline', 'second-offline', 'reloaded']) expect(once(text, part), `${part} in "${text}"`).toBe(1);
  await ctx.close();
});

test('two tabs opened at the same moment after one was lost with unsent edits: the edits arrive once, and both tabs can type', async ({ browser }) => {
  const { ann, pageId, ctx, first } = await setup(browser);
  await outage(async () => {
    await offline(first);
    await typeInto(first, 'orphan ');
    await expect.poll(() => storedOutbox(first)).toBeGreaterThan(0);
    await first.close();
  });
  const [a, b] = await Promise.all([ctx.newPage(), ctx.newPage()]);
  await Promise.all([a, b].map((p) => p.goto(`/pages/${pageId}`)));
  await Promise.all([a, b].map(ready));
  await Promise.all([typeInto(a, 'XXX '), typeInto(b, 'YYY ')]);
  const text = await settleAll([a, b], ann.token, pageId);
  expect(once(text, 'orphan'), text).toBe(1);
  expect([once(text, 'X'), once(text, 'Y')]).toEqual([3, 3]);
  await ctx.close();
});

test('several lost tabs with unsent edits are all delivered by the one tab that is opened next', async ({ browser }) => {
  const { ann, pageId, ctx, first } = await setup(browser);
  const others = [await duplicate(ctx, first), await duplicate(ctx, first)];
  await outage(async () => {
    for (const [i, p] of [first, ...others].entries()) {
      await offline(p);
      await typeInto(p, `lost${i} `);
      await expect.poll(() => storedOutbox(p)).toBeGreaterThan(i);
    }
    for (const p of [first, ...others]) await p.close();
  });
  const next = await ctx.newPage();
  await next.goto(`/pages/${pageId}`);
  await ready(next);
  await expect(next.getByTestId('editor')).toContainText('lost0');
  await expect(next.getByTestId('editor')).toContainText('lost1');
  await expect(next.getByTestId('editor')).toContainText('lost2');
  const text = await settleAll([next], ann.token, pageId);
  for (const part of ['lost0', 'lost1', 'lost2']) expect(once(text, part), `${part} in "${text}"`).toBe(1);
  await expect.poll(() => storedOutbox(next)).toBe(0);
  await ctx.close();
});
