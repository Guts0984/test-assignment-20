import { expect, test } from '@playwright/test';
import { compose, editorText, makePage, makeTeam, newUser, openAs, ownerCopy, saved, serverText, typeInto } from './helpers';

test('the api copy holding the document is paused while typing: not saved, another copy takes over, everything is saved', async ({ browser }) => {
  const ann = await newUser('Ann');
  const teamId = await makeTeam(ann, []);
  const pageId = await makePage(ann, teamId);
  const s = await openAs(browser, ann, pageId);
  await typeInto(s.page, 'before ');
  await saved(s.page);
  const copy = await ownerCopy(pageId);

  // remember every state the indicator shows
  await s.page.evaluate(() => {
    const w = window as unknown as { __seen: string[] };
    w.__seen = [];
    const el = document.querySelector('[data-testid="save-indicator"]');
    const note = () => w.__seen.push(el?.getAttribute('data-state') ?? '');
    if (el) new MutationObserver(note).observe(el, { attributes: true, attributeFilter: ['data-state'] });
  });

  await compose('pause', copy);
  try {
    await typeInto(s.page, 'during-the-freeze ');
    await expect(s.page.getByTestId('save-indicator')).not.toHaveAttribute('data-state', 'saved');
    await saved(s.page); // another copy took the document over and confirmed the edit
  } finally {
    await compose('unpause', copy);
  }
  const seen = await s.page.evaluate(() => (window as unknown as { __seen: string[] }).__seen);
  expect(seen.some((x) => x === 'unsaved' || x === 'offline')).toBe(true);
  expect(await ownerCopy(pageId)).not.toBe(copy);

  const text = await editorText(s.page);
  expect(text).toContain('before');
  expect(text).toContain('during-the-freeze');
  await expect.poll(() => serverText(ann.token, pageId)).toBe(text);
  expect(await s.page.evaluate(() => window.__testHooks?.outboxSize())).toBe(0);
  await s.ctx.close();
});
