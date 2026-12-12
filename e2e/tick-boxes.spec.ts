import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { expectNoSidewaysScroll, inMain, isPhone, jobs } from './steps.ts';

/** Ticks each record's box in turn, and waits for each to show ticked. */
async function tick(page: Page, ...names: string[]) {
  for (const name of names) {
    const box = page.getByRole('checkbox', { name: `Select ${name}` });
    await box.click();
    await expect(box).toBeChecked();
  }
}

test('tick three records and give them all the same note', async ({ page, request }, info) => {
  await jobs(page, request, info);
  await expect(page.getByRole('button', { name: 'Clear selection' })).toHaveCount(0);
  await tick(page, 'Alpha', 'Bravo', 'Charlie');
  await expect(page.getByText('3 selected')).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await page.getByRole('button', { name: 'Change a field' }).click();
  const dialog = page.getByRole('dialog', { name: 'Change a field' });
  // Title and Notes may be given; nothing else is on the table.
  await expect(dialog.getByLabel('Field to change').locator('option')).toHaveText(['Choose a field', 'Title', 'Notes']);
  await dialog.getByLabel('Field to change').selectOption({ label: 'Notes' });
  await dialog.getByLabel('New value for Notes').fill('Checked');
  await dialog.getByRole('button', { name: 'Change 3 records' }).click();
  await expect(page.getByText('Changed Notes on 3 records.')).toBeVisible();
  await expect(page.getByText('3 selected')).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Select Alpha' })).not.toBeChecked();
  // It is what the server holds, not only what the page shows.
  await page.reload();
  if (isPhone(info)) await expect(inMain(page).getByText('Checked', { exact: true })).toHaveCount(3);
  else for (const n of [1, 2, 3]) await expect(page.getByLabel(`Notes for record ${n}`)).toHaveValue('Checked');
});

test('tick two records and delete them', async ({ page, request }, info) => {
  await jobs(page, request, info);
  await tick(page, 'Alpha', 'Charlie');
  await expect(page.getByText('2 selected')).toBeVisible();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText("Delete 2 records? This can't be undone.");
  await dialog.getByRole('button', { name: 'Delete 2 records' }).click();
  await expect(page.getByText('Deleted 2 records.')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Select Alpha' })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Select Charlie' })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Select Bravo' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('checkbox', { name: /^Select (?!all)/ })).toHaveCount(1);
});

test('tick two records and export them: the file holds the names and two records', async ({ page, request }, info) => {
  await jobs(page, request, info);
  await tick(page, 'Alpha', 'Charlie');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export CSV' }).click()]);
  const lines = (await readFile((await download.path())!)).toString('utf8').split(/\r?\n/).filter((line) => line !== '');
  expect(lines).toHaveLength(3);
  expect(lines[0]).toContain('Title');
  expect(lines.slice(1).join('\n')).toContain('Alpha');
  expect(lines.slice(1).join('\n')).toContain('Charlie');
  expect(lines.join('\n')).not.toContain('Bravo');
  // The records are not ticked once the file is made.
  await expect(page.getByText('2 selected')).toHaveCount(0);
});
