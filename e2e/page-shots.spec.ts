// Pictures of the pages people use most, for looking a change over. Not part of the suite: run it by itself with
// `PAGE_SHOTS=1 npx playwright test page-shots --project=desktop`; the pictures land in test-results/page-shots.
import { expect, test, type Page } from '@playwright/test';
import { newApp, signUp } from './steps.ts';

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
