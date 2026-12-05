import { expect, test, type Page, type TestInfo } from '@playwright/test';

const isPhone = (info: TestInfo) => info.project.name.startsWith('phone');

/** On a phone the page itself must never scroll sideways; only the grid's own box may. */
async function expectNoSidewaysScroll(page: Page, info: TestInfo) {
  if (!isPhone(info)) return;
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth, `page scrolls sideways at ${page.url()}`).toBeLessThanOrEqual(clientWidth);
}

async function shot(page: Page, info: TestInfo, step: string) {
  await page.screenshot({ path: `screenshots/${info.project.name}-${step}.png`, fullPage: true });
}

async function addField(page: Page, info: TestInfo, field: { name: string; kind: string; required?: boolean; choices?: string[] }) {
  await page.getByRole('button', { name: 'Add field' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add field' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Field name').fill(field.name);
  await dialog.getByLabel('Kind').selectOption({ label: field.kind });
  if (field.choices) await dialog.getByLabel('Choices (one per line)').fill(field.choices.join('\n'));
  if (field.required) await dialog.getByLabel('Required').check();
  await expectNoSidewaysScroll(page, info);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
}

test('sign up, build the Equipment table, add and edit a record', async ({ page, request }, info) => {
  const email = `owner+${info.project.name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const password = 'correct horse 1';

  // Sign up, then follow the emailed link.
  await page.goto('/signup');
  await expectNoSidewaysScroll(page, info);
  await page.getByLabel('Business name').fill('Calaway Farms');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign up' }).click();
  await expect(page.getByRole('status')).toContainText('Check your email');
  await expectNoSidewaysScroll(page, info);

  const mailResponse = await request.get(`/api/dev/last-email?to=${encodeURIComponent(email)}`);
  expect(mailResponse.ok()).toBe(true);
  const mail = (await mailResponse.json()) as { to: string; subject: string; text: string };
  const link = mail.text.match(/https?:\S+/)?.[0];
  expect(link).toBeTruthy();
  await page.goto(link!);
  await expect(page.getByRole('status')).toContainText('Your email is verified');
  await expectNoSidewaysScroll(page, info);

  // Sign in.
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await expectNoSidewaysScroll(page, info);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Your apps' })).toBeVisible();

  // New app "Shop".
  await page.getByRole('button', { name: 'New app' }).click();
  await page.getByLabel('App name').fill('Shop');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('link', { name: 'Shop' })).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'app-list');
  await page.getByRole('link', { name: 'Shop' }).click();

  // New table "Equipment".
  await expect(page.getByRole('button', { name: 'Rename app Shop' })).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await page.getByRole('button', { name: 'New table' }).click();
  await page.getByLabel('Table name').fill('Equipment');
  await page.getByRole('button', { name: 'Create' }).click();
  await page.getByRole('link', { name: 'Equipment' }).click();
  await expect(page.getByRole('button', { name: 'Rename table Equipment' })).toBeVisible();
  await expectNoSidewaysScroll(page, info);

  // The five kinds of field.
  await addField(page, info, { name: 'Name', kind: 'Text', required: true });
  await addField(page, info, { name: 'Year', kind: 'Number' });
  await addField(page, info, { name: 'Purchased', kind: 'Date' });
  await addField(page, info, { name: 'Running', kind: 'Checkbox' });
  await addField(page, info, { name: 'Status', kind: 'Choice list', choices: ['Active', 'Sold'] });
  await expect(page.getByRole('button', { name: 'Sort by Status' })).toBeVisible();
  await expectNoSidewaysScroll(page, info);

  // Add a record on its own page; saving goes back to the table.
  await page.getByRole('button', { name: 'New record' }).click();
  await expect(page).toHaveURL(/\/tables\/[^/]+\/records\/new$/);
  await page.getByLabel('Name', { exact: true }).fill('JD 8245R');
  await page.getByLabel('Year', { exact: true }).fill('2019');
  await page.getByLabel('Status', { exact: true }).selectOption('Active');
  await expectNoSidewaysScroll(page, info);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  await expect(page.getByRole('button', { name: 'Rename table Equipment' })).toBeVisible();
  await expect(page.getByText('JD 8245R').or(page.getByLabel('Name for record 1'))).toBeVisible();
  await expectNoSidewaysScroll(page, info);

  // A second record, so a tap has to find the right one.
  await page.getByRole('button', { name: 'New record' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Kubota M7');
  await page.getByLabel('Year', { exact: true }).fill('2015');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  await expect(page.getByText('Kubota M7').or(page.getByLabel('Name for record 2'))).toBeVisible();

  if (isPhone(info)) {
    // A tap on any cell of a row opens that row's record; nothing lies over the grid, so no forced click.
    await expect(page.getByRole('link', { name: 'Open record 2' })).toHaveText('Kubota M7');
    await page.getByRole('row').nth(2).getByRole('cell', { name: '2015', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Record' })).toBeVisible();
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Kubota M7');
    await page.goBack();
    await expect(page.getByRole('button', { name: 'Rename table Equipment' })).toBeVisible();
  }

  // Open the first record and change the year.
  if (isPhone(info)) {
    await expect(page.getByRole('link', { name: 'Open record 1' })).toHaveText('JD 8245R');
    await page.getByRole('link', { name: 'Open record 1' }).click();
  } else {
    await page.getByRole('link', { name: 'Open', exact: true }).first().click();
  }
  await expect(page.getByRole('heading', { name: 'Record' })).toBeVisible();
  await expect(page.getByLabel('Year', { exact: true })).toHaveValue('2019');
  await page.getByLabel('Year', { exact: true }).fill('2020');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'record');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);

  // It is still there after a reload.
  await page.reload();
  await expectNoSidewaysScroll(page, info);
  if (isPhone(info)) {
    await expect(page.getByRole('link', { name: 'Open record 1' })).toHaveText('JD 8245R');
    await expect(page.getByRole('cell', { name: '2020', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Active', exact: true })).toBeVisible();
  } else {
    await expect(page.getByLabel('Name for record 1')).toHaveValue('JD 8245R');
    await expect(page.getByLabel('Year for record 1')).toHaveValue('2020');
    await expect(page.getByLabel('Status for record 1')).toHaveValue('Active');
  }
  await shot(page, info, 'table');

  // Desktop only: edit a cell in place and press Enter.
  if (!isPhone(info)) {
    const year = page.getByLabel('Year for record 1');
    const saved = page.waitForResponse((r) => r.url().includes('/records/') && r.request().method() !== 'GET');
    await year.fill('2021');
    await year.press('Enter');
    expect((await saved).ok()).toBe(true);
    await page.reload();
    await expect(page.getByLabel('Year for record 1')).toHaveValue('2021');
  }
});
