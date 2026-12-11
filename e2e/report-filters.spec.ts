import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { expectNoSidewaysScroll, inMain, isPhone, newApp, press, signUp } from './steps.ts';

/** Opens a report from the app's page, by its name. */
async function openReport(page: Page, appUrl: string, name: string) {
  await page.goto(appUrl);
  await inMain(page).getByRole('heading', { level: 3, name, exact: true }).getByRole('link').click();
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
  await expect(page.getByText('Loading report...')).toHaveCount(0);
}

/** The filter bar, opened first on a phone, where it is a disclosure. */
async function bar(page: Page, info: TestInfo): Promise<Locator> {
  const region = page.getByRole('region', { name: 'Filters' });
  await expect(region).toBeVisible();
  if (isPhone(info)) {
    const toggle = region.getByRole('button', { name: /^Filters/ });
    if ((await toggle.getAttribute('aria-expanded')) === 'false') await press(info, toggle);
  }
  return region;
}

const countOf = async (page: Page): Promise<number> => {
  const text = await inMain(page).locator('.report-count').first().textContent();
  return Number((text ?? '').replace(/[^0-9]/g, ''));
};

test('filtering a report on its page: a date range and a farm unit narrow the count, survive a reload, and show in the print view', async ({ page, request }, info) => {
  test.setTimeout(120_000);
  await signUp(page, request, info);
  const app = await newApp(page, info, null, 'Load sheets');

  // A summary of every load: this month's quick pick and a farm unit each take some away.
  await openReport(page, app.url, 'Loads by crop');
  const all = await countOf(page);
  expect(all).toBeGreaterThan(0);
  let filters = await bar(page, info);
  await press(info, filters.getByRole('button', { name: 'This month' }));
  await expect(page).toHaveURL(/from=\d{4}-\d{2}-01/);
  await expect(page.locator('.report-range')).toContainText('Filtered: Date from');
  const month = await countOf(page);
  expect(month).toBeGreaterThan(0);
  expect(month).toBeLessThan(all);

  await press(info, filters.getByRole('button', { name: 'Farm unit' }));
  await press(info, filters.getByRole('checkbox', { name: 'South 80' }));
  await expect(page).toHaveURL(/f\.[^=]+=/);
  await expect(page.locator('.report-range')).toContainText('Farm unit is South 80');
  await expect.poll(() => countOf(page)).toBeLessThan(month);
  const narrowed = await countOf(page);
  expect(narrowed).toBeGreaterThan(0);
  await expectNoSidewaysScroll(page, info);

  // Reloading keeps them, and the controls say so.
  await page.reload();
  await expect(page.getByText('Loading report...')).toHaveCount(0);
  filters = await bar(page, info);
  await expect(filters.getByRole('button', { name: 'Farm unit (1)' })).toBeVisible();
  await expect(filters.getByLabel('From')).toHaveValue(/^\d{4}-\d{2}-01$/);
  expect(await countOf(page)).toBe(narrowed);
  await press(info, filters.getByRole('button', { name: 'Clear filters' }));
  await expect(page).not.toHaveURL(/from=/);
  await expect.poll(() => countOf(page)).toBe(all);

  // A list: a farm unit changes its count and its total, and the print view says what is on.
  await openReport(page, app.url, 'Loads this month');
  const listAll = await countOf(page);
  const totalOf = async () => inMain(page).getByRole('list', { name: 'Totals' }).textContent();
  const totalAll = await totalOf();
  filters = await bar(page, info);
  await press(info, filters.getByRole('button', { name: 'Farm unit' }));
  await press(info, filters.getByRole('checkbox', { name: 'North 40' }));
  await expect.poll(() => countOf(page)).toBeLessThan(listAll);
  expect(await totalOf()).not.toBe(totalAll);
  await page.evaluate(() => { window.print = () => undefined; });
  await press(info, inMain(page).getByRole('link', { name: 'Print' }));
  await expect(page.getByRole('heading', { level: 1, name: 'Loads this month' })).toBeVisible();
  await expect(page.locator('.print-filtered')).toHaveText('Filtered: Farm unit is North 40');
});
