import { expect, test } from '@playwright/test';
import { editorText, makePage, makeTeam, newUser, openAs, saved, settleAll, share, typeInto } from './helpers';

test('the owner protects a section while another person types in it: their edits are rejected and the section becomes read-only', async ({ browser }) => {
  const ann = await newUser('Ann');
  const bob = await newUser('Bob');
  const teamId = await makeTeam(ann, [bob]);
  const pageId = await makePage(ann, teamId);
  await share(ann, pageId, bob, 'editor');
  const a = await openAs(browser, ann, pageId);
  const b = await openAs(browser, bob, pageId);

  await typeInto(a.page, 'Secret plan');
  await saved(a.page);
  await expect.poll(() => editorText(b.page)).toContain('Secret plan');

  // Bob keeps typing until the block is read-only for him
  let locked = false;
  const typing = (async () => {
    for (let i = 0; i < 400 && !locked; i++) {
      await typeInto(b.page, 'x');
      locked = (await b.page.locator('[data-readonly="true"]').count()) > 0;
    }
  })();
  await a.page.locator('.ProseMirror p').first().click();
  await a.page.getByRole('button', { name: /Protect/ }).click();
  await a.page.getByRole('button', { name: 'Protect selected blocks' }).click();
  await typing;
  await a.page.keyboard.press('Escape');

  await expect(b.page.locator('[data-readonly="true"]')).toHaveCount(1); // read-only for Bob
  const before = await editorText(b.page);
  await typeInto(b.page, 'nope');
  expect(await editorText(b.page)).toBe(before); // typing in the section does nothing
  await saved(b.page);
  expect(await settleAll([a.page, b.page], ann.token, pageId)).not.toContain('nope');
  for (const s of [a, b]) await s.ctx.close();
});
