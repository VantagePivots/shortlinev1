// Pictures of the pages people use most, for looking a change over. Not part of the suite: run it by itself with
// `PAGE_SHOTS=1 npx playwright test page-shots --project=desktop`; the pictures land in test-results/page-shots.
import { expect, test, type Page } from '@playwright/test';
import { jobs, newApp, signUp } from './steps.ts';

test.skip(!process.env.PAGE_SHOTS, 'run with PAGE_SHOTS=1 to make the pictures');

const shot = async (page: Page, name: string) => {
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: `test-results/page-shots/${name}.png`, fullPage: true });
};

test('the daily pages and Build at a desk', async ({ page, request }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUp(page, request, info, 'Example Farm');
  await newApp(page, info, 'Shop', 'Load sheets');
  const rail = page.getByRole('navigation', { name: 'This app' });
  await expect(rail).toBeVisible();
  await shot(page, 'app');
  await rail.getByRole('link', { name: 'Build', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Build' })).toBeVisible();
  await shot(page, 'build');
  await rail.getByRole('link', { name: 'Loads', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Loads' })).toBeVisible();
  await shot(page, 'table-daily');
  await page.goto(`${page.url().split('?')[0]}?fields=1`);
  await expect(page.getByRole('button', { name: 'Add field' })).toBeVisible();
  await shot(page, 'table-fields');
  await rail.getByRole('link', { name: 'Loads by crop', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Loads by crop' })).toBeVisible();
  await shot(page, 'report');
});

test('the app\'s page and Build on a phone', async ({ page, request }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 360, height: 740 });
  await signUp(page, request, info, 'Example Farm');
  await newApp(page, info, 'Shop', 'Load sheets');
  await expect(page.getByRole('heading', { level: 1, name: 'Shop' })).toBeVisible();
  await shot(page, 'app-360');
  await page.getByRole('main').getByRole('link', { name: 'Build', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Build' })).toBeVisible();
  await shot(page, 'build-360');
});

/** A report with a farm unit and this month's dates on, the way a person would have left it. */
async function filteredReport(page: Page, phone: boolean) {
  await newApp(page, test.info(), 'Shop', 'Load sheets');
  await page.getByRole('main').getByRole('heading', { level: 3, name: 'Loads this month', exact: true }).getByRole('link').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Loads this month' })).toBeVisible();
  const filters = page.getByRole('region', { name: 'Filters' });
  if (phone) await filters.getByRole('button', { name: /^Filters/ }).click();
  await filters.getByRole('button', { name: 'This month' }).click();
  await filters.getByRole('button', { name: 'Farm unit' }).click();
  await filters.getByRole('checkbox', { name: 'South 80' }).click();
  await expect(page.locator('.report-range')).toContainText('Filtered:');
  // The list is closed again so the picture shows the bar, not a list over it.
  await filters.getByRole('button', { name: 'Farm unit (1)' }).click();
}

test('a report with two filters on, at a desk', async ({ page, request }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUp(page, request, info, 'Example Farm');
  await filteredReport(page, false);
  await shot(page, 'report-filtered');
});

test('a report with two filters on, on a phone with the Filters disclosure open', async ({ page, request }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 360, height: 740 });
  await signUp(page, request, info, 'Example Farm');
  await filteredReport(page, true);
  await shot(page, 'report-filtered-360');
});

test('a table with three rows ticked, and the dialog that changes a field on them, at a desk', async ({ page, request }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await jobs(page, request, info);
  for (const name of ['Alpha', 'Bravo', 'Charlie']) await page.getByRole('checkbox', { name: `Select ${name}` }).click();
  await expect(page.getByText('3 selected')).toBeVisible();
  await shot(page, 'grid-ticked');
  await page.getByRole('button', { name: 'Change a field' }).click();
  const dialog = page.getByRole('dialog', { name: 'Change a field' });
  await dialog.getByLabel('Field to change').selectOption({ label: 'Notes' });
  await dialog.getByLabel('New value for Notes').fill('Checked');
  await shot(page, 'grid-change-field');
});

test('a table\'s list with two rows ticked, on a phone', async ({ page, request }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 360, height: 740 });
  await jobs(page, request, info);
  for (const name of ['Alpha', 'Charlie']) await page.getByRole('checkbox', { name: `Select ${name}` }).click();
  await expect(page.getByText('2 selected')).toBeVisible();
  await shot(page, 'list-ticked-360');
});
