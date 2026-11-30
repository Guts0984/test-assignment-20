import { expect, test } from '@playwright/test';
import { makePage, makeTeam, newUser, openAs, saved, typeInto } from './helpers';

test('a comment goes detached when its text is deleted and is attached again when the version is restored', async ({ browser }) => {
  const ann = await newUser('Ann');
  const teamId = await makeTeam(ann, []);
  const pageId = await makePage(ann, teamId);
  const s = await openAs(browser, ann, pageId);
  const p = s.page;

  await typeInto(p, 'keep this and remove that');
  await saved(p);
  await p.getByRole('button', { name: 'History' }).click();
  await p.getByLabel('Version name').fill('before');
  await p.getByRole('button', { name: 'Save version' }).click();
  await expect(p.getByTestId('version')).toHaveCount(1);

  // select "remove that" (the last 11 characters) and comment on it
  await p.locator('.ProseMirror p').first().click();
  await p.keyboard.press('Control+End');
  for (let i = 0; i < 11; i++) await p.keyboard.press('Shift+ArrowLeft');
  await p.getByRole('button', { name: '💬 Comment' }).click();
  await p.getByLabel('Comment', { exact: true }).fill('why remove it?');
  await p.getByRole('button', { name: 'Post comment' }).click();
  await expect(p.getByTestId('thread')).toHaveCount(1);
  await expect(p.locator('.thread-anchor').first()).toBeVisible();

  // select the commented words again and delete them
  await p.locator('.ProseMirror p').first().click();
  await p.keyboard.press('Control+End');
  for (let i = 0; i < 11; i++) await p.keyboard.press('Shift+ArrowLeft');
  await p.keyboard.press('Delete');
  await saved(p);
  await expect(p.getByTestId('thread').first()).toContainText('text deleted');

  await p.getByRole('button', { name: 'History' }).click();
  await p.getByTestId('version').filter({ hasText: 'before' }).getByRole('button', { name: 'Restore this version' }).click();
  await p.getByRole('button', { name: 'Yes, restore' }).click();
  await expect(p.getByTestId('editor')).toContainText('remove that');
  await p.getByRole('button', { name: 'Comments' }).click();
  await expect(p.getByTestId('thread').first()).not.toContainText('text deleted');
  await expect(p.locator('.thread-anchor').first()).toBeVisible();
  await expect(p.getByTestId('editor')).toContainText('remove that');
  await s.ctx.close();
});
