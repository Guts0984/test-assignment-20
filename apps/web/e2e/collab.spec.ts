import { expect, test } from '@playwright/test';
import { editorText, makePage, makeTeam, newUser, openAs, saved, share, typeInto } from './helpers';

test('two people and a second device of one of them converge on one paragraph, and cursors show names', async ({ browser }) => {
  const ann = await newUser('Ann');
  const bob = await newUser('Bob');
  const teamId = await makeTeam(ann, [bob]);
  const pageId = await makePage(ann, teamId);
  await share(ann, pageId, bob, 'editor');

  const a1 = await openAs(browser, ann, pageId);
  const a2 = await openAs(browser, ann, pageId); // Ann's second device
  const b = await openAs(browser, bob, pageId);

  await typeInto(a1.page, 'one ');
  await saved(a1.page);
  await expect.poll(() => editorText(b.page)).toContain('one');
  await expect.poll(() => editorText(a2.page)).toContain('one');

  // all three type at the same time, into the same paragraph
  await Promise.all([typeInto(a1.page, 'AAA '), typeInto(a2.page, 'BBB '), typeInto(b.page, 'CCC ')]);
  for (const s of [a1, a2, b]) await saved(s.page);
  // "saved" means my own edits are confirmed; the others' may still be on their way: wait until all three agree
  const all = () => Promise.all([a1, a2, b].map((s) => editorText(s.page)));
  await expect.poll(async () => new Set(await all()).size).toBe(1);
  const texts = await all();
  for (const part of ['AAA', 'BBB', 'CCC']) expect(texts[0]).toContain(part);

  // Bob sees Ann's cursor with her name; Ann sees Bob's
  await b.page.locator('.ProseMirror p').first().click();
  await a1.page.locator('.ProseMirror p').first().click();
  await expect(b.page.getByTestId('remote-caret').filter({ hasText: 'Ann' }).first()).toBeVisible();
  await expect(a1.page.getByTestId('remote-caret').filter({ hasText: 'Bob' }).first()).toBeVisible();
  await expect(a1.page.getByTestId('presence-user').filter({ has: a1.page.locator('[aria-label="Bob"]') })).toHaveCount(1);
  for (const s of [a1, a2, b]) await s.ctx.close();
});
