import { expect, test } from '@playwright/test';
import { api, caretAtEnd, editorText, makePage, makeTeam, newUser, openAs, saved, settleAll, share, suggestedText, typeInto } from './helpers';

test('a suggestion edited by a third person and accepted by the owner becomes plain text, authored by the suggester', async ({ browser }) => {
  const ann = await newUser('Ann');
  const bob = await newUser('Bob');
  const cy = await newUser('Cy');
  const teamId = await makeTeam(ann, [bob, cy]);
  const pageId = await makePage(ann, teamId);
  await share(ann, pageId, bob, 'editor');
  await share(ann, pageId, cy, 'editor');
  const a = await openAs(browser, ann, pageId);
  const b = await openAs(browser, bob, pageId);
  const c = await openAs(browser, cy, pageId);

  await typeInto(a.page, 'Base text.');
  await saved(a.page);
  await expect.poll(() => editorText(b.page)).toContain('Base text.');

  await b.page.getByRole('button', { name: 'Editing' }).click();
  await typeInto(b.page, ' Bobs idea');
  await saved(b.page);
  await expect.poll(() => suggestedText(b.page)).toBe(' Bobs idea');

  // Cy edits inside the suggested text: between "Bobs " and "idea"
  await expect.poll(() => editorText(c.page)).toContain('Bobs idea');
  await caretAtEnd(c.page); // the suggestion ends the paragraph
  for (let i = 0; i < 'idea'.length; i++) await c.page.keyboard.press('ArrowLeft');
  await c.page.keyboard.type('big ');
  await saved(c.page);
  await expect.poll(() => suggestedText(c.page)).toBe(' Bobs big idea'); // it became part of the suggestion

  await settleAll([a.page, b.page, c.page], ann.token, pageId); // the owner's page has everything before the panel is read
  await a.page.getByRole('button', { name: /^Suggestions/ }).click();
  await expect(a.page.getByTestId('suggestion')).toHaveCount(1);
  await a.page.getByRole('button', { name: 'Accept' }).click();

  for (const s of [a, b, c]) {
    await expect(s.page.locator('[data-suggest-insert]')).toHaveCount(0);
    await expect.poll(() => editorText(s.page)).toBe('Base text. Bobs big idea');
  }
  // the accepted text, including what Cy typed inside it, belongs to the suggestion's author; the rest stays Ann's
  const runs = await api<{ text: string; authorName: string | null }[]>('GET', `/api/pages/${pageId}/authorship`, ann.token);
  const by = (name: string) => runs.body.filter((r) => r.authorName === name).map((r) => r.text).join('');
  expect({ Ann: by('Ann'), Bob: by('Bob'), Cy: by('Cy') }).toEqual({ Ann: 'Base text.', Bob: ' Bobs big idea', Cy: '' });
  for (const s of [a, b, c]) await s.ctx.close();
});
