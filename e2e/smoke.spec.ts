import { expect, test as base, type APIRequestContext, type Locator, type Page, type TestInfo } from '@playwright/test';
import { crc32, deflateSync } from 'node:zlib';
import { letThrough } from './guard.ts';

/** See guard.ts for what a page may log without failing a test. */
const test = base.extend({
  page: async ({ page }, use) => {
    const seen: string[] = [];
    page.on('pageerror', (error) => {
      // WebKit's own page errors arrive split at the first colon (name `Fetch API cannot load http`), so the whole line is the stack's first.
      const line = (error.stack ?? error.message).split('\n')[0]!;
      if (!letThrough({ kind: 'pageerror', text: line, url: '' })) seen.push(`page error: ${error.stack ?? error.message}`);
    });
    page.on('console', (message) => {
      if (message.type() === 'error' && !letThrough({ kind: 'console', text: message.text(), url: message.location().url })) seen.push(`console error: ${message.text()} (${message.location().url})`);
    });
    await use(page);
    expect(seen, 'the page raised errors a person would not see').toEqual([]);
  },
});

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

async function addField(page: Page, info: TestInfo, field: { name: string; kind: string; required?: boolean; choices?: string[]; selects?: Record<string, string>; formula?: string; result?: string }) {
  await page.getByRole('button', { name: 'Add field' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add field' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Field name').fill(field.name);
  await dialog.getByLabel('Kind').selectOption({ label: field.kind });
  // The selects appear one after another, each once the one before it has a choice.
  for (const [label, option] of Object.entries(field.selects ?? {})) await dialog.getByLabel(label, { exact: true }).selectOption({ label: option });
  if (field.choices) await dialog.getByLabel('Choices (one per line)').fill(field.choices.join('\n'));
  if (field.required) await dialog.getByLabel('Required').check();
  if (field.formula !== undefined) {
    await dialog.getByLabel('Formula', { exact: true }).fill(field.formula);
    if (field.result) await expect(dialog.getByText(`Result: ${field.result}`)).toBeVisible();
  }
  await expectNoSidewaysScroll(page, info);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toBeHidden();
}

const PASSWORD = 'correct horse 1';

async function signUpAndOpenShop(page: Page, request: APIRequestContext, info: TestInfo) {
  const email = `owner+${info.project.name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const password = PASSWORD;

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
}

/** Creates a table from the app page and opens it. */
async function newTable(page: Page, info: TestInfo, name: string) {
  await page.getByRole('button', { name: 'New table' }).click();
  await page.getByLabel('Table name').fill(name);
  await page.getByRole('button', { name: 'Create' }).click();
  await page.getByRole('link', { name, exact: true }).click();
  await expect(page.getByRole('button', { name: `Rename table ${name}` })).toBeVisible();
  await expectNoSidewaysScroll(page, info);
}

/** A tap on a phone, a click on a desktop. */
async function press(info: TestInfo, target: Locator) {
  if (isPhone(info)) await target.tap();
  else await target.click();
}

/** A day as `YYYY-MM-DD`, the given number of days from today. */
function dayFromToday(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The date `days` after a `YYYY-MM-DD` day. */
function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Opens the nth record (from 1) of the table on screen: a phone has the pinned link, a desktop the Open link of the row. */
async function openRecord(page: Page, info: TestInfo, n: number) {
  if (isPhone(info)) await page.getByRole('link', { name: `Open record ${n}` }).click();
  else await page.getByRole('link', { name: 'Open', exact: true }).nth(n - 1).click();
  await expect(page.getByRole('heading', { name: 'Record' })).toBeVisible();
}

test('sign up, build the Equipment table, add and edit a record', async ({ page, request }, info) => {
  await signUpAndOpenShop(page, request, info);

  // New table "Equipment".
  await expect(page.getByRole('button', { name: 'Rename app Shop' })).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await newTable(page, info, 'Equipment');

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
  // A choice of six or fewer is a row of buttons on the form.
  await page.getByRole('group', { name: 'Status' }).getByRole('button', { name: 'Active', exact: true }).click();
  await expectNoSidewaysScroll(page, info);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  await expect(page.getByRole('button', { name: 'Rename table Equipment' })).toBeVisible();
  await expect(page.getByText('JD 8245R').or(page.getByLabel('Name for record 1'))).toBeVisible();
  await expectNoSidewaysScroll(page, info);

  // A second record, so a tap has to find the right one.
  await page.getByRole('button', { name: 'New record' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Kubota M7');
  await page.getByLabel('Year', { exact: true }).fill('2015');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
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
  await page.getByRole('button', { name: 'Save', exact: true }).click();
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

/** The open result list must lie inside the visible width. */
async function expectListInsideViewport(page: Page) {
  const list = page.locator('.link-results');
  await expect(list.getByRole('button').first()).toBeVisible();
  const box = await list.boundingBox();
  const viewport = page.viewportSize();
  expect(box, 'result list has a box').not.toBeNull();
  expect(box!.x, 'result list starts inside the screen').toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width, 'result list ends inside the screen').toBeLessThanOrEqual(viewport!.width);
}

test('equipment and work orders: link, lookup, rollups and the linked list', async ({ page, request }, info) => {
  await signUpAndOpenShop(page, request, info);
  await newTable(page, info, 'Equipment');
  await addField(page, info, { name: 'Name', kind: 'Text', required: true });
  await addField(page, info, { name: 'Serial number', kind: 'Text' });
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await newTable(page, info, 'Work Orders');
  await addField(page, info, { name: 'Title', kind: 'Text', required: true });
  await addField(page, info, { name: 'Cost', kind: 'Number' });
  await addField(page, info, { name: 'Equipment', kind: 'Link to another table', selects: { 'Table to link to': 'Equipment' } });
  await addField(page, info, { name: 'Serial number', kind: 'Lookup', selects: { 'Link field': 'Equipment', 'Field to show': 'Serial number' } });
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await page.getByRole('link', { name: 'Equipment', exact: true }).click();
  const rollup = { 'Table that links here': 'Work Orders', 'Link field': 'Equipment' };
  await addField(page, info, { name: 'Work orders', kind: 'Rollup', selects: { ...rollup, Function: 'Count' } });

  // Two machines, so the picker has more than one thing to offer.
  await page.getByRole('button', { name: 'New record' }).click();
  await page.getByLabel('Name', { exact: true }).fill('JD 8245R');
  await page.getByLabel('Serial number', { exact: true }).fill('1RW8245RCLD012345');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  await page.getByRole('button', { name: 'New record' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Kubota M7');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);

  // One machine, opened on its own page.
  await openRecord(page, info, 1);
  const workOrders = page.getByRole('region', { name: 'Work Orders' });
  await expect(workOrders).toContainText('No linked records yet.');
  await expect(page.getByLabel('Work orders', { exact: true })).toHaveText('0');
  await expectNoSidewaysScroll(page, info);

  // Two work orders added from the machine's page.
  const orders: [string, string][] = [['Hydraulic leak', '1250.50'], ['Replace filter', '300']];
  for (const [title, cost] of orders) {
    await workOrders.getByRole('button', { name: 'Add Work Orders record' }).click();
    await expect(page.getByRole('group', { name: 'Equipment' }).getByRole('link', { name: 'JD 8245R' })).toBeVisible();
    await page.getByLabel('Title', { exact: true }).fill(title);
    await page.getByLabel('Cost', { exact: true }).fill(cost);
    await expectNoSidewaysScroll(page, info);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(workOrders.getByRole('link', { name: title })).toBeVisible();
  }
  await expect(page.getByLabel('Work orders', { exact: true })).toHaveText('2');

  // A rollup added once the work orders exist shows its value straight away, in the grid and on the machine's page.
  await page.getByRole('link', { name: 'Back to Equipment' }).click();
  await addField(page, info, { name: 'Total cost', kind: 'Rollup', selects: { ...rollup, Function: 'Sum', 'Field to total': 'Cost' } });
  await expect(page.getByRole('row').nth(1).getByRole('cell', { name: '1550.5', exact: true })).toBeVisible();
  await openRecord(page, info, 1);
  await expect(page.getByLabel('Total cost', { exact: true })).toHaveText('1550.5');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'equipment-record');

  // The work order shows the machine's serial number through the link.
  await workOrders.getByRole('link', { name: 'Hydraulic leak' }).click();
  await expect(page.getByLabel('Serial number', { exact: true })).toHaveText('1RW8245RCLD012345');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'work-order');

  // A machine with work orders can't be deleted.
  await page.getByRole('group', { name: 'Equipment' }).getByRole('link', { name: 'JD 8245R' }).click();
  await expect(page.getByLabel('Work orders', { exact: true })).toHaveText('2');
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('This record is linked from 2 records in Work Orders. Remove those links first.');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();

  // A third work order picks the machine by searching.
  await page.goto('/');
  await page.getByRole('link', { name: 'Shop' }).click();
  await page.getByRole('link', { name: 'Work Orders', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Rename table Work Orders' })).toBeVisible();
  await page.getByRole('button', { name: 'New record' }).click();
  await page.getByLabel('Title', { exact: true }).fill('Grease');

  // The open picker on the record page: both machines listed, inside the screen.
  const search = page.getByLabel('Search for Equipment');
  await search.click();
  await expect(page.locator('.link-results').getByRole('button', { name: 'Kubota M7' })).toBeVisible();
  await expectListInsideViewport(page);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'picker-record-page');
  await search.fill('jd');
  await expect(page.locator('.link-results').getByRole('button')).toHaveCount(1);
  await expectListInsideViewport(page);
  await page.locator('.link-results').getByRole('button', { name: 'JD 8245R' }).click();
  await expect(page.getByRole('group', { name: 'Equipment' }).getByRole('link', { name: 'JD 8245R' })).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  await expect(page.getByRole('button', { name: 'Rename table Work Orders' })).toBeVisible();

  // A fourth work order with no machine, so the grid has a row whose link is empty.
  await page.getByRole('button', { name: 'New record' }).click();
  await page.getByLabel('Title', { exact: true }).fill('Oil change');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  await expect(page.getByRole('button', { name: 'Rename table Work Orders' })).toBeVisible();

  if (isPhone(info)) {
    // The grid is read-only on a phone: the link shows as text in the row.
    await expect(page.getByRole('link', { name: 'Open record 3' })).toHaveText('Grease');
    await expect(page.getByRole('row').nth(3).getByRole('cell', { name: 'JD 8245R', exact: true })).toBeVisible();
  } else {
    await expect(page.getByRole('group', { name: 'Equipment for record 3' }).getByRole('link', { name: 'JD 8245R' })).toBeVisible();

    // (c) Closed link pickers, with a value or empty, must not make a row taller than a text cell would.
    await expect(page.getByLabel('Search for Equipment for record 4')).toBeVisible();
    for (const n of [3, 4]) {
      const row = page.getByRole('row').nth(n);
      const linkCell = row.locator('.link-cell');
      const textCell = row.getByLabel(`Title for record ${n}`).locator('xpath=ancestor::div[contains(@class,"cell")][1]');
      const [linkBox, textBox] = [await linkCell.boundingBox(), await textCell.boundingBox()];
      expect(linkBox!.height, `link cell of record ${n}`).toBeLessThanOrEqual(textBox!.height + 2);
    }
    const heights = [];
    for (const n of [1, 2, 3, 4]) heights.push((await page.getByRole('row').nth(n).boundingBox())!.height);
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(2);
    await shot(page, info, 'grid-link-closed');

    // (b) The open picker in a grid cell.
    await page.getByRole('group', { name: 'Equipment for record 3' }).getByRole('button', { name: 'Change' }).click();
    await expect(page.getByLabel('Search for Equipment for record 3')).toBeFocused();
    await expect(page.locator('.link-results').getByRole('button', { name: 'Kubota M7' })).toBeVisible();
    await expectListInsideViewport(page);
    await shot(page, info, 'picker-grid-cell');
    await page.keyboard.press('Escape');
    await expect(page.locator('.link-results')).toBeHidden();

    // A machine picked in the empty grid cell is saved and still there after a reload.
    await page.getByLabel('Search for Equipment for record 4').fill('kub');
    await expect(page.locator('.link-results').getByRole('button')).toHaveCount(1);
    const picked = page.waitForResponse((r) => r.url().includes('/records/') && r.request().method() === 'PATCH');
    await page.locator('.link-results').getByRole('button', { name: 'Kubota M7' }).click();
    expect((await picked).ok()).toBe(true);
    await expect(page.getByRole('group', { name: 'Equipment for record 4' }).getByRole('link', { name: 'Kubota M7' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('group', { name: 'Equipment for record 4' }).getByRole('link', { name: 'Kubota M7' })).toBeVisible();
  }
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'work-orders-table');
});

test('loads named by their ticket: choosing the field records are named by', async ({ page, request }, info) => {
  await signUpAndOpenShop(page, request, info);
  await newTable(page, info, 'Loads');
  await addField(page, info, { name: 'Date', kind: 'Date' });
  await addField(page, info, { name: 'Ticket', kind: 'Text' });
  for (const ticket of ['T-100', 'T-101']) {
    await page.getByRole('button', { name: 'New record' }).click();
    await page.getByLabel('Date', { exact: true }).fill('2026-10-01');
    await page.getByLabel('Ticket', { exact: true }).fill(ticket);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  }
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await newTable(page, info, 'Deliveries');
  await addField(page, info, { name: 'Note', kind: 'Text' });
  await addField(page, info, { name: 'Load', kind: 'Link to another table', selects: { 'Table to link to': 'Loads' } });

  // Named by the date, the two loads are told apart only by their record numbers.
  const results = page.locator('.link-results');
  await page.getByRole('button', { name: 'New record' }).click();
  await page.getByLabel('Search for Load').click();
  await expect(results.getByRole('button', { name: '2026-10-01 (record 1)' })).toBeVisible();
  await expect(results.getByRole('button', { name: '2026-10-01 (record 2)' })).toBeVisible();
  await expect(results.getByRole('button')).toHaveCount(2);
  await expectNoSidewaysScroll(page, info);

  // Name the loads by their ticket from the Ticket field's menu.
  await page.goto('/');
  await page.getByRole('link', { name: 'Shop' }).click();
  await page.getByRole('link', { name: 'Loads', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Rename table Loads' })).toBeVisible();
  await page.getByRole('button', { name: 'Field options for Ticket' }).click();
  const menu = page.getByRole('dialog', { name: 'Field options for Ticket' });
  await expectNoSidewaysScroll(page, info);
  await menu.getByRole('button', { name: 'Use as record name' }).click();
  await expect(menu).toBeHidden();
  await page.getByRole('button', { name: 'Field options for Ticket' }).click();
  await expect(menu.getByText('Records are named by this field')).toBeVisible();
  await expect(menu.getByRole('button', { name: 'Use as record name' })).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'field-menu-record-name');
  await menu.getByRole('button', { name: 'Close' }).click();
  if (isPhone(info)) {
    // On a phone the pinned first column is the record name.
    await expect(page.getByRole('columnheader').first()).toHaveText(/^Ticket/);
    await expect(page.getByRole('link', { name: 'Open record 1' })).toHaveText('T-100');
    await expect(page.getByRole('link', { name: 'Open record 2' })).toHaveText('T-101');
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'loads-table');
  }

  // A new delivery now picks its load by ticket.
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await page.getByRole('link', { name: 'Deliveries', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Rename table Deliveries' })).toBeVisible();
  await page.getByRole('button', { name: 'New record' }).click();
  const search = page.getByLabel('Search for Load');
  await search.click();
  await expect(results.getByRole('button', { name: 'T-100', exact: true })).toBeVisible();
  await expect(results.getByRole('button', { name: 'T-101', exact: true })).toBeVisible();
  await expect(results.getByRole('button')).toHaveCount(2);
  await expectListInsideViewport(page);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'loads-picker');
  await search.fill('T-101');
  await expect(results.getByRole('button')).toHaveCount(1);
  await results.getByRole('button', { name: 'T-101', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Load' }).getByRole('link', { name: 'T-101' })).toBeVisible();
});

test('formulas: service due dates, work order totals, and loads named by date and ticket', async ({ page, request }, info) => {
  await signUpAndOpenShop(page, request, info);

  // Equipment: when service is due, and whether that is past. Dates come from today's date, since "today" depends on the account's time zone.
  const longAgo = dayFromToday(-400);
  const farAhead = dayFromToday(400);
  await newTable(page, info, 'Equipment');
  await addField(page, info, { name: 'Name', kind: 'Text', required: true });
  await addField(page, info, { name: 'Last service', kind: 'Date' });
  await addField(page, info, { name: 'Service due', kind: 'Formula', formula: '[Last service] + 180', result: 'date' });
  await addField(page, info, { name: 'Overdue', kind: 'Formula', formula: '[Service due] < today()', result: 'yes/no' });
  for (const [name, last] of [['JD 8245R', longAgo], ['Kubota M7', farAhead]] as const) {
    await page.getByRole('button', { name: 'New record' }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByLabel('Last service', { exact: true }).fill(last);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  }
  await openRecord(page, info, 1);
  await expect(page.getByLabel('Service due', { exact: true })).toHaveText(addDays(longAgo, 180));
  await expect(page.getByLabel('Overdue', { exact: true })).toHaveText('Yes');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'formula-service-due');
  await page.getByRole('link', { name: 'Back to Equipment' }).click();
  await openRecord(page, info, 2);
  await expect(page.getByLabel('Service due', { exact: true })).toHaveText(addDays(farAhead, 180));
  await expect(page.getByLabel('Overdue', { exact: true })).toHaveText('No');
  await page.getByRole('link', { name: 'Back to Equipment' }).click();

  // (d) A change that would break what depends on it is refused, naming the field, under the box.
  await expect(page.getByRole('button', { name: 'Rename table Equipment' })).toBeVisible();
  await page.getByRole('button', { name: 'Field options for Service due' }).click();
  await page.getByRole('dialog', { name: 'Field options for Service due' }).getByRole('button', { name: 'Edit formula' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit formula for Service due' });
  const editBox = edit.getByLabel('Formula', { exact: true });
  await expect(editBox).toHaveValue('[Last service] + 180');
  await editBox.fill('[Last service] < today()');
  await expect(edit.getByText('Result: yes/no')).toBeVisible();
  await press(info, edit.getByRole('button', { name: 'Save', exact: true }));
  const refusal = edit.getByText(/Other fields depend on this formula and would stop working: .*Overdue/);
  await expect(refusal).toBeVisible();
  await expect(edit.getByLabel('Formula', { exact: true })).toHaveValue('[Last service] < today()');
  await expect(edit.getByRole('button', { name: 'Save', exact: true }), 'the same text is not sent again').toBeDisabled();
  const [boxBox, refusalBox] = [await editBox.boundingBox(), await refusal.boundingBox()];
  expect(refusalBox!.y, 'the refusal is under the box').toBeGreaterThan(boxBox!.y + boxBox!.height - 1);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'formula-edit-refused');
  await edit.getByRole('button', { name: 'Cancel' }).click();
  await expect(edit).toBeHidden();
  // Nothing changed: the formula keeps its text, and the records their values.
  await page.getByRole('button', { name: 'Field options for Service due' }).click();
  await page.getByRole('dialog', { name: 'Field options for Service due' }).getByRole('button', { name: 'Edit formula' }).click();
  await expect(editBox).toHaveValue('[Last service] + 180');
  await edit.getByRole('button', { name: 'Cancel' }).click();
  await expect(edit).toBeHidden();
  await openRecord(page, info, 1);
  await expect(page.getByLabel('Service due', { exact: true })).toHaveText(addDays(longAgo, 180));
  await expect(page.getByLabel('Overdue', { exact: true })).toHaveText('Yes');
  await page.getByRole('link', { name: 'Back to Equipment' }).click();
  await page.getByRole('link', { name: 'Back to tables' }).click();

  // Work Orders: the total, written partly by typing and partly by tapping a field; a mistake shows where it is.
  await newTable(page, info, 'Work Orders');
  for (const name of ['Hours', 'Rate', 'Parts cost']) await addField(page, info, { name, kind: 'Number' });
  await addField(page, info, { name: 'Machine', kind: 'Link to another table', selects: { 'Table to link to': 'Equipment' } });
  await page.getByRole('button', { name: 'Add field' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add field' });
  await dialog.getByLabel('Field name').fill('Total');
  await dialog.getByLabel('Kind').selectOption({ label: 'Formula' });
  const box = dialog.getByLabel('Formula', { exact: true });
  const fieldButtons = dialog.getByRole('group', { name: 'Fields' });

  // (c) A mistake names the field and its place, and fits a phone.
  await box.fill('[Hrs] * 2');
  await expect(dialog.getByText('There is no field named "Hrs" (at character 1)')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'formula-problem');

  // (b) A tapped field name goes in at the cursor, and the box keeps the focus.
  await box.fill('[Hours] *  + [Rate]');
  // The box is left without focus first, so the check below sees the app put the focus back.
  await box.evaluate((el: HTMLTextAreaElement) => { el.focus(); el.setSelectionRange(10, 10); el.blur(); });
  await expect(box).not.toBeFocused();
  await press(info, fieldButtons.getByRole('button', { name: 'Rate' }));
  await expect(box).toHaveValue('[Hours] * [Rate] + [Rate]');
  await expect(box).toBeFocused();
  expect(await box.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([16, 16]);
  await box.fill('[Hours] * [Rate] + ');
  await press(info, fieldButtons.getByRole('button', { name: 'Parts cost' }));
  await expect(box).toHaveValue('[Hours] * [Rate] + [Parts cost]');
  await expect(box).toBeFocused();
  expect(await box.evaluate((el: HTMLTextAreaElement) => el.selectionStart === el.value.length && el.selectionEnd === el.value.length)).toBe(true);
  await expect(dialog.getByText('Result: number')).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'formula-editor');

  // (a) The function list opens and closes, shows that it can, and Save can still be reached and pressed.
  const functions = dialog.locator('details.formula-functions');
  const summary = functions.locator('summary');
  const marker = () => summary.evaluate((el) => getComputedStyle(el, '::before').content);
  await expect(functions).not.toHaveJSProperty('open', true);
  expect(await marker(), 'closed list shows a marker').toMatch(/\S{3,}/);
  const closedMarker = await marker();
  await press(info, summary);
  await expect(functions).toHaveJSProperty('open', true);
  expect(await marker(), 'open list shows a different marker').not.toBe(closedMarker);
  await expect(functions.getByRole('listitem').first()).toBeVisible();
  await expect(functions.getByText('upper(', { exact: false }).first()).toBeAttached();
  await press(info, summary);
  await expect(functions).not.toHaveJSProperty('open', true);
  await press(info, summary);
  await expect(functions).toHaveJSProperty('open', true);
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  await save.scrollIntoViewIfNeeded();
  await expect(save).toBeInViewport();
  await expect(save).toBeEnabled();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'formula-functions-open');
  await press(info, save);
  await expect(dialog).toBeHidden();

  // Equipment totals its work orders' formula.
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await page.getByRole('link', { name: 'Equipment', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Rename table Equipment' })).toBeVisible();
  await addField(page, info, { name: 'Total spent', kind: 'Rollup',
    selects: { 'Table that links here': 'Work Orders', 'Link field': 'Machine', Function: 'Sum', 'Field to total': 'Total' } });
  await openRecord(page, info, 1);
  const orders = page.getByRole('region', { name: 'Work Orders' });
  for (const [hours, rate, parts] of [['2.5', '80', '120.75'], ['1', '80', '0']] as const) {
    await orders.getByRole('button', { name: 'Add Work Orders record' }).click();
    await page.getByLabel('Hours', { exact: true }).fill(hours);
    await page.getByLabel('Rate', { exact: true }).fill(rate);
    await page.getByLabel('Parts cost', { exact: true }).fill(parts);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Record' })).toBeVisible();
  }
  await expect(page.getByLabel('Total spent', { exact: true })).toHaveText('400.75');
  await orders.getByRole('link').first().click();
  await expect(page.getByLabel('Total', { exact: true })).toHaveText('320.75');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'formula-work-order');

  // Loads: net weight, and a name from date and ticket that links show.
  await page.goto('/');
  await page.getByRole('link', { name: 'Shop' }).click();
  await newTable(page, info, 'Loads');
  await addField(page, info, { name: 'Date', kind: 'Date' });
  await addField(page, info, { name: 'Ticket', kind: 'Text' });
  await addField(page, info, { name: 'Gross', kind: 'Number' });
  await addField(page, info, { name: 'Tare', kind: 'Number' });
  await addField(page, info, { name: 'Net weight', kind: 'Formula', formula: '[Gross] - [Tare]', result: 'number' });
  await addField(page, info, { name: 'Name', kind: 'Formula', formula: 'text([Date]) & " " & [Ticket]', result: 'text' });
  await page.getByRole('button', { name: 'Field options for Name' }).click();
  const nameMenu = page.getByRole('dialog', { name: 'Field options for Name' });
  await nameMenu.getByRole('button', { name: 'Use as record name' }).click();
  await expect(nameMenu).toBeHidden();
  await page.getByRole('button', { name: 'Field options for Name' }).click();
  await expect(nameMenu.getByText('Records are named by this field')).toBeVisible();
  await nameMenu.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'New record' }).click();
  await page.getByLabel('Date', { exact: true }).fill('2026-10-01');
  await page.getByLabel('Ticket', { exact: true }).fill('T-100');
  await page.getByLabel('Gross', { exact: true }).fill('80000');
  await page.getByLabel('Tare', { exact: true }).fill('30000');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  if (isPhone(info)) {
    // (e) The pinned first column is the formula, and it reads date and ticket.
    await expect(page.getByRole('columnheader').first()).toHaveText(/^Name/);
    await expect(page.getByRole('link', { name: 'Open record 1' })).toHaveText('2026-10-01 T-100');
    await expect(page.getByRole('row').nth(1).getByRole('cell', { name: '50000', exact: true })).toBeVisible();
    // The name wraps at its space, never at the hyphen inside the ticket: T-100 is on one line.
    const ticketLines = await page.getByRole('link', { name: 'Open record 1' }).evaluate((link) => {
      const walker = document.createTreeWalker(link, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent!.indexOf('T-100');
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + 'T-100'.length);
        return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
      }
      return 0;
    });
    expect(ticketLines, 'T-100 sits on one line').toBe(1);
  } else {
    await expect(page.getByRole('row').nth(1)).toContainText('2026-10-01 T-100');
    await expect(page.getByRole('row').nth(1).getByText('50000', { exact: true })).toBeVisible();
  }
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'formula-loads-table');
  await openRecord(page, info, 1);
  await expect(page.getByLabel('Net weight', { exact: true })).toHaveText('50000');
  await expect(page.getByLabel('Name', { exact: true })).toHaveText('2026-10-01 T-100');

  // Changing the net weight formula changes the value on the record page.
  await page.getByRole('link', { name: 'Back to Loads' }).click();
  await page.getByRole('button', { name: 'Field options for Net weight' }).click();
  await page.getByRole('dialog', { name: 'Field options for Net weight' }).getByRole('button', { name: 'Edit formula' }).click();
  const netEdit = page.getByRole('dialog', { name: 'Edit formula for Net weight' });
  await netEdit.getByLabel('Formula', { exact: true }).fill('[Gross] - [Tare] - 100');
  await expect(netEdit.getByText('Result: number')).toBeVisible();
  await press(info, netEdit.getByRole('button', { name: 'Save', exact: true }));
  await expect(netEdit).toBeHidden();
  await openRecord(page, info, 1);
  await expect(page.getByLabel('Net weight', { exact: true })).toHaveText('49900');

  // A delivery picks its load by the formula's text, and links show it.
  await page.getByRole('link', { name: 'Back to Loads' }).click();
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await newTable(page, info, 'Deliveries');
  await addField(page, info, { name: 'Note', kind: 'Text' });
  await addField(page, info, { name: 'Load', kind: 'Link to another table', selects: { 'Table to link to': 'Loads' } });
  await page.getByRole('button', { name: 'New record' }).click();
  await page.getByLabel('Search for Load').fill('T-100');
  await page.locator('.link-results').getByRole('button', { name: '2026-10-01 T-100', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Load' }).getByRole('link', { name: '2026-10-01 T-100' })).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'formula-load-name');
});

test('forms: a load entry form filled on a phone, with the farm unit and truck kept for the next entry', async ({ page, request }, info) => {
  await signUpAndOpenShop(page, request, info);
  const localDay = () => page.evaluate(() => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));

  // Farm Units and Trucks, two of each.
  for (const [table, names] of [['Farm Units', ['North 40', 'South 80']], ['Trucks', ['Truck 1', 'Truck 2']]] as const) {
    await newTable(page, info, table);
    await addField(page, info, { name: 'Name', kind: 'Text', required: true });
    for (const name of names) {
      await page.getByRole('button', { name: 'New record' }).click();
      await page.getByLabel('Name', { exact: true }).fill(name);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page).toHaveURL(/\/tables\/[^/]+$/);
    }
    await page.getByRole('link', { name: 'Back to tables' }).click();
  }

  // Loads, named by their ticket.
  await newTable(page, info, 'Loads');
  await addField(page, info, { name: 'Ticket', kind: 'Text' });
  await addField(page, info, { name: 'Date', kind: 'Date' });
  await addField(page, info, { name: 'Farm unit', kind: 'Link to another table', selects: { 'Table to link to': 'Farm Units' } });
  await addField(page, info, { name: 'Truck', kind: 'Link to another table', selects: { 'Table to link to': 'Trucks' } });
  await addField(page, info, { name: 'Gross', kind: 'Number' });
  await addField(page, info, { name: 'Tare', kind: 'Number' });
  await addField(page, info, { name: 'Net weight', kind: 'Formula', formula: '[Gross] - [Tare]', result: 'number' });
  await addField(page, info, { name: 'Notes', kind: 'Text' });

  // The Load entry form: Farm unit, Truck, Ticket, Gross (required), Tare; Date today and not shown; unit and truck kept.
  await page.getByRole('region', { name: 'Forms' }).getByRole('link', { name: 'New form' }).click();
  await page.getByLabel('Form name').fill('Load entry');
  const line = (name: string) => page.getByRole('group', { name, exact: true });
  await line('Notes').getByLabel('On the form').selectOption({ label: 'Not on the form' });
  await line('Date').getByLabel('On the form').selectOption({ label: 'Not shown, filled with the default' });
  await line('Date').getByLabel('Today').check();
  await line('Gross').getByLabel('Required', { exact: true }).check();
  for (const name of ['Farm unit', 'Truck']) {
    await line(name).getByLabel('Keep for the next entry').check();
    await line(name).getByRole('button', { name: 'Move up' }).click();
    await line(name).getByRole('button', { name: 'Move up' }).click();
  }
  await line('Net weight').getByLabel('Show').check();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'form-designer');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Rename table Loads' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Forms' }).getByRole('link', { name: 'Fill in Load entry' })).toBeVisible();

  // A driver's first tap is the form, from the app page.
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'app-forms');
  await press(info, page.getByRole('link', { name: 'Fill in Load entry' }));
  await expect(page.getByRole('heading', { name: 'Load entry' })).toBeVisible();
  const labels = await page.locator('.form-fill [data-field-id] .field-label').allTextContents();
  expect(labels).toEqual(['Farm unit', 'Truck', 'Ticket', 'Gross', 'Tare']);
  const gross = page.getByLabel('Gross', { exact: true });
  const tare = page.getByLabel('Tare', { exact: true });
  const ticket = page.getByLabel('Ticket', { exact: true });
  await expect(gross).toHaveAttribute('inputmode', 'decimal');
  await expect(tare).toHaveAttribute('inputmode', 'decimal');
  expect(await gross.evaluate((el) => [getComputedStyle(el).fontSize, el.getBoundingClientRect().height >= 48])).toEqual(['16px', true]);
  await expect(page.getByLabel('Date', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Notes', { exact: true })).toHaveCount(0);

  // First entry: the unit and truck are picked once.
  const before = await localDay();
  await page.getByLabel('Search for Farm unit').fill('North');
  await page.locator('.link-results').getByRole('button', { name: 'North 40' }).click();
  await page.getByLabel('Search for Truck').fill('Truck 1');
  await page.locator('.link-results').getByRole('button', { name: 'Truck 1' }).click();
  await ticket.fill('T-100');
  await gross.fill('80000');
  await tare.fill('30000');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'form-entry');
  await press(info, page.getByRole('button', { name: 'Save and add another' }));
  await expect(page.getByText('Saved T-100')).toBeVisible();

  // Second entry: the unit and truck are already chosen and the cursor is in the ticket.
  await expect(page.getByRole('group', { name: 'Farm unit' }).getByRole('link', { name: 'North 40' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Truck' }).getByRole('link', { name: 'Truck 1' })).toBeVisible();
  await expect(ticket).toHaveValue('');
  await expect(ticket).toBeFocused();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'form-kept-values');
  await ticket.fill('T-101');
  await gross.fill('61000.5');
  await tare.fill('20000');

  // Leaving now asks first; Stay keeps the entry.
  await page.getByRole('link', { name: 'Back to tables' }).click();
  const ask = page.getByRole('alertdialog', { name: 'Leave this form? What you typed or added will be lost.' });
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: 'Stay' }).click();
  await expect(ticket).toHaveValue('T-101');

  await press(info, page.getByRole('button', { name: 'Save', exact: true }));
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Net weight', { exact: true })).toHaveText('41000.5');
  const after = await localDay();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'form-saved');

  // Back goes to a fresh entry, then to the app, without asking: nothing was typed in either.
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Load entry' })).toBeVisible();
  await expect(ticket).toHaveValue('');
  await page.goBack();
  await expect(page.getByRole('button', { name: 'Rename app Shop' })).toBeVisible();

  // Both loads have today's date in the account's zone (the browser's, taken at sign-up), the unit and the truck.
  await page.getByRole('link', { name: 'Loads', exact: true }).click();
  for (const n of [1, 2]) {
    await openRecord(page, info, n);
    expect([before, after]).toContain(await page.getByLabel('Date', { exact: true }).inputValue());
    await expect(page.getByRole('group', { name: 'Farm unit' }).getByRole('link', { name: 'North 40' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Truck' }).getByRole('link', { name: 'Truck 1' })).toBeVisible();
    await page.getByRole('link', { name: 'Back to Loads' }).click();
  }

  // The form is changed: Tare taken off it and the form renamed Quick load.
  await page.getByRole('region', { name: 'Forms' }).getByRole('link', { name: 'Edit Load entry' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Load entry' })).toBeVisible();
  await line('Tare').getByLabel('On the form').selectOption({ label: 'Not on the form' });
  await page.getByLabel('Form name').fill('Quick load');
  await expectNoSidewaysScroll(page, info);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Rename table Loads' })).toBeVisible();
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await expect(page.getByRole('link', { name: 'Fill in Load entry' })).toHaveCount(0);
  await press(info, page.getByRole('link', { name: 'Fill in Quick load' }));
  await expect(page.getByRole('heading', { name: 'Quick load' })).toBeVisible();
  expect(await page.locator('.form-fill [data-field-id] .field-label').allTextContents()).toEqual(['Farm unit', 'Truck', 'Ticket', 'Gross']);
  await expect(page.getByLabel('Tare', { exact: true })).toHaveCount(0);
});

/** True when the whole of the element is on the screen. */
async function onScreen(page: Page, target: Locator): Promise<boolean> {
  const box = await target.boundingBox();
  const height = await page.evaluate(() => window.innerHeight);
  return box !== null && box.y >= 0 && box.y + box.height <= height;
}

test('a failed save on a phone: the message is on the screen, what was typed stays, and Try again saves it', async ({ page, request }, info) => {
  test.skip(!isPhone(info), 'phone screens only');
  await signUpAndOpenShop(page, request, info);
  await newTable(page, info, 'Scale tickets');
  const names = ['Ticket', 'Farm', 'Field', 'Crop', 'Driver', 'Truck', 'Notes'];
  for (const name of names) await addField(page, info, { name, kind: 'Text' });

  /** Fills every field on the new-record page with its own name and a number. */
  async function fillAll(n: number) {
    for (const name of names) await page.getByLabel(name, { exact: true }).fill(`${name} ${n}`);
  }
  async function expectTyped(n: number) {
    for (const name of names) await expect(page.getByLabel(name, { exact: true })).toHaveValue(`${name} ${n}`);
  }
  /** Answers the next save of a record with `status` and `error`, and lets every later one through. */
  async function failNextSave(status: number, error: { code: string; message: string }) {
    let failed = false;
    await page.route('**/api/tables/*/records', async (route) => {
      if (route.request().method() !== 'POST' || failed) return route.fallback();
      failed = true;
      await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ error }) });
    });
  }

  // The server is busy for one save.
  await failNextSave(503, { code: 'busy', message: 'Someone else is changing this app. Try again.' });
  await page.getByRole('button', { name: 'New record' }).click();
  await fillAll(1);
  await press(info, page.getByRole('button', { name: 'Save', exact: true }));
  const busy = page.getByRole('alert').filter({ hasText: 'Not saved. Someone else is changing this app. Try again.' });
  await expect(busy).toBeVisible();
  await expect(busy).toBeFocused();
  expect(await onScreen(page, busy)).toBe(true);
  await expectTyped(1);
  await shot(page, info, 'save-busy');
  await press(info, busy.getByRole('button', { name: 'Try again' }));
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);

  // The session ends during the next save: the page stays under the sign-in dialog, and signing in carries on.
  await page.unrouteAll();
  await failNextSave(401, { code: 'unauthenticated', message: 'Sign in to continue' });
  await page.getByRole('button', { name: 'New record' }).click();
  await fillAll(2);
  await press(info, page.getByRole('button', { name: 'Save', exact: true }));
  const dialog = page.getByRole('dialog', { name: 'Your session ended' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Sign in to carry on. What you typed is kept.')).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'session-ended');
  await dialog.getByLabel('Password').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Sign in' }).click();
  await expect(dialog).toBeHidden();
  const ended = page.getByRole('alert').filter({ hasText: 'Not saved. Your session ended. Sign in, then try again.' });
  await expect(ended).toBeVisible();
  expect(await onScreen(page, ended)).toBe(true);
  await expectTyped(2);
  await press(info, ended.getByRole('button', { name: 'Try again' }));
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  await expect(page.getByRole('link', { name: 'Open record 2' })).toBeVisible();

  // In the designer the message sits in the bar with Save, never under it.
  await page.unrouteAll();
  let failedForm = false;
  await page.route('**/api/tables/*/forms', async (route) => {
    if (route.request().method() !== 'POST' || failedForm) return route.fallback();
    failedForm = true;
    await route.fulfill({ status: 503, contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } }) });
  });
  await page.getByRole('region', { name: 'Forms' }).getByRole('link', { name: 'New form' }).click();
  await page.getByLabel('Form name').fill('Tickets');
  await press(info, page.getByRole('button', { name: 'Save', exact: true }));
  const designBusy = page.getByRole('alert').filter({ hasText: 'Not saved. Someone else is changing this app. Try again.' });
  await expect(designBusy).toBeFocused();
  expect(await onScreen(page, designBusy)).toBe(true);
  // Nothing of the bar is drawn over the message: the element at its centre is the message itself.
  const covered = await designBusy.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return top !== null && !el.contains(top);
  });
  expect(covered).toBe(false);
  await shot(page, info, 'designer-busy');
  await press(info, designBusy.getByRole('button', { name: 'Try again' }));
  await expect(page.getByRole('region', { name: 'Forms' }).getByRole('link', { name: 'Fill in Tickets' })).toBeVisible();
});

/** A PNG of one flat colour, made here so no picture file is kept in the repository. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body) >>> 0, 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);                         // 8 bits a channel, RGB
  const row = Buffer.alloc(1 + width * 3, 0x66);
  row[0] = 0;                                             // no filter
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

/** An EXIF block saying the camera was turned a quarter (orientation 6); it goes right after a JPEG's first two bytes. */
const EXIF_TURNED = [0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
  0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];

/** A 3000 x 2000 JPEG drawn in the page and marked as taken with the phone turned, so upright it is 2000 x 3000. */
async function turnedPhoto(page: Page): Promise<Buffer> {
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 3000;
    canvas.height = 2000;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#667788';
    ctx.fillRect(0, 0, 3000, 2000);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/jpeg', 0.9));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  const jpeg = Buffer.from(bytes);
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from(EXIF_TURNED), jpeg.subarray(2)]);
}

/** The pixel size of a picture the app serves, read by the page's own decoder. */
function pictureSize(page: Page, src: string): Promise<[number, number]> {
  return page.evaluate(async (url) => {
    const img = new Image();
    img.src = url;
    await img.decode();
    return [img.naturalWidth, img.naturalHeight] as [number, number];
  }, src);
}

test('attachments: a scale ticket photo on a load form, and photos and a PDF on a work order', async ({ page, request }, info) => {
  test.setTimeout(90_000);
  await signUpAndOpenShop(page, request, info);

  // A farm unit and a truck to pick.
  for (const [table, name] of [['Farm Units', 'North 40'], ['Trucks', 'Truck 1']] as const) {
    await newTable(page, info, table);
    await addField(page, info, { name: 'Name', kind: 'Text', required: true });
    await page.getByRole('button', { name: 'New record' }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).toHaveURL(/\/tables\/[^/]+$/);
    await page.getByRole('link', { name: 'Back to tables' }).click();
  }

  // Loads with a Scale ticket attachment field, and a Load entry form that requires it.
  await newTable(page, info, 'Loads');
  await addField(page, info, { name: 'Ticket', kind: 'Text' });
  await addField(page, info, { name: 'Farm unit', kind: 'Link to another table', selects: { 'Table to link to': 'Farm Units' } });
  await addField(page, info, { name: 'Truck', kind: 'Link to another table', selects: { 'Table to link to': 'Trucks' } });
  await addField(page, info, { name: 'Gross', kind: 'Number' });
  await addField(page, info, { name: 'Scale ticket', kind: 'Attachment' });
  await page.getByRole('region', { name: 'Forms' }).getByRole('link', { name: 'New form' }).click();
  await page.getByLabel('Form name').fill('Load entry');
  const line = (name: string) => page.getByRole('group', { name, exact: true });
  await expect(line('Scale ticket').getByLabel('On the form').locator('option')).toHaveText(['Shown', 'Not on the form']);
  await expect(line('Scale ticket').getByLabel('Default')).toHaveCount(0);
  await line('Scale ticket').getByLabel('Required', { exact: true }).check();
  await expectNoSidewaysScroll(page, info);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Rename table Loads' })).toBeVisible();

  // The driver opens the form from the app page and fills in the load.
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await press(info, page.getByRole('link', { name: 'Fill in Load entry' }));
  await expect(page.getByRole('heading', { name: 'Load entry' })).toBeVisible();
  await page.getByLabel('Search for Farm unit').fill('North');
  await page.locator('.link-results').getByRole('button', { name: 'North 40' }).click();
  await page.getByLabel('Search for Truck').fill('Truck 1');
  await page.locator('.link-results').getByRole('button', { name: 'Truck 1' }).click();
  await page.getByLabel('Ticket', { exact: true }).fill('T-100');
  await page.getByLabel('Gross', { exact: true }).fill('80000');
  const ticket = page.getByRole('group', { name: 'Scale ticket' });
  const save = page.getByRole('button', { name: 'Save', exact: true });

  // Without the ticket the load is not saved, and the field says why.
  await press(info, save);
  await expect(ticket).toHaveAccessibleDescription('Required This field is required');
  await expect(page.getByLabel('Ticket', { exact: true })).toHaveValue('T-100');

  // A web page named as a photo is refused in words, and can only be removed.
  await page.getByLabel('Add files to Scale ticket').setInputFiles(
    { name: 'ticket.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('<!doctype html><script>alert(1)</script>') });
  const refused = ticket.getByRole('listitem').filter({ hasText: 'ticket.jpg' });
  await expect(refused.getByText("Not uploaded. That kind of file can't be attached")).toBeVisible();
  await expect(refused.getByRole('button', { name: 'Try again ticket.jpg' })).toHaveCount(0);
  await press(info, refused.getByRole('button', { name: 'Remove ticket.jpg' }));
  await expect(refused).toHaveCount(0);

  // Take photo is for touch screens. (WebKit's touch reporting under the test runner is not relied on.)
  if (info.project.name === 'phone') await expect(ticket.getByRole('button', { name: 'Take photo' })).toBeVisible();
  if (info.project.name === 'desktop') await expect(ticket.getByRole('button', { name: 'Take photo' })).toHaveCount(0);
  const camera = info.project.name === 'phone';

  // The photo's first upload is answered busy; it stays in the list and Try again sends it.
  let failed = false;
  await page.route('**/api/tables/*/fields/*/files', async (route) => {
    if (failed) return route.fallback();
    failed = true;
    await route.fulfill({ status: 503, contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'busy', message: 'Too many uploads at once. Try again in a moment.' } }) });
  });
  await page.getByLabel(camera ? 'Take a photo for Scale ticket' : 'Add files to Scale ticket')
    .setInputFiles({ name: 'IMG_0042.jpg', mimeType: 'image/jpeg', buffer: await turnedPhoto(page) });
  await expect(ticket.getByText('Not uploaded. Too many uploads at once. Try again in a moment.')).toBeVisible();
  // The real upload is not sent through the interception.
  await page.unrouteAll();
  await expect(save).toBeEnabled();
  await press(info, ticket.getByRole('button', { name: 'Try again IMG_0042.jpg' }));
  const shown = ticket.getByRole('link', { name: 'Open IMG_0042.jpg' });
  await expect(shown).toBeVisible();

  // Its thumbnail was made in the browser from the upright photo: 267 x 400, drawn as a 72 px square.
  const thumb = shown.locator('img');
  await expect.poll(() => thumb.evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 15_000 }).toBe(267);
  expect(await thumb.evaluate((img: HTMLImageElement) => [img.naturalHeight, img.getBoundingClientRect().width, img.getBoundingClientRect().height]))
    .toEqual([400, 72, 72]);
  if (isPhone(info)) {
    for (const control of await ticket.getByRole('button').all()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  }
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'attachment-form');
  await press(info, save);
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();

  // The next person finds the load in the table and opens it: the photo is there, upright and shrunk to 2400 px.
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await page.getByRole('link', { name: 'Loads', exact: true }).click();
  if (isPhone(info)) await expect(page.getByRole('row').nth(1)).toContainText('1 file');
  else await expect(page.getByRole('link', { name: 'Scale ticket for record 1: 1 file' })).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'attachment-grid');
  await openRecord(page, info, 1);
  const onRecord = page.getByRole('group', { name: 'Scale ticket' });
  const photo = onRecord.getByRole('link', { name: 'Open IMG_0042.jpg' });
  const photoPath = (await photo.getAttribute('href'))!;
  expect(photoPath).toMatch(/^\/api\/files\/[0-9a-f-]{36}$/);
  expect(await pictureSize(page, photoPath)).toEqual([1600, 2400]);
  const served = await page.request.get(photoPath);
  expect([served.status(), served.headers()['content-type'], served.headers()['x-content-type-options'], served.headers()['content-security-policy']])
    .toEqual([200, 'image/jpeg', 'nosniff', "sandbox; default-src 'none'; style-src 'unsafe-inline'"]);
  expect(served.headers()['content-disposition']).toContain('inline; filename="IMG_0042.jpg"');
  // It opens full size in a tab of its own; someone not signed in gets nothing.
  const [opened] = await Promise.all([page.waitForEvent('popup'), press(info, photo)]);
  await expect.poll(() => opened.url()).toContain(photoPath);
  await opened.close();
  expect((await request.get(photoPath)).status()).toBe(401);

  // Removing it and saving takes it away for good.
  // From the keyboard, so focus is on the button as it goes: focus stays in the field rather than falling to the page.
  await onRecord.getByRole('button', { name: 'Remove IMG_0042.jpg' }).focus();
  await page.keyboard.press('Enter');
  await expect(photo).toHaveCount(0);
  expect(await onRecord.evaluate((group) => group.contains(document.activeElement) && document.activeElement !== group)).toBe(true);
  await press(info, page.getByRole('button', { name: 'Save', exact: true }));
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  // The grid has drawn the load before it is checked for a file count.
  if (isPhone(info)) {
    await expect(page.getByRole('link', { name: 'Open record 1' })).toBeVisible();
    await expect(page.getByRole('row').nth(1)).not.toContainText('1 file');
  } else {
    await expect(page.getByLabel('Ticket for record 1')).toHaveValue('T-100');
    await expect(page.getByRole('link', { name: /^Scale ticket for record 1/ })).toHaveCount(0);
  }
  expect((await page.request.get(photoPath)).status()).toBe(404);

  // Work Orders with Photos: two pictures and a PDF, added on the record page.
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await newTable(page, info, 'Work Orders');
  await addField(page, info, { name: 'Title', kind: 'Text' });
  await addField(page, info, { name: 'Photos', kind: 'Attachment' });
  await page.getByRole('button', { name: 'New record' }).click();
  await page.getByLabel('Title', { exact: true }).fill('Hydraulic leak');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  await openRecord(page, info, 1);
  const photos = page.getByRole('group', { name: 'Photos' });
  await page.getByLabel('Add files to Photos').setInputFiles([
    { name: 'left.png', mimeType: 'image/png', buffer: png(3000, 2000) },
    { name: 'right.png', mimeType: 'image/png', buffer: png(640, 480) },
    { name: 'invoice.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n') },
  ]);
  // The large picture was redrawn as a JPEG; the small one and the PDF went as they are. They join in the order they were
  // picked, whichever finishes first. Decoding and redrawing the large picture is the slowest step, in WebKit most of all.
  for (const name of ['left.jpg', 'right.png', 'invoice.pdf']) await expect(photos.getByRole('link', { name: `Open ${name}` })).toBeVisible({ timeout: 15_000 });
  expect(await photos.getByRole('link').evaluateAll((links) => links.map((a) => a.getAttribute('aria-label'))))
    .toEqual(['Open left.jpg', 'Open right.png', 'Open invoice.pdf']);
  await expect(photos.getByRole('link', { name: 'Open invoice.pdf' })).toContainText('PDF');
  await expect(page.getByText('Wait for the uploads to finish')).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'attachment-record');
  await press(info, page.getByRole('button', { name: 'Save', exact: true }));
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);

  // The grid draws the first two of the three files and says how many there are.
  let filesCell: Locator;
  if (isPhone(info)) {
    await expect(page.getByRole('link', { name: 'Open record 1' })).toBeVisible();
    await expect(page.getByRole('row').nth(1)).toContainText('3 files');
    filesCell = page.getByRole('row').nth(1).locator('.grid-files');
  } else {
    await expect(page.getByLabel('Title for record 1')).toHaveValue('Hydraulic leak');
    filesCell = page.getByRole('link', { name: 'Photos for record 1: 3 files' });
    await expect(filesCell).toBeVisible();
  }
  await expect(filesCell.locator('.file-thumb')).toHaveCount(2);

  // Deleting the field would take the three files with it, and says so; it is left alone.
  await page.getByRole('button', { name: 'Field options for Photos' }).click();
  await page.getByRole('dialog', { name: 'Field options for Photos' }).getByRole('button', { name: 'Delete field' }).click();
  const question = page.getByRole('alertdialog');
  await expect(question).toContainText('Delete "Photos" and 3 attached files? This can\'t be undone.');
  await question.getByRole('button', { name: 'Cancel' }).click();

  // They are there for the next person, and deleting the record removes them.
  await openRecord(page, info, 1);
  await expect(page.getByRole('group', { name: 'Photos' }).getByRole('link')).toHaveCount(3);
  const leftPath = (await page.getByRole('link', { name: 'Open left.jpg' }).getAttribute('href'))!;
  const pdfPath = (await page.getByRole('link', { name: 'Open invoice.pdf' }).getAttribute('href'))!;
  expect(await pictureSize(page, leftPath)).toEqual([2400, 1600]);
  const pdf = await page.request.get(pdfPath);
  // A PDF opens in the browser's own viewer, which does not draw a sandboxed document; nothing in it may run or load.
  expect([pdf.status(), pdf.headers()['content-type'], pdf.headers()['x-content-type-options'], pdf.headers()['content-security-policy']])
    .toEqual([200, 'application/pdf', 'nosniff', "default-src 'none'"]);
  expect(pdf.headers()['content-disposition']).toContain('inline; filename="invoice.pdf"');
  await press(info, page.getByRole('button', { name: 'Delete', exact: true }));
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  expect([(await page.request.get(leftPath)).status(), (await page.request.get(pdfPath)).status()]).toEqual([404, 404]);
});

/**
 * A fixed-offset zone where it is now about midday. The account takes the browser's zone at sign-up, so every "today" and
 * "this month" of a test run in it is hours from a change of day, whatever the hour or the day of the month it runs on.
 * Its day is always UTC's day, so these tests do not prove that the server works out today in the account's zone rather
 * than in UTC. The server tests do: server/test/report-filter.test.ts sets an account's zone to Pacific/Auckland and reads
 * `today` and `yesterday` through the store; report-dates.test.ts checks `todayIn` against the database's own date in 11
 * zones across midnight and daylight-saving changes; report-groups.test.ts runs reports in database sessions set to
 * Pacific/Kiritimati and Pacific/Pago_Pago and checks no stored date changes group.
 */
function middayZone(): string {
  const offset = 12 - new Date().getUTCHours();
  // Etc/GMT names count the other way: Etc/GMT-5 is five hours ahead of UTC.
  return offset === 0 ? 'Etc/GMT' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
}

test.describe(() => {
  test.use({ timezoneId: middayZone() });

  const localDay = (page: Page) => page.evaluate(() => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));

  test('reports: open work orders by machine and overdue work orders', async ({ page, request }, info) => {
    // It builds two tables and a report through the pages; WebKit on a loaded machine has taken over 20 s.
    test.setTimeout(90_000);
    await signUpAndOpenShop(page, request, info);
    const today = await localDay(page);

    // Equipment with two machines; Work Orders with Title, Equipment, Status, Due, Cost and Done.
    await newTable(page, info, 'Equipment');
    await addField(page, info, { name: 'Name', kind: 'Text', required: true });
    for (const name of ['JD 8245R', 'Kubota M7']) {
      await page.getByRole('button', { name: 'New record' }).click();
      await page.getByLabel('Name', { exact: true }).fill(name);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page).toHaveURL(/\/tables\/[^/]+$/);
    }
    await page.getByRole('link', { name: 'Back to tables' }).click();
    await newTable(page, info, 'Work Orders');
    await addField(page, info, { name: 'Title', kind: 'Text', required: true });
    await addField(page, info, { name: 'Equipment', kind: 'Link to another table', selects: { 'Table to link to': 'Equipment' } });
    await addField(page, info, { name: 'Status', kind: 'Choice list', choices: ['Open', 'Waiting', 'Done'] });
    await addField(page, info, { name: 'Due', kind: 'Date' });
    await addField(page, info, { name: 'Cost', kind: 'Number' });
    await addField(page, info, { name: 'Done', kind: 'Checkbox' });
    const orders: [string, string, string, number, string][] = [
      ['Hydraulic leak', 'JD 8245R', 'Open', -3, '1250.50'], ['Replace filter', 'JD 8245R', 'Waiting', 5, '300'],
      ['Seat cushion', 'Kubota M7', 'Open', -1, '0.1'], ['Tyres', 'Kubota M7', 'Done', -10, '400'],
    ];
    for (const [title, machine, status, due, cost] of orders) {
      await page.getByRole('button', { name: 'New record' }).click();
      await page.getByLabel('Title', { exact: true }).fill(title);
      await page.getByLabel('Search for Equipment').fill(machine.slice(0, 4));
      await page.locator('.link-results').getByRole('button', { name: machine }).click();
      // A short choice list is a row of buttons on the record page.
      const choice = page.getByRole('group', { name: 'Status', exact: true }).getByRole('button', { name: status, exact: true });
      await choice.click();
      await expect(choice).toHaveAttribute('aria-pressed', 'true');
      await page.getByLabel('Due', { exact: true }).fill(addDays(today, due));
      await page.getByLabel('Cost', { exact: true }).fill(cost);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page).toHaveURL(/\/tables\/[^/]+$/);
    }

    // The foreman designs Open work orders by machine.
    await page.getByRole('region', { name: 'Reports' }).getByRole('link', { name: 'New report' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'New report' })).toBeVisible();
    await page.getByLabel('Report name').fill('Open work orders by machine');
    await press(info, page.getByRole('button', { name: 'Add condition' }));
    const c1 = page.getByRole('group', { name: 'Condition 1' });
    await c1.getByLabel('Field', { exact: true }).selectOption({ label: 'Status' });
    await c1.getByLabel('Condition', { exact: true }).selectOption({ label: 'is not' });
    await c1.getByLabel('Choice', { exact: true }).selectOption('Done');
    const shown = (name: string) => page.getByRole('group', { name: 'Fields shown' }).getByRole('group', { name, exact: true });
    for (const name of ['Equipment', 'Status', 'Done']) await shown(name).getByLabel('Show', { exact: true }).uncheck();
    await press(info, page.getByRole('button', { name: 'Add sort' }));
    await page.getByRole('group', { name: 'Sort 1' }).getByLabel('Sort by', { exact: true }).selectOption({ label: 'Due' });
    await page.getByRole('group', { name: 'Grouping', exact: true }).getByLabel('Group by', { exact: true }).selectOption({ label: 'Equipment' });
    await page.getByRole('group', { name: 'Totals of Cost' }).getByLabel('Sum', { exact: true }).check();
    if (isPhone(info)) {
      for (const control of await page.locator('.report-design').getByRole('button').all()) {
        if (await control.isVisible()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(48);
      }
      for (const control of await page.locator('.report-design select').all()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(48);
    }
    const preview = page.getByRole('region', { name: 'Preview' });
    await press(info, preview.getByRole('button', { name: 'Preview' }));
    await expect(preview).toContainText('Seat cushion');
    await expect(preview).not.toContainText('Tyres');
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'report-designer');
    await press(info, page.getByRole('button', { name: 'Save', exact: true }));

    // The report page: each machine's group with its count and total, and the report's total.
    await expect(page.getByRole('heading', { level: 1, name: 'Open work orders by machine' })).toBeVisible();
    await expect(page.getByText('Work Orders where Status is not Done, grouped by Equipment, sorted by Due')).toBeVisible();
    if (isPhone(info)) {
      // A phone draws the records as cards, one link each, under their machine.
      const jd = page.getByRole('region', { name: 'JD 8245R' });
      await expect(jd.getByRole('link', { name: 'Open Hydraulic leak' })).toBeVisible();
      await expect(page.getByRole('table')).toHaveCount(0);
      await expect(jd).toContainText('2 records');
      await expect(jd).toContainText('Sum 1550.5 of Cost');
      const kubota = page.getByRole('region', { name: 'Kubota M7' });
      await expect(kubota).toContainText('1 record');
      await expect(kubota).toContainText('Sum 0.1 of Cost');
      await expect(page.getByRole('region', { name: 'Total', exact: true })).toContainText('Sum 1550.6 of Cost');
    } else {
      await expect(page.getByRole('row', { name: 'JD 8245R 2 records', exact: true })).toBeVisible();
      await expect(page.getByRole('row', { name: 'Total for JD 8245R Sum 1550.5', exact: true })).toBeVisible();
      await expect(page.getByRole('row', { name: 'Kubota M7 1 record', exact: true })).toBeVisible();
      await expect(page.getByRole('row', { name: 'Total for Kubota M7 Sum 0.1', exact: true })).toBeVisible();
      await expect(page.getByRole('row', { name: 'Total Sum 1550.6', exact: true })).toBeVisible();
    }
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'report-list');

    // A second condition, Due is on or before today, makes it Overdue work orders.
    await page.getByRole('link', { name: 'Edit report' }).click();
    await page.getByLabel('Report name').fill('Overdue work orders');
    await press(info, page.getByRole('button', { name: 'Add condition' }));
    const c2 = page.getByRole('group', { name: 'Condition 2' });
    await c2.getByLabel('Field', { exact: true }).selectOption({ label: 'Due' });
    await c2.getByLabel('Condition', { exact: true }).selectOption({ label: 'is on or before' });
    await expect(c2.getByLabel('Date or period', { exact: true })).toHaveValue('today');
    await press(info, page.getByRole('button', { name: 'Save', exact: true }));
    await expect(page.getByRole('heading', { level: 1, name: 'Overdue work orders' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open Hydraulic leak' })).toBeVisible();
    await expect(page.getByText('Replace filter')).toHaveCount(0);

    // On the app page the report opens from its card, and a record opens from the report.
    await page.getByRole('link', { name: 'Back to Work Orders' }).click();
    await page.getByRole('link', { name: 'Back to tables' }).click();
    await press(info, page.getByRole('link', { name: 'Open Overdue work orders' }));
    await expect(page.getByRole('heading', { level: 1, name: 'Overdue work orders' })).toBeVisible();
    await press(info, page.getByRole('link', { name: 'Open Seat cushion' }));
    await expect(page.getByRole('heading', { name: 'Record' })).toBeVisible();
    await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Seat cushion');

    // A field the report groups by can't be deleted, and the refusal names the report.
    await page.goBack();
    await page.getByRole('link', { name: 'Back to Work Orders' }).click();
    await page.getByRole('button', { name: 'Field options for Equipment' }).click();
    await page.getByRole('dialog', { name: 'Field options for Equipment' }).getByRole('button', { name: 'Delete field' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByRole('alertdialog')).toContainText('Reports depend on this field: Overdue work orders');
    for (const button of await page.getByRole('alertdialog').getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(48);
    await expectNoSidewaysScroll(page, info);
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Field options for Equipment' })).toBeVisible();
  });

  test('reports: loads this month by farm unit, with the days under each unit', async ({ page, request }, info) => {
    await signUpAndOpenShop(page, request, info);
    const today = await localDay(page);
    await newTable(page, info, 'Farm Units');
    await addField(page, info, { name: 'Name', kind: 'Text', required: true });
    for (const name of ['North 40', 'South 80']) {
      await page.getByRole('button', { name: 'New record' }).click();
      await page.getByLabel('Name', { exact: true }).fill(name);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page).toHaveURL(/\/tables\/[^/]+$/);
    }
    await page.getByRole('link', { name: 'Back to tables' }).click();
    await newTable(page, info, 'Loads');
    await addField(page, info, { name: 'Ticket', kind: 'Text' });
    await addField(page, info, { name: 'Farm unit', kind: 'Link to another table', selects: { 'Table to link to': 'Farm Units' } });
    await addField(page, info, { name: 'Date', kind: 'Date' });
    await addField(page, info, { name: 'Gross', kind: 'Number' });
    await addField(page, info, { name: 'Tare', kind: 'Number' });
    await addField(page, info, { name: 'Net', kind: 'Formula', formula: '[Gross] - [Tare]', result: 'number' });
    for (const [ticket, unit, gross, tare] of [['T-1', 'North 40', '80000.1', '30000'], ['T-2', 'North 40', '79000.2', '30000'], ['T-3', 'South 80', '60000', '29000.5']]) {
      await page.getByRole('button', { name: 'New record' }).click();
      await page.getByLabel('Ticket', { exact: true }).fill(ticket!);
      await page.getByLabel('Search for Farm unit').fill(unit!.slice(0, 5));
      await page.locator('.link-results').getByRole('button', { name: unit! }).click();
      await page.getByLabel('Date', { exact: true }).fill(today);
      await page.getByLabel('Gross', { exact: true }).fill(gross!);
      await page.getByLabel('Tare', { exact: true }).fill(tare!);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page).toHaveURL(/\/tables\/[^/]+$/);
    }
    await page.getByRole('region', { name: 'Reports' }).getByRole('link', { name: 'New report' }).click();
    await page.getByLabel('Report name').fill('Loads this month by farm unit');
    await page.getByLabel('Kind').selectOption({ label: 'Summary' });
    await press(info, page.getByRole('button', { name: 'Add condition' }));
    await page.getByRole('group', { name: 'Condition 1' }).getByLabel('Field', { exact: true }).selectOption({ label: 'Date' });
    await page.getByRole('group', { name: 'Condition 1' }).getByLabel('Date or period', { exact: true }).selectOption({ label: 'this month' });
    await press(info, page.getByRole('button', { name: 'Add grouping' }));
    await page.getByRole('group', { name: 'Grouping 1' }).getByLabel('Group by', { exact: true }).selectOption({ label: 'Farm unit' });
    await press(info, page.getByRole('button', { name: 'Add grouping' }));
    await page.getByRole('group', { name: 'Grouping 2' }).getByLabel('Group by', { exact: true }).selectOption({ label: 'Date' });
    for (const [n, fn] of [[1, 'Sum'], [2, 'Average']] as const) {
      await press(info, page.getByRole('button', { name: 'Add value' }));
      await page.getByRole('group', { name: `Value ${n}` }).getByLabel('Value', { exact: true }).selectOption({ label: fn });
      await page.getByRole('group', { name: `Value ${n}` }).getByLabel('Of', { exact: true }).selectOption({ label: 'Net' });
    }
    await expectNoSidewaysScroll(page, info);
    await press(info, page.getByRole('button', { name: 'Save', exact: true }));
    await expect(page.getByRole('heading', { level: 1, name: 'Loads this month by farm unit' })).toBeVisible();
    const rows = page.getByRole('table').getByRole('row');
    await expect(rows).toHaveText([
      /Farm unit, then Date\s*Count\s*Sum of Net\s*Average of Net/,
      /North 40\s*2\s*99000\.3\s*49500\.15/, new RegExp(`${today}\\s*2\\s*99000\\.3\\s*49500\\.15`),
      /South 80\s*1\s*30999\.5\s*30999\.5/, new RegExp(`${today}\\s*1\\s*30999\\.5\\s*30999\\.5`),
      /Total\s*3\s*129999\.8\s*43333\.2667/]);
    if (isPhone(info)) {
      // The counts and values stay on one line each; a summary wider than the screen scrolls in its own box.
      const box = page.locator('.report-page .report-scroll');
      expect(await box.evaluate((el) => [getComputedStyle(el).overflowX, el.getBoundingClientRect().right <= document.documentElement.clientWidth]))
        .toEqual(['auto', true]);
    }
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'report-summary');
  });
});
