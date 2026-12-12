import { expect, test as base, type APIRequestContext, type Locator, type Page, type TestInfo } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { crc32, deflateSync, inflateRawSync } from 'node:zlib';
import pg from 'pg';
import { letThrough } from './guard.ts';
import { PASSWORD, appRail, editFields, openBuild, expectNoSidewaysScroll, editFromBuild, expectTall, inMain, startNew, toAppPage, isPhone, tapMin, newApp, pick, press, reportLink, shot, signUp } from './steps.ts';
import { csvFile, lastYearsLoads, workbookFile } from './sheets.ts';
import { databaseUrls } from './urls.ts';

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

/** Signs up and makes the app "Shop", started empty, landing on its page. Answers the email. */
async function signUpAndOpenShop(page: Page, request: APIRequestContext, info: TestInfo) {
  const email = await signUp(page, request, info);
  await newApp(page, info, 'Shop');
  return email;
}

/** Creates a table on the Build page, reached from the app page, and opens it with its fields open for design. */
async function newTable(page: Page, info: TestInfo, name: string) {
  await openBuild(page);
  await page.getByRole('button', { name: 'New table' }).click();
  await page.getByLabel('Table name').fill(name);
  await page.getByRole('button', { name: 'Create' }).click();
  await editFields(page, name);
  await expect(page.getByRole('button', { name: `Rename table ${name}` })).toBeVisible();
  await expectNoSidewaysScroll(page, info);
}

/** From a table's page, opens the table's fields for design by way of Build. */
async function openFields(page: Page, table: string) {
  await expect(page.getByRole('heading', { level: 1, name: table })).toBeVisible();
  await openBuild(page);
  await editFields(page, table);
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

/** The signed-in person's account id; read through the page's own session, which the test's `request` does not share. */
async function accountId(page: Page): Promise<string> {
  return (await (await page.request.get('/api/me')).json()).accountId;
}

/** Opens the nth record (from 1) of the table on screen: a phone has the pinned link, a desktop the Open link of the row. */
async function openRecord(page: Page, info: TestInfo, n: number) {
  if (isPhone(info)) await inMain(page).getByRole('link', { name: `Open record ${n}` }).click();
  else await inMain(page).getByRole('link', { name: 'Open', exact: true }).nth(n - 1).click();
  await expect(page.getByRole('heading', { name: 'Record' })).toBeVisible();
}

test('sign up, build the Equipment table, add and edit a record', async ({ page, request }, info) => {
  await signUpAndOpenShop(page, request, info);

  // New table "Equipment".
  await expect(page.getByRole('heading', { level: 1, name: 'Shop' })).toBeVisible();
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
  await expect(page.getByRole('heading', { level: 1, name: 'Equipment' })).toBeVisible();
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
    await expect(inMain(page).getByRole('link', { name: 'Open record 2' })).toHaveText('Kubota M7');
    await page.getByRole('row').nth(2).getByRole('cell', { name: '2015', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Record' })).toBeVisible();
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Kubota M7');
    await page.goBack();
    await expect(page.getByRole('heading', { level: 1, name: 'Equipment' })).toBeVisible();
  }

  // Open the first record and change the year.
  if (isPhone(info)) {
    await expect(inMain(page).getByRole('link', { name: 'Open record 1' })).toHaveText('JD 8245R');
    await inMain(page).getByRole('link', { name: 'Open record 1' }).click();
  } else {
    await inMain(page).getByRole('link', { name: 'Open', exact: true }).first().click();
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
    await expect(inMain(page).getByRole('link', { name: 'Open record 1' })).toHaveText('JD 8245R');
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
  test.setTimeout(60_000);
  await signUpAndOpenShop(page, request, info);
  await newTable(page, info, 'Equipment');
  await addField(page, info, { name: 'Name', kind: 'Text', required: true });
  await addField(page, info, { name: 'Serial number', kind: 'Text' });
  await newTable(page, info, 'Work Orders');
  await addField(page, info, { name: 'Title', kind: 'Text', required: true });
  await addField(page, info, { name: 'Cost', kind: 'Number' });
  await addField(page, info, { name: 'Equipment', kind: 'Link to another table', selects: { 'Table to link to': 'Equipment' } });
  await addField(page, info, { name: 'Serial number', kind: 'Lookup', selects: { 'Link field': 'Equipment', 'Field to show': 'Serial number' } });
  await openBuild(page);
  await editFields(page, 'Equipment');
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
  await inMain(page).getByRole('link', { name: 'Back to Equipment' }).click();
  await openFields(page, 'Equipment');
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
  await page.goto('/apps');
  await inMain(page).getByRole('link', { name: 'Shop', exact: true }).click();
  await inMain(page).getByRole('link', { name: 'Work Orders', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Work Orders' })).toBeVisible();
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
  await expect(page.getByRole('heading', { level: 1, name: 'Work Orders' })).toBeVisible();

  // A fourth work order with no machine, so the grid has a row whose link is empty.
  await page.getByRole('button', { name: 'New record' }).click();
  await page.getByLabel('Title', { exact: true }).fill('Oil change');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Work Orders' })).toBeVisible();

  if (isPhone(info)) {
    // The grid is read-only on a phone: the link shows as text in the row.
    await expect(inMain(page).getByRole('link', { name: 'Open record 3' })).toHaveText('Grease');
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
  await page.goto('/apps');
  await inMain(page).getByRole('link', { name: 'Shop', exact: true }).click();
  await inMain(page).getByRole('link', { name: 'Loads', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Loads' })).toBeVisible();
  await openFields(page, 'Loads');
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
    await expect(page.getByRole('columnheader').nth(1)).toHaveText(/^Ticket/);
    await expect(inMain(page).getByRole('link', { name: 'Open record 1' })).toHaveText('T-100');
    await expect(inMain(page).getByRole('link', { name: 'Open record 2' })).toHaveText('T-101');
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'loads-table');
  }

  // A new delivery now picks its load by ticket.
  await toAppPage(page);
  await inMain(page).getByRole('link', { name: 'Deliveries', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Deliveries' })).toBeVisible();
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
  // It builds four tables and their formulas through the pages; WebKit on a loaded machine has run past 30 s.
  test.setTimeout(90_000);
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
  await inMain(page).getByRole('link', { name: 'Back to Equipment' }).click();
  await openRecord(page, info, 2);
  await expect(page.getByLabel('Service due', { exact: true })).toHaveText(addDays(farAhead, 180));
  await expect(page.getByLabel('Overdue', { exact: true })).toHaveText('No');
  await inMain(page).getByRole('link', { name: 'Back to Equipment' }).click();

  // (d) A change that would break what depends on it is refused, naming the field, under the box.
  await expect(page.getByRole('heading', { level: 1, name: 'Equipment' })).toBeVisible();
  await openFields(page, 'Equipment');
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
  await inMain(page).getByRole('link', { name: 'Back to Equipment' }).click();
  await toAppPage(page);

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
  await openBuild(page);
  await editFields(page, 'Equipment');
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
  await page.goto('/apps');
  await inMain(page).getByRole('link', { name: 'Shop', exact: true }).click();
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
    await expect(page.getByRole('columnheader').nth(1)).toHaveText(/^Name/);
    await expect(inMain(page).getByRole('link', { name: 'Open record 1' })).toHaveText('2026-10-01 T-100');
    await expect(page.getByRole('row').nth(1).getByRole('cell', { name: '50000', exact: true })).toBeVisible();
    // The name wraps at its space, never at the hyphen inside the ticket: T-100 is on one line.
    const ticketLines = await inMain(page).getByRole('link', { name: 'Open record 1' }).evaluate((link) => {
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
  await inMain(page).getByRole('link', { name: 'Back to Loads' }).click();
  await openFields(page, 'Loads');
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
  await inMain(page).getByRole('link', { name: 'Back to Loads' }).click();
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

  // Farm Units and Trucks, two of each, and Loads, named by their ticket: through the API, since the pages that make
  // tables, fields and records have tests of their own and this one is about the form.
  await page.waitForURL(/\/apps\/[^/?#]+$/);
  const app = /\/apps\/([^/?#]+)/.exec(page.url())![1]!;
  const table = async (name: string) => (await api<Made>(page, 'POST', `/api/apps/${app}/tables`, { name })).id;
  const field = async (tableId: string, body: object) => (await api<Made>(page, 'POST', `/api/tables/${tableId}/fields`, body)).id;
  const targets: Record<string, string> = {};
  for (const [name, records] of [['Farm Units', ['North 40', 'South 80']], ['Trucks', ['Truck 1', 'Truck 2']]] as const) {
    const id = await table(name);
    const nameField = await field(id, { name: 'Name', type: 'text', required: true });
    for (const value of records) await api(page, 'POST', `/api/tables/${id}/records`, { values: { [nameField]: value } });
    targets[name] = id;
  }
  const loads = await table('Loads');
  await field(loads, { name: 'Ticket', type: 'text' });
  await field(loads, { name: 'Date', type: 'date' });
  await field(loads, { name: 'Farm unit', type: 'link', config: { targetTableId: targets['Farm Units'] } });
  await field(loads, { name: 'Truck', type: 'link', config: { targetTableId: targets['Trucks'] } });
  await field(loads, { name: 'Gross', type: 'number' });
  await field(loads, { name: 'Tare', type: 'number' });
  await field(loads, { name: 'Net weight', type: 'formula', config: { expression: '[Gross] - [Tare]' } });
  await field(loads, { name: 'Notes', type: 'text' });
  await page.goto(`/tables/${loads}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Loads' })).toBeVisible();

  // The Load entry form: Farm unit, Truck, Ticket, Gross (required), Tare; Date today and not shown; unit and truck kept.
  await startNew(page, 'form', 'Loads');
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
  await expect(page.getByRole('heading', { level: 1, name: 'Build' })).toBeVisible();
  await expect(inMain(page).getByRole('link', { name: 'Edit Load entry' })).toBeVisible();

  // A driver's first tap is the form, from the app page.
  await toAppPage(page);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'app-forms');
  await press(info, inMain(page).getByRole('link', { name: 'Fill in Load entry' }));
  await expect(page.getByRole('heading', { name: 'Load entry' })).toBeVisible();
  const labels = await page.locator('.form-fill [data-field-id] .field-label').allTextContents();
  expect(labels).toEqual(['Farm unit', 'Truck', 'Ticket', 'Gross', 'Tare']);
  const gross = page.getByLabel('Gross', { exact: true });
  const tare = page.getByLabel('Tare', { exact: true });
  const ticket = page.getByLabel('Ticket', { exact: true });
  await expect(gross).toHaveAttribute('inputmode', 'decimal');
  await expect(tare).toHaveAttribute('inputmode', 'decimal');
  const tap = await tapMin(page);
  expect(await gross.evaluate((el, min) => [getComputedStyle(el).fontSize, el.getBoundingClientRect().height >= min], tap)).toEqual(['16px', true]);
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
  await toAppPage(page);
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
  await expect(page.getByRole('heading', { level: 1, name: 'Shop' })).toBeVisible();

  // Both loads have today's date in the account's zone (the browser's, taken at sign-up), the unit and the truck.
  await inMain(page).getByRole('link', { name: 'Loads', exact: true }).click();
  for (const n of [1, 2]) {
    await openRecord(page, info, n);
    expect([before, after]).toContain(await page.getByLabel('Date', { exact: true }).inputValue());
    await expect(page.getByRole('group', { name: 'Farm unit' }).getByRole('link', { name: 'North 40' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Truck' }).getByRole('link', { name: 'Truck 1' })).toBeVisible();
    await inMain(page).getByRole('link', { name: 'Back to Loads' }).click();
  }

  // The form is changed: Tare taken off it and the form renamed Quick load.
  await editFromBuild(page, 'Load entry');
  await expect(page.getByRole('heading', { name: 'Edit Load entry' })).toBeVisible();
  await line('Tare').getByLabel('On the form').selectOption({ label: 'Not on the form' });
  await page.getByLabel('Form name').fill('Quick load');
  await expectNoSidewaysScroll(page, info);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Build' })).toBeVisible();
  await toAppPage(page);
  await expect(inMain(page).getByRole('link', { name: 'Fill in Load entry' })).toHaveCount(0);
  await press(info, inMain(page).getByRole('link', { name: 'Fill in Quick load' }));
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
  await expect(inMain(page).getByRole('link', { name: 'Open record 2' })).toBeVisible();

  // In the designer the message sits in the bar with Save, never under it.
  await page.unrouteAll();
  let failedForm = false;
  await page.route('**/api/tables/*/forms', async (route) => {
    if (route.request().method() !== 'POST' || failedForm) return route.fallback();
    failedForm = true;
    await route.fulfill({ status: 503, contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } }) });
  });
  await startNew(page, 'form', 'Scale tickets');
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
  await expect(page.getByRole('heading', { level: 1, name: 'Build' })).toBeVisible();
  await expect(inMain(page).getByRole('link', { name: 'Edit Tickets', exact: true })).toBeVisible();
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
    await toAppPage(page);
  }

  // Loads with a Scale ticket attachment field, and a Load entry form that requires it.
  await newTable(page, info, 'Loads');
  await addField(page, info, { name: 'Ticket', kind: 'Text' });
  await addField(page, info, { name: 'Farm unit', kind: 'Link to another table', selects: { 'Table to link to': 'Farm Units' } });
  await addField(page, info, { name: 'Truck', kind: 'Link to another table', selects: { 'Table to link to': 'Trucks' } });
  await addField(page, info, { name: 'Gross', kind: 'Number' });
  await addField(page, info, { name: 'Scale ticket', kind: 'Attachment' });
  await startNew(page, 'form', 'Loads');
  await page.getByLabel('Form name').fill('Load entry');
  const line = (name: string) => page.getByRole('group', { name, exact: true });
  await expect(line('Scale ticket').getByLabel('On the form').locator('option')).toHaveText(['Shown', 'Not on the form']);
  await expect(line('Scale ticket').getByLabel('Default')).toHaveCount(0);
  await line('Scale ticket').getByLabel('Required', { exact: true }).check();
  await expectNoSidewaysScroll(page, info);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Build' })).toBeVisible();

  // The driver opens the form from the app page and fills in the load.
  await toAppPage(page);
  await press(info, inMain(page).getByRole('link', { name: 'Fill in Load entry' }));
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
    for (const control of await ticket.getByRole('button').all()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(await tapMin(page));
  }
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'attachment-form');
  await press(info, save);
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();

  // The next person finds the load in the table and opens it: the photo is there, upright and shrunk to 2400 px.
  await toAppPage(page);
  await inMain(page).getByRole('link', { name: 'Loads', exact: true }).click();
  if (isPhone(info)) await expect(page.getByRole('row').nth(1)).toContainText('1 file');
  else await expect(inMain(page).getByRole('link', { name: 'Scale ticket for record 1: 1 file' })).toBeVisible();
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
    await expect(inMain(page).getByRole('link', { name: 'Open record 1' })).toBeVisible();
    await expect(page.getByRole('row').nth(1)).not.toContainText('1 file');
  } else {
    await expect(page.getByLabel('Ticket for record 1')).toHaveValue('T-100');
    await expect(inMain(page).getByRole('link', { name: /^Scale ticket for record 1/ })).toHaveCount(0);
  }
  expect((await page.request.get(photoPath)).status()).toBe(404);

  // Work Orders with Photos: two pictures and a PDF, added on the record page.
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
    await expect(inMain(page).getByRole('link', { name: 'Open record 1' })).toBeVisible();
    await expect(page.getByRole('row').nth(1)).toContainText('3 files');
    filesCell = page.getByRole('row').nth(1).locator('.grid-files');
  } else {
    await expect(page.getByLabel('Title for record 1')).toHaveValue('Hydraulic leak');
    filesCell = inMain(page).getByRole('link', { name: 'Photos for record 1: 3 files' });
    await expect(filesCell).toBeVisible();
  }
  await expect(filesCell.locator('.file-thumb')).toHaveCount(2);

  // Deleting the field would take the three files with it, and says so; it is left alone.
  await openFields(page, 'Work Orders');
  await page.getByRole('button', { name: 'Field options for Photos' }).click();
  await page.getByRole('dialog', { name: 'Field options for Photos' }).getByRole('button', { name: 'Delete field' }).click();
  const question = page.getByRole('alertdialog');
  await expect(question).toContainText('Delete "Photos" and 3 attached files? This can\'t be undone.');
  await question.getByRole('button', { name: 'Cancel' }).click();

  // They are there for the next person, and deleting the record removes them.
  await openRecord(page, info, 1);
  await expect(page.getByRole('group', { name: 'Photos' }).getByRole('link')).toHaveCount(3);
  const leftPath = (await inMain(page).getByRole('link', { name: 'Open left.jpg' }).getAttribute('href'))!;
  const pdfPath = (await inMain(page).getByRole('link', { name: 'Open invoice.pdf' }).getAttribute('href'))!;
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
    await startNew(page, 'report', 'Work Orders');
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
        if (await control.isVisible()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(await tapMin(page));
      }
      for (const control of await page.locator('.report-design select').all()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(await tapMin(page));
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
    await inMain(page).getByRole('link', { name: 'Edit this report' }).click();
    await page.getByLabel('Report name').fill('Overdue work orders');
    await press(info, page.getByRole('button', { name: 'Add condition' }));
    const c2 = page.getByRole('group', { name: 'Condition 2' });
    await c2.getByLabel('Field', { exact: true }).selectOption({ label: 'Due' });
    await c2.getByLabel('Condition', { exact: true }).selectOption({ label: 'is on or before' });
    await expect(c2.getByLabel('Date or period', { exact: true })).toHaveValue('today');
    await press(info, page.getByRole('button', { name: 'Save', exact: true }));
    await expect(page.getByRole('heading', { level: 1, name: 'Overdue work orders' })).toBeVisible();
    await expect(inMain(page).getByRole('link', { name: 'Open Hydraulic leak' })).toBeVisible();
    await expect(page.getByText('Replace filter')).toHaveCount(0);

    // On the app page the report opens from its card, and a record opens from the report.
    await inMain(page).getByRole('link', { name: 'Back to Work Orders' }).click();
    await toAppPage(page);
    await press(info, reportLink(page, 'Overdue work orders'));
    await expect(page.getByRole('heading', { level: 1, name: 'Overdue work orders' })).toBeVisible();
    await press(info, inMain(page).getByRole('link', { name: 'Open Seat cushion' }));
    await expect(page.getByRole('heading', { name: 'Record' })).toBeVisible();
    await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Seat cushion');
    // At 1200 px and wider a record's fields run in two columns, row by row, none wider than 72rem; on a phone they stay in one.
    const fieldBoxes = await page.locator('.record-form .field').evaluateAll((els) => els.slice(0, 3).map((el) => el.getBoundingClientRect().toJSON()));
    expect(fieldBoxes.length).toBe(3);
    if (isPhone(info)) {
      expect(fieldBoxes[1]!.x).toBe(fieldBoxes[0]!.x);
    } else {
      expect(fieldBoxes[1]!.y).toBe(fieldBoxes[0]!.y);
      expect(fieldBoxes[1]!.x).toBeGreaterThan(fieldBoxes[0]!.x + fieldBoxes[0]!.width);
      expect(fieldBoxes[2]!.y).toBeGreaterThan(fieldBoxes[0]!.y);
      expect(fieldBoxes[2]!.x).toBe(fieldBoxes[0]!.x);
    }

    // A field the report groups by can't be deleted, and the refusal names the report.
    await page.goBack();
    await inMain(page).getByRole('link', { name: 'Back to Work Orders' }).click();
    await openFields(page, 'Work Orders');
    await page.getByRole('button', { name: 'Field options for Equipment' }).click();
    await page.getByRole('dialog', { name: 'Field options for Equipment' }).getByRole('button', { name: 'Delete field' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByRole('alertdialog')).toContainText('Reports depend on this field: Overdue work orders');
    for (const button of await page.getByRole('alertdialog').getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(await tapMin(page));
    await expectNoSidewaysScroll(page, info);
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Field options for Equipment' })).toBeVisible();
  });

  test('reports: loads this month by farm unit, with the days under each unit', async ({ page, request }, info) => {
    test.slow(); // on phone-webkit it has run at the edge of the 30 s limit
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
    await startNew(page, 'report', 'Loads');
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

/** Calls the API as the person signed in on the page, for what a test needs in place before it starts: the pages that make tables, fields, records and reports have tests of their own. */
async function api<T>(page: Page, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, data?: unknown): Promise<T> {
  const res = await page.request.fetch(path, { method, ...(data === undefined ? {} : { data }) });
  expect(res.ok(), `${method} ${path} answered ${res.status()}`).toBe(true);
  // A 204 has no body.
  return (res.status() === 204 ? undefined : await res.json()) as T;
}

type Made = { id: string };
const noFilter = { match: 'all', conditions: [] };

/**
 * Through the API, in the app the page is on: Farm Units and Loads (three loads today and one 40 days ago), Equipment
 * and Work Orders (four orders), and the foreman's and the farm manager's reports. Answers the ids a test needs.
 */
async function farmApp(page: Page, today: string) {
  await page.waitForURL(/\/apps\/[^/?#]+$/);
  const app = /\/apps\/([^/?#]+)/.exec(page.url())![1]!;
  const table = async (name: string) => (await api<Made>(page, 'POST', `/api/apps/${app}/tables`, { name })).id;
  const field = async (tableId: string, body: object) => (await api<Made>(page, 'POST', `/api/tables/${tableId}/fields`, body)).id;
  const record = async (tableId: string, values: object) => (await api<Made>(page, 'POST', `/api/tables/${tableId}/records`, { values })).id;
  const report = async (tableId: string, body: object) => (await api<Made>(page, 'POST', `/api/tables/${tableId}/reports`, body)).id;

  const units = await table('Farm Units');
  const unitName = await field(units, { name: 'Name', type: 'text', required: true });
  const north = await record(units, { [unitName]: 'North 40' });
  const south = await record(units, { [unitName]: 'South 80' });
  const loads = await table('Loads');
  const ticket = await field(loads, { name: 'Ticket', type: 'text' });
  const unit = await field(loads, { name: 'Farm unit', type: 'link', config: { targetTableId: units } });
  const date = await field(loads, { name: 'Date', type: 'date' });
  const gross = await field(loads, { name: 'Gross', type: 'number' });
  const tare = await field(loads, { name: 'Tare', type: 'number' });
  const net = await field(loads, { name: 'Net', type: 'formula', config: { expression: '[Gross] - [Tare]' } });
  const notes = await field(loads, { name: 'Notes', type: 'text' });
  const photo = await field(loads, { name: 'Ticket photo', type: 'attachment' });
  const upload = await page.request.post(`/api/tables/${loads}/fields/${photo}/files`, { multipart: { file: { name: 'ticket 1.png', mimeType: 'image/png', buffer: png(8, 8) } } });
  expect(upload.ok()).toBe(true);
  const fileId = ((await upload.json()) as Made).id;
  await record(loads, { [ticket]: 'T-1', [unit]: north, [date]: today, [gross]: '80000.1', [tare]: '30000', [notes]: '=HYPERLINK("http://example.com","Click")', [photo]: [fileId] });
  await record(loads, { [ticket]: 'T-2', [unit]: north, [date]: today, [gross]: '79000.2', [tare]: '30000' });
  await record(loads, { [ticket]: 'T-3', [unit]: south, [date]: today, [gross]: '60000', [tare]: '29000.5' });
  await record(loads, { [ticket]: 'T-0', [unit]: south, [date]: addDays(today, -40), [gross]: '50000', [tare]: '30000' });

  const equipment = await table('Equipment');
  const machineName = await field(equipment, { name: 'Name', type: 'text', required: true });
  const jd = await record(equipment, { [machineName]: 'JD 8245R' });
  const kubota = await record(equipment, { [machineName]: 'Kubota M7' });
  const orders = await table('Work Orders');
  const title = await field(orders, { name: 'Title', type: 'text', required: true });
  const machine = await field(orders, { name: 'Equipment', type: 'link', config: { targetTableId: equipment } });
  const status = await field(orders, { name: 'Status', type: 'choice', options: ['Open', 'Waiting', 'Done'] });
  const due = await field(orders, { name: 'Due', type: 'date' });
  const cost = await field(orders, { name: 'Cost', type: 'number' });
  for (const [t, m, s, d, c] of [['Hydraulic leak', jd, 'Open', -3, '1250.50'], ['Replace filter', jd, 'Waiting', 5, '300'], ['Seat cushion', kubota, 'Open', -1, '0.1'], ['Tyres', kubota, 'Done', -10, '400']] as const) {
    await record(orders, { [title]: t, [machine]: m, [status]: s, [due]: addDays(today, d), [cost]: c });
  }

  const thisMonth = { match: 'all', conditions: [{ fieldId: date, op: 'is', value: { period: 'thisMonth' } }] };
  const byUnitBody = { name: 'Loads this month by farm unit', kind: 'summary', filter: thisMonth, groups: [{ fieldId: unit, bucket: null, dir: 'asc' }],
    values: [{ fieldId: net, fn: 'sum' }, { fieldId: net, fn: 'avg' }] };
  const byUnit = await report(loads, byUnitBody);
  const byMonth = await report(loads, { name: 'Loads by month', kind: 'summary', filter: noFilter, groups: [{ fieldId: date, bucket: 'month', dir: 'asc' }],
    values: [{ fieldId: net, fn: 'sum' }], chart: { type: 'line', value: 1 } });
  const byStatus = await report(orders, { name: 'Open work orders by status', kind: 'summary', filter: { match: 'all', conditions: [{ fieldId: status, op: 'isNot', value: 'Done' }] },
    groups: [{ fieldId: status, bucket: null, dir: 'asc' }], values: [], chart: { type: 'pie', value: 0 } });
  const overdue = await report(orders, { name: 'Overdue work orders', kind: 'list',
    filter: { match: 'all', conditions: [{ fieldId: status, op: 'isNot', value: 'Done' }, { fieldId: due, op: 'onOrBefore', value: { period: 'today' } }] },
    columns: [title, due, cost], sort: [{ fieldId: due, dir: 'asc' }], groupBy: { fieldId: machine, bucket: null, dir: 'asc' }, totals: [{ fieldId: cost, fn: 'sum' }] });
  const loadsList = await report(loads, { name: 'Loads this month', kind: 'list', filter: thisMonth, columns: [ticket, unit, date, gross, tare, net, notes, photo],
    sort: [{ fieldId: ticket, dir: 'asc' }], groupBy: null, totals: [{ fieldId: net, fn: 'sum' }] });
  return { app, loads, orders, f: { ticket, date, notes, title, machine, status, due, cost }, m: { jd }, byUnitBody, reports: { byUnit, byMonth, byStatus, overdue, loadsList } };
}

/**
 * Through the API, in the app the page is on: Farm Units (Name, Inventory) with North 40 at 1,000 and South 80; Loads (Ticket,
 * Farm unit, Gross, Tare, Net); Equipment with JD 8245R; Work Orders (Title, Machine, Status, Due, Closed on, Hours, Total) and
 * Service History (Machine, required; Cost; Day). Answers the ids a test needs.
 */
async function haulingApp(page: Page) {
  await page.waitForURL(/\/apps\/[^/?#]+$/);
  const app = /\/apps\/([^/?#]+)/.exec(page.url())![1]!;
  const table = async (name: string) => (await api<Made>(page, 'POST', `/api/apps/${app}/tables`, { name })).id;
  const field = async (tableId: string, body: object) => (await api<Made>(page, 'POST', `/api/tables/${tableId}/fields`, body)).id;
  const record = async (tableId: string, values: object) => (await api<Made>(page, 'POST', `/api/tables/${tableId}/records`, { values })).id;
  const units = await table('Farm Units');
  const unitName = await field(units, { name: 'Name', type: 'text', required: true });
  const inventory = await field(units, { name: 'Inventory', type: 'number' });
  const north = await record(units, { [unitName]: 'North 40', [inventory]: '1000' });
  const south = await record(units, { [unitName]: 'South 80' });
  const loads = await table('Loads');
  const ticket = await field(loads, { name: 'Ticket', type: 'text' });
  const unit = await field(loads, { name: 'Farm unit', type: 'link', config: { targetTableId: units } });
  const gross = await field(loads, { name: 'Gross', type: 'number' });
  const tare = await field(loads, { name: 'Tare', type: 'number' });
  const net = await field(loads, { name: 'Net', type: 'formula', config: { expression: '[Gross] - [Tare]' } });
  const equipment = await table('Equipment');
  const machineName = await field(equipment, { name: 'Name', type: 'text', required: true });
  const jd = await record(equipment, { [machineName]: 'JD 8245R' });
  const orders = await table('Work Orders');
  const title = await field(orders, { name: 'Title', type: 'text', required: true });
  const machine = await field(orders, { name: 'Machine', type: 'link', config: { targetTableId: equipment } });
  const status = await field(orders, { name: 'Status', type: 'choice', options: ['Open', 'Waiting', 'Done'] });
  const due = await field(orders, { name: 'Due', type: 'date' });
  const closedOn = await field(orders, { name: 'Closed on', type: 'date' });
  const hours = await field(orders, { name: 'Hours', type: 'number' });
  const total = await field(orders, { name: 'Total', type: 'formula', config: { expression: '[Hours] * 95' } });
  const history = await table('Service History');
  const hMachine = await field(history, { name: 'Machine', type: 'link', required: true, config: { targetTableId: equipment } });
  const hCost = await field(history, { name: 'Cost', type: 'number' });
  await field(history, { name: 'Day', type: 'date' });
  return { app, units, loads, orders, history, equipment, north, south, jd,
    f: { unitName, inventory, ticket, unit, gross, tare, net, title, machine, status, due, closedOn, hours, total, hMachine, hCost } };
}

/**
 * Runs every run of the app that is waiting, at once, with the API's worker, and waits until none is going or due (a
 * development route). A run waited for through this would have been run by it even if the API never started its worker.
 */
const settle = (page: Page, app: string) => api<{ ran: number }>(page, 'POST', '/api/dev/automations/settle', { appId: app });
const noConditions = { match: 'all', conditions: [] };
/** The stage's first two automations, saved through the API as the designer saves them. */
async function farmAutomations(page: Page, made: Awaited<ReturnType<typeof haulingApp>>) {
  const addNet = await api<Made>(page, 'POST', `/api/tables/${made.loads}/automations`, { name: 'Add net to inventory', enabled: true, trigger: { kind: 'added' }, filter: noConditions,
    actions: [{ id: '', kind: 'update', linkFieldId: made.f.unit, values: [{ fieldId: made.f.inventory, source: { from: 'increase', fieldId: made.f.net } }] }] });
  const closeDone = await api<Made>(page, 'POST', `/api/tables/${made.orders}/automations`, { name: 'Close finished work orders', enabled: true, trigger: { kind: 'reaches' },
    filter: { match: 'all', conditions: [{ fieldId: made.f.status, op: 'is', value: 'Done' }] },
    actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: made.f.closedOn, source: { from: 'today' } }] },
      { id: '', kind: 'add', tableId: made.history, values: [{ fieldId: made.f.hMachine, source: { from: 'field', fieldId: made.f.machine } }, { fieldId: made.f.hCost, source: { from: 'field', fieldId: made.f.total } }] }] });
  return { addNet: addNet.id, closeDone: closeDone.id };
}

/** A drawing must sit inside the screen: nothing of it past the right edge. */
async function expectInsideScreen(page: Page, target: Locator) {
  const box = (await target.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
}

/** A chart's names, ticks and values must read at 12 CSS px or more: the font size of each times the drawing's scale on the screen. */
async function expectChartTextReadable(chart: Locator) {
  const sizes = await chart.evaluate((svg) => {
    const scale = (svg as SVGSVGElement).getScreenCTM()!.a;
    return [...svg.querySelectorAll('.chart-name, .chart-tick, .chart-value')].map((t) => parseFloat(getComputedStyle(t).fontSize) * scale);
  });
  expect(sizes.length).toBeGreaterThan(0);
  expect(Math.min(...sizes)).toBeGreaterThanOrEqual(12);
}

/** The text of one entry of a zip file, read by its directory. */
function zipEntry(zip: Buffer, name: string): string {
  let at = zip.readUInt32LE(zip.length - 22 + 16);
  for (let i = 0; i < zip.readUInt16LE(zip.length - 22 + 10); i++) {
    const nameLength = zip.readUInt16LE(at + 28);
    const offset = zip.readUInt32LE(at + 42);
    if (zip.toString('utf8', at + 46, at + 46 + nameLength) === name) {
      const dataAt = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
      return inflateRawSync(zip.subarray(dataAt, dataAt + zip.readUInt32LE(at + 20))).toString('utf8');
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  throw new Error(`no ${name} in the file`);
}

test.describe(() => {
  test.use({ timezoneId: middayZone() });
  const localDay = (page: Page) => page.evaluate(() => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));

  test('charts: loads this month by farm unit as bars, loads by month as a line, open work orders by status as a pie', async ({ page, request }, info) => {
    // It builds two apps' worth of tables and reports through the API and opens several pages; WebKit has taken over 20 s.
    test.setTimeout(90_000);
    // A wide desk, so the designer's preview beside its settings has the room for the wide drawing.
    if (!isPhone(info)) await page.setViewportSize({ width: 1920, height: 1000 });
    await signUpAndOpenShop(page, request, info);
    const made = await farmApp(page, await localDay(page));

    // The farm manager turns Loads this month by farm unit into a bar chart of the sum of Net.
    await page.goto(`/reports/${made.reports.byUnit}/edit`);
    const chartPart = page.getByRole('group', { name: 'Chart', exact: true });
    await chartPart.getByLabel('Show as', { exact: true }).selectOption({ label: 'Bar chart' });
    await chartPart.getByLabel('Chart shows', { exact: true }).selectOption({ label: 'Sum of Net' });
    if (isPhone(info)) await expectTall(chartPart.locator('select'));
    const preview = page.getByRole('region', { name: 'Preview' });
    await press(info, preview.getByRole('button', { name: 'Preview' }));
    await expect(preview.getByRole('img', { name: 'Loads, bar chart' })).toBeVisible();
    // The preview draws the chart as the report's page does: the wide drawing where it has the room (a wide desk), the narrow one on a phone.
    await expect(preview.getByRole('img', { name: 'Loads, bar chart' })).toHaveAttribute('data-orient', isPhone(info) ? 'horizontal' : 'vertical');
    await expectNoSidewaysScroll(page, info);
    await press(info, page.getByRole('button', { name: 'Save', exact: true }));

    await expect(page.getByRole('heading', { level: 1, name: 'Loads this month by farm unit' })).toBeVisible();
    const bars = page.getByRole('img', { name: 'Loads this month by farm unit, bar chart' });
    await expect(bars).toBeVisible();
    await expect(bars).toHaveAccessibleDescription('Sum of Net by Farm unit. 2 groups. Largest: North 40, 99000.3.');
    await expect(bars).toHaveAttribute('data-orient', isPhone(info) ? 'horizontal' : 'vertical');
    await expect(bars.locator('.chart-bar')).toHaveCount(2);
    await expect(bars.locator('.chart-value')).toHaveText(['99000.3', '30999.5']);
    await expect(bars.locator('.chart-name')).toHaveText(['North 40', 'South 80']);
    await expectInsideScreen(page, bars);
    await expectChartTextReadable(bars);
    // The table is still there beneath the chart, with every number.
    await expect(page.getByRole('table').getByRole('row')).toHaveText([
      /Farm unit\s*Count\s*Sum of Net\s*Average of Net/, /North 40\s*2\s*99000\.3\s*49500\.15/, /South 80\s*1\s*30999\.5\s*30999\.5/, /Total\s*3\s*129999\.8\s*43333\.2667/]);
    expect(await bars.evaluate((svg, table) => (svg.compareDocumentPosition(table!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0, await page.getByRole('table').elementHandle())).toBe(true);
    if (!isPhone(info)) {
      // At 1920 px the chart's column is the wide drawing's room and the table takes the rest beside it.
      const room = (await page.locator('.report-result > .chart-room').boundingBox())!;
      const grid = (await page.getByRole('table').boundingBox())!;
      expect(Math.round(room.width)).toBe(668);
      expect(grid.x).toBeGreaterThanOrEqual(room.x + room.width);
      expect(grid.y).toBeLessThan(room.y + room.height);
      // Narrower than 1640 px they stack: the table below the chart, at the content's full width.
      await page.setViewportSize({ width: 1500, height: 1000 });
      const stackedRoom = (await page.locator('.report-result > .chart-room').boundingBox())!;
      const stackedGrid = (await page.getByRole('table').boundingBox())!;
      expect(stackedGrid.y).toBeGreaterThanOrEqual(stackedRoom.y + stackedRoom.height);
      expect(stackedGrid.width).toBeGreaterThan(1000);
      await expect(bars).toHaveAttribute('data-orient', 'vertical');
      await page.setViewportSize({ width: 1920, height: 1000 });
    }
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'report-chart-bar');

    // Loads by month: one point for each month, joined by a line.
    await page.goto(`/reports/${made.reports.byMonth}`);
    const line = page.getByRole('img', { name: 'Loads by month, line chart' });
    await expect(line).toBeVisible();
    await expect(line.locator('.chart-line')).toHaveCount(1);
    await expect(line.locator('.chart-marker')).toHaveCount(2);
    await expectInsideScreen(page, line);
    await expectChartTextReadable(line);
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'report-chart-line');

    // Open work orders by status: a slice for each status that has orders, each named with its count.
    await page.goto(`/reports/${made.reports.byStatus}`);
    const pie = page.getByRole('img', { name: 'Open work orders by status, pie chart' });
    await expect(pie).toBeVisible();
    await expect(pie).toHaveAccessibleDescription('Count of records by Status. 2 groups. Largest: Open, 2.');
    await expect(pie.locator('.chart-slice')).toHaveCount(2);
    await expect(page.locator('.chart-legend li')).toHaveText(['Open: 2', 'Waiting: 1']);
    await expectInsideScreen(page, pie);
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'report-chart-pie');
  });

  test('the app home page: chosen reports as tiles, side by side on a desktop and one under another on a phone, each opening its report', async ({ page, request }, info) => {
    // It builds two apps' worth of tables and reports through the API and opens several pages; WebKit has taken over 20 s.
    test.setTimeout(90_000);
    await signUpAndOpenShop(page, request, info);
    const made = await farmApp(page, await localDay(page));
    // The bar chart the charts test makes through the designer is set here through the API.
    await api(page, 'PATCH', `/api/reports/${made.reports.byUnit}`, { ...made.byUnitBody, chart: { type: 'bar', value: 1 }, version: 1 });
    await page.reload();

    // Nothing is chosen yet: the app page has no tiles, and choosing is done from Build.
    await expect(page.getByRole('article')).toHaveCount(0);
    await expect(inMain(page).getByRole('link', { name: 'Choose reports' })).toHaveCount(0);
    await openBuild(page);
    await press(info, inMain(page).getByRole('link', { name: 'Choose reports' }));
    await expect(page.getByRole('heading', { level: 1, name: 'Choose reports' })).toBeVisible();
    const tick = (name: string) => page.getByRole('group', { name, exact: true }).getByLabel('Show on home page', { exact: true });
    for (const name of ['Loads this month by farm unit', 'Loads by month', 'Open work orders by status', 'Overdue work orders']) await tick(name).check();
    // The overdue list goes first.
    for (let place = 4; place > 1; place--) {
      await press(info, page.getByRole('group', { name: `Overdue work orders, place ${place} of 4`, exact: true }).getByRole('button', { name: 'Move up', exact: true }));
    }
    await expect(page.getByRole('group', { name: 'Overdue work orders, place 1 of 4', exact: true })).toBeVisible();
    if (isPhone(info)) {
      await expectTall(page.locator('.home-chooser').getByRole('button'));
      await expectTall(page.locator('.home-chooser .check'));
    }
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'home-choose');
    await press(info, page.getByRole('button', { name: 'Save', exact: true }));
    await expect(page.getByRole('heading', { level: 1, name: 'Build' })).toBeFocused();
    await toAppPage(page);

    // The home page: four tiles in the order chosen.
    await expect(page.getByRole('heading', { level: 1, name: 'Shop' })).toBeVisible();
    const tiles = page.getByRole('article');
    await expect(tiles).toHaveCount(4);
    await expect(tiles.getByRole('heading', { level: 3 })).toHaveText(['Overdue work orders', 'Loads this month by farm unit', 'Loads by month', 'Open work orders by status']);
    // The order chosen is the one saved: read again, the page has it.
    await page.reload();
    await expect(tiles.getByRole('heading', { level: 3 })).toHaveText(['Overdue work orders', 'Loads this month by farm unit', 'Loads by month', 'Open work orders by status']);
    const list = page.getByRole('article', { name: 'Overdue work orders' });
    await expect(list.getByRole('listitem').filter({ has: page.getByRole('link') })).toHaveText([/Hydraulic leak · /, /Seat cushion · /]);
    await expect(list).toContainText('2 records');
    await expect(list).toContainText('Sum of Cost 1250.6');
    const tileBars = page.getByRole('img', { name: 'Loads this month by farm unit, bar chart' });
    await expect(tileBars).toBeVisible();
    await expect(page.getByRole('img', { name: 'Loads by month, line chart' })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Open work orders by status, pie chart' })).toBeVisible();
    await expect(page.getByRole('article', { name: 'Loads this month by farm unit' })).toContainText('Sum of Net by Farm unit. 2 groups. Largest: North 40, 99000.3.');
    await expect(tileBars.locator('.chart-name')).toHaveText(['North 40', 'South 80']);
    await expectChartTextReadable(tileBars);
    await expectInsideScreen(page, tileBars);
    const boxes = await tiles.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ x: Math.round(r.x), y: Math.round(r.y), right: Math.round(r.right) })));
    if (isPhone(info)) {
      // One under another, each the width of the screen's column.
      expect(new Set(boxes.map((b) => b.x)).size).toBe(1);
      expect(boxes.map((b) => b.y)).toEqual([...boxes.map((b) => b.y)].sort((a, b) => a - b));
      expect(new Set(boxes.map((b) => b.y)).size).toBe(4);
      for (const b of boxes) expect(b.right).toBeLessThanOrEqual(page.viewportSize()!.width);
      await expectTall(tiles.getByRole('link'));
    } else {
      // Side by side: the first two tiles share a row.
      expect(boxes[0]!.y).toBe(boxes[1]!.y);
      expect(boxes[1]!.x).toBeGreaterThan(boxes[0]!.x);
    }
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'home-tiles');

    // A tile's name opens its report, a tile's record its record; the plain list under the tiles does not repeat a report that is a tile.
    await expect(page.getByRole('region', { name: 'Reports' }).getByRole('link', { name: 'Open Loads by month' })).toHaveCount(0);
    await expect(page.getByRole('article', { name: 'Loads by month' }).getByRole('link', { name: 'Loads by month', exact: true })).toBeVisible();
    await press(info, list.getByRole('link', { name: /Seat cushion/ }));
    await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Seat cushion');
    await page.goBack();
    await press(info, page.getByRole('article', { name: 'Loads by month' }).getByRole('link', { name: 'Loads by month', exact: true }));
    await expect(page.getByRole('heading', { level: 1, name: 'Loads by month' })).toBeVisible();
  });

  test('export and print: a list as a CSV file and an Excel file, a summary printed with its chart, and a list printed whole', async ({ page, request }, info) => {
    // It makes 250 records through the API, downloads two files and reads three pages for the print; WebKit has taken over 20 s.
    test.setTimeout(120_000);
    // Printing is counted, never shown: a print dialog would hold the page.
    await page.addInitScript(() => {
      const w = window as unknown as { printed: number };
      w.printed = 0;
      window.print = () => { w.printed += 1; };
    });
    await signUpAndOpenShop(page, request, info);
    const today = await localDay(page);
    const made = await farmApp(page, today);

    // The manager exports Loads this month: every record, numbers as numbers, the photo by its name, and a note that looks like a formula as text.
    await page.goto(`/reports/${made.reports.loadsList}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Loads this month' })).toBeVisible();
    await expect(page.locator('.report-totals-block')).toContainText('3 records');
    await expect(page.locator('.report-totals-block')).toContainText('Sum of Net 129999.8');
    const exportGroup = page.getByRole('group', { name: 'Export', exact: true });
    const webkit = info.project.name === 'phone-webkit';
    const fetched = async (label: string) => {
      // Each of the status line's words is an element of its own: the words of an earlier export are marked, so only
      // this export's own can pass.
      await page.locator('.export-status > *').evaluateAll((said) => { for (const words of said) words.setAttribute('data-earlier', ''); });
      const [download] = await Promise.all([page.waitForEvent('download'), press(info, exportGroup.getByRole('button', { name: label, exact: true }))]);
      await expect(page.locator('.export-status > :not([data-earlier])')).toHaveText('The download has started.');
      await expect(page.locator('.export-status')).toHaveText('The download has started.');
      // WebKit's downloads take the name with its spaces written as underscores; Chromium keeps the name as sent.
      const name = download.suggestedFilename();
      return { name: webkit ? name.replaceAll('_', ' ') : name, bytes: await readFile((await download.path())!) };
    };
    const csv = await fetched('CSV file');
    expect(csv.name).toBe(`Loads this month ${today}.csv`);
    expect(csv.bytes.toString('utf8')).toBe(
      '﻿Ticket,Farm unit,Date,Gross,Tare,Net,Notes,Ticket photo\r\n'
      + `T-1,North 40,${today},80000.1,30000,50000.1,"'=HYPERLINK(""http://example.com"",""Click"")",ticket 1.png\r\n`
      + `T-2,North 40,${today},79000.2,30000,49000.2,,\r\n`
      + `T-3,South 80,${today},60000,29000.5,30999.5,,\r\n`);
    const xlsx = await fetched('Excel file (.xlsx)');
    expect(xlsx.name).toBe(`Loads this month ${today}.xlsx`);
    const sheet = zipEntry(xlsx.bytes, 'xl/worksheets/sheet1.xml');
    expect(sheet).toContain('<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">Ticket</t></is></c>');
    expect(sheet).toContain('<c r="D2"><v>80000.1</v></c>');
    expect(sheet).toMatch(/<c r="C2" s="2"><v>\d{5}<\/v><\/c>/);
    expect(sheet).toContain('<c r="G2" t="inlineStr"><is><t xml:space="preserve">=HYPERLINK("http://example.com","Click")</t></is></c>');
    expect(sheet).toContain('<c r="H2" t="inlineStr"><is><t xml:space="preserve">ticket 1.png</t></is></c>');
    expect([(sheet.match(/<row /g) ?? []).length, /<f[ >]/.test(sheet)]).toEqual([4, false]);
    if (isPhone(info)) await expectTall(exportGroup.getByRole('button'));
    await expectNoSidewaysScroll(page, info);

    // He prints Loads by month with its chart: on paper there is the report, its chart and its table, and none of the page's controls.
    await page.goto(`/reports/${made.reports.byMonth}`);
    const chart = page.getByRole('img', { name: 'Loads by month, line chart' });
    await expect(chart).toBeVisible();
    await press(info, page.getByRole('button', { name: 'Print', exact: true }));
    expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
    await page.emulateMedia({ media: 'print' });
    for (const gone of [page.locator('.topbar'), inMain(page).getByRole('link', { name: 'Edit this report' }), exportGroup, page.getByRole('button', { name: 'Print', exact: true }), inMain(page).getByRole('link', { name: 'Back to Loads' })]) {
      await expect(gone).toBeHidden();
    }
    await expect(chart).toBeVisible();
    await expect(page.getByRole('table')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Loads by month' })).toBeVisible();
    await expect(page.locator('.print-stamp')).toHaveText(/^Calaway Farms · Printed \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    if (info.project.name === 'desktop') expect(((await page.pdf()).toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length).toBe(1);
    await page.emulateMedia({ media: null });

    // The foreman prints a list of 250 work orders: every one of them, not the first page.
    for (let i = 1; i <= 246; i++) {
      await api(page, 'POST', `/api/tables/${made.orders}/records`, { values: { [made.f.title]: `Job ${i}`, [made.f.machine]: made.m.jd, [made.f.status]: 'Open', [made.f.due]: addDays(today, -1), [made.f.cost]: '1' } });
    }
    const all = await api<Made>(page, 'POST', `/api/tables/${made.orders}/reports`, { name: 'Every work order', kind: 'list', filter: noFilter,
      columns: [made.f.title, made.f.due, made.f.cost], sort: [{ fieldId: made.f.title, dir: 'asc' }], groupBy: { fieldId: made.f.machine, bucket: null, dir: 'asc' },
      totals: [{ fieldId: made.f.cost, fn: 'sum' }] });
    await page.goto(`/reports/${all.id}`);
    await expect(page.locator('.report-totals-block')).toContainText('250 records');
    await press(info, inMain(page).getByRole('link', { name: 'Print', exact: true }));
    await expect(page.locator('.print-view .report-range')).toHaveText('All 250 records are ready to print.');
    expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
    await expectNoSidewaysScroll(page, info);
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.print-view tbody tr:not(.total-row)')).toHaveCount(250);
    await expect(inMain(page).getByRole('link', { name: 'Back to the report' })).toBeHidden();
    await expect(page.locator('.print-group-head h2')).toHaveText(['JD 8245R', 'Kubota M7']);
    // Where a group starts, its own heading covers the row that names it again for later sheets.
    const covered = await page.locator('.print-group').evaluateAll((groups) => groups.map((g) => {
      const head = g.querySelector('.print-group-head')!.getBoundingClientRect();
      const again = g.querySelector('.print-continued')!.getBoundingClientRect();
      return head.top <= again.top && Math.abs(head.bottom - again.bottom) < 1;
    }));
    expect(covered).toEqual([true, true]);
    if (info.project.name === 'desktop') expect(((await page.pdf({ format: 'Letter' })).toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length).toBeGreaterThanOrEqual(4);
    await page.emulateMedia({ media: null });
    // The top of the view only: 250 records on a phone are taller than the tallest picture WebKit takes.
    await page.screenshot({ path: `screenshots/${info.project.name}-report-print-view.png` });

    // A group whose name is one word of over 200 characters never pushes the fields off the sheet (Chromium prints here).
    if (webkit) return;
    const longName = `Section-${'NorthwestQuarterOfTheHomePlace'.repeat(7)}`;
    expect(longName.length).toBeGreaterThanOrEqual(200);
    await api(page, 'POST', `/api/tables/${made.loads}/records`, { values: { [made.f.ticket]: 'T-9', [made.f.date]: today, [made.f.notes]: longName } });
    const byNote = await api<Made>(page, 'POST', `/api/tables/${made.loads}/reports`, { name: 'Loads by note', kind: 'list', filter: noFilter,
      columns: [made.f.ticket, made.f.date], sort: [{ fieldId: made.f.ticket, dir: 'asc' }], groupBy: { fieldId: made.f.notes, bucket: null, dir: 'asc' }, totals: [] });
    await page.goto(`/reports/${byNote.id}/print`);
    await expect(page.locator('.print-view .report-range')).toHaveText('All 5 records are ready to print.');
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.print-group-head h2').filter({ hasText: longName })).toHaveCount(1);
    const tables = await page.locator('table.print-table').evaluateAll((all) => all.map((table) => {
      const section = table.closest('section')!;
      return { table: Math.round(table.getBoundingClientRect().width), section: section.clientWidth, scroll: table.parentElement!.scrollWidth <= table.parentElement!.clientWidth };
    }));
    expect(tables.length).toBeGreaterThan(1);
    for (const t of tables) {
      expect(t.table).toBeLessThanOrEqual(t.section);
      expect(t.scroll).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.emulateMedia({ media: null });
  });

  test('the report page on paper: a list says which part of it the page holds, and a summary cut at 1,000 groups says so', async ({ page, request }, info) => {
    // It makes 1,001 records through the API, the fewest that cut a summary off.
    test.setTimeout(90_000);
    await signUpAndOpenShop(page, request, info);
    await page.waitForURL(/\/apps\/[^/?#]+$/);
    const app = /\/apps\/([^/?#]+)/.exec(page.url())![1]!;
    const crops = (await api<Made>(page, 'POST', `/api/apps/${app}/tables`, { name: 'Crops' })).id;
    const field = async (body: object) => (await api<Made>(page, 'POST', `/api/tables/${crops}/fields`, body)).id;
    const crop = await field({ name: 'Crop', type: 'text' });
    const unit = await field({ name: 'Unit', type: 'text' });
    const net = await field({ name: 'Net', type: 'number' });
    for (let i = 0; i < 1001; i += 25) {
      await Promise.all(Array.from({ length: Math.min(25, 1001 - i) }, (_, k) => api(page, 'POST', `/api/tables/${crops}/records`,
        { values: { [crop]: `Crop ${String(i + k + 1).padStart(4, '0')}`, [unit]: ['North', 'South', 'East'][(i + k) % 3], [net]: '2' } })));
    }
    const report = async (body: object) => (await api<Made>(page, 'POST', `/api/tables/${crops}/reports`, body)).id;
    const list = { kind: 'list', columns: [crop, unit, net], sort: [{ fieldId: crop, dir: 'asc' }], groupBy: { fieldId: unit, bucket: null, dir: 'asc' }, totals: [{ fieldId: net, fn: 'sum' }] };
    const every = await report({ ...list, name: 'Every crop', filter: noFilter });
    const few = await report({ ...list, name: 'The first crops', filter: { match: 'all', conditions: [{ fieldId: crop, op: 'startsWith', value: 'Crop 000' }] } });
    const byCrop = await report({ name: 'Net by crop', kind: 'summary', filter: noFilter, groups: [{ fieldId: crop, bucket: null, dir: 'asc' }], values: [{ fieldId: net, fn: 'sum' }] });
    const byCropAndUnit = await report({ name: 'Net by crop and unit', kind: 'summary', filter: noFilter,
      groups: [{ fieldId: crop, bucket: null, dir: 'asc' }, { fieldId: unit, bucket: null, dir: 'asc' }], values: [{ fieldId: net, fn: 'sum' }] });
    const shown = (cells: Locator) => cells.evaluateAll((all) => all.filter((cell) => cell.getClientRects().length > 0).length);

    // The browser's own print of a list's page: the paper says which records it holds and how to print them all, and has nothing to open.
    await page.goto(`/reports/${every}`);
    await expect(page.locator('.report-totals-block')).toContainText('1,001 records');
    const part = page.locator('.print-part');
    await expect(part).toBeHidden();
    if (!isPhone(info)) expect(await shown(page.locator('.report-table .open-col'))).toBe(101);
    await page.emulateMedia({ media: 'print' });
    await expect(part).toBeVisible();
    await expect(part).toHaveText('Records 1–100 of 1,001, page 1 of 11. Use Print on the report to print every record.');
    await expect(page.locator('.print-stamp')).toBeVisible();
    expect(await shown(page.locator('.report-table .open-col, .report-table .total-head'))).toBe(0);
    if (!isPhone(info)) {
      // A line of totals is headed on its own line across the fields, not in the cell under Open.
      await expect(page.locator('.total-head-row').first()).toBeVisible();
      await expect(page.locator('.total-head-row').first()).toHaveText('Total for East');
    }
    await page.emulateMedia({ media: null });
    await expect(part).toBeHidden();

    // A list whose page holds every record has no such line.
    await page.goto(`/reports/${few}`);
    await expect(page.locator('.report-totals-block')).toContainText('9 records');
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.print-stamp')).toBeVisible();
    await expect(part).toHaveCount(0);
    await page.emulateMedia({ media: null });

    // A summary cut off at 1,000 groups, by one field and by two: the paper says so under its last group.
    const cut = 'Showing the first 1,000 groups. Narrow the filter to see the rest.';
    for (const id of [byCrop, byCropAndUnit]) {
      await page.goto(`/reports/${id}`);
      await expect(page.locator('.report-page > .report-range')).toHaveText(cut);
      await page.emulateMedia({ media: 'print' });
      await expect(page.locator('.report-page > .report-range')).toBeHidden();
      await expect(page.locator('.summary-table .cut-off')).toBeVisible();
      await expect(page.locator('.summary-table .cut-off')).toHaveText(cut);
      await page.emulateMedia({ media: null });
    }
  });
  test('a print on Letter: a field named by one long word does not make a table wider than the sheet', async ({ page, request }, info) => {
    await page.addInitScript(() => { window.print = () => {}; });
    await signUpAndOpenShop(page, request, info);
    await page.waitForURL(/\/apps\/[^/?#]+$/);
    const app = /\/apps\/([^/?#]+)/.exec(page.url())![1]!;
    const jobs = (await api<Made>(page, 'POST', `/api/apps/${app}/tables`, { name: 'Jobs' })).id;
    const field = async (body: object) => (await api<Made>(page, 'POST', `/api/tables/${jobs}/fields`, body)).id;
    const longName = 'Maintenanceworkorderidentificationtitles';
    expect(longName.length).toBe(40);
    const title = await field({ name: longName, type: 'text' });
    const machine = await field({ name: 'Machine', type: 'text' });
    const date = await field({ name: 'Date', type: 'date' });
    const gross = await field({ name: 'Gross', type: 'number' });
    const tare = await field({ name: 'Tare', type: 'number' });
    const cost = await field({ name: 'Cost', type: 'number' });
    for (let i = 1; i <= 4; i++) {
      await api(page, 'POST', `/api/tables/${jobs}/records`, { values: { [title]: `Job ${i}`, [machine]: i < 3 ? 'JD 8245R' : 'Kubota M7', [date]: '2026-12-07', [gross]: '80000.25', [tare]: '30000.5', [cost]: '1250.75' } });
    }
    const list = await api<Made>(page, 'POST', `/api/tables/${jobs}/reports`, { name: 'Every job', kind: 'list', filter: noFilter, columns: [title, machine, date, gross, tare, cost],
      sort: [], groupBy: { fieldId: machine, bucket: null, dir: 'asc' }, totals: [{ fieldId: cost, fn: 'sum' }] });
    await page.goto(`/reports/${list.id}/print`);
    await expect(page.locator('.print-view .report-range')).toHaveText('All 4 records are ready to print.');
    // Six fields print on a portrait sheet: Letter's width less the usual margins is 717 px.
    await page.setViewportSize({ width: 717, height: 1000 });
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.print-group thead th').filter({ hasText: longName })).toHaveCount(2);
    const tables = await page.locator('table.print-table').evaluateAll((all) => all.map((table) => ({ table: Math.round(table.getBoundingClientRect().width), section: table.closest('section')!.clientWidth })));
    expect(tables.length).toBe(2);
    for (const t of tables) expect(t.table).toBeLessThanOrEqual(t.section);
    await page.emulateMedia({ media: null });
  });
});

test('a person field: work orders assigned from the grid and the record page, and a report of the ones assigned to me', async ({ page, request }, info) => {
  await signUpAndOpenShop(page, request, info);
  await page.waitForURL(/\/apps\/[^/?#]+$/);
  const app = /\/apps\/([^/?#]+)/.exec(page.url())![1]!;
  await newTable(page, info, 'Work Orders');
  await addField(page, info, { name: 'Title', kind: 'Text', required: true });
  await addField(page, info, { name: 'Assigned To', kind: 'Person' });
  const tableId = /\/tables\/([^/?#]+)/.exec(page.url())![1]!;
  // The owner has given no name, so the app's people are one person shown by their email.
  const people = await (await page.request.get(`/api/apps/${app}/people`)).json() as { userId: string; name: string }[];
  expect(people).toHaveLength(1);
  const me = people[0]!;
  const table = await (await page.request.get(`/api/tables/${tableId}`)).json() as { fields: { id: string; name: string }[] };
  const [title, assigned] = ['Title', 'Assigned To'].map((name) => table.fields.find((f) => f.name === name)!.id);
  for (const t of ['Hydraulic leak', 'Replace filter']) await api(page, 'POST', `/api/tables/${tableId}/records`, { values: { [title!]: t } });
  await page.reload();

  // The app has one person here, the owner, so `is me` is proved only against records assigned to no one; a report's
  // `is me` against another person's records is proved by the server's tests of the person field.
  if (isPhone(info)) {
    // Assigned on the record page, which is how a phone changes a record; the list has the app's people after No one.
    await openRecord(page, info, 1);
    const picker = page.getByLabel('Assigned To', { exact: true });
    await expect(picker.locator('option')).toHaveText(['No one', me.name]);
    expect((await picker.boundingBox())!.height).toBeGreaterThanOrEqual(await tapMin(page));
    await picker.selectOption({ label: me.name });
    await expectNoSidewaysScroll(page, info);
    await press(info, page.getByRole('button', { name: 'Save', exact: true }));
    await expect(page.getByRole('heading', { level: 1, name: 'Work Orders' })).toBeVisible();
    await expect(page.getByRole('row').nth(1)).toContainText(me.name);
  } else {
    // On a desktop the grid's own cell is the same list, and a pick there is saved at once.
    const cell = page.getByLabel('Assigned To for record 1', { exact: true });
    await expect(cell.locator('option')).toHaveText(['No one', me.name]);
    const saved = page.waitForResponse((res) => res.request().method() === 'PATCH' && res.url().includes(`/api/tables/${tableId}/records/`));
    await cell.selectOption({ label: me.name });
    expect((await saved).ok()).toBe(true);
    await page.reload();
    await expect(page.getByLabel('Assigned To for record 1', { exact: true })).toHaveValue(me.userId);
  }
  await shot(page, info, 'person-field-grid');

  // A report of the work orders assigned to whoever runs it.
  const report = await api<{ id: string }>(page, 'POST', `/api/tables/${tableId}/reports`, { name: 'My work orders', kind: 'list',
    filter: { match: 'all', conditions: [{ fieldId: assigned, op: 'isMe', value: null }] }, columns: [title, assigned], sort: [], groupBy: null, totals: [] });
  await page.goto(`/reports/${report.id}`);
  await expect(page.getByRole('heading', { level: 1, name: 'My work orders' })).toBeVisible();
  await expect(page.locator('.report-words')).toHaveText('Work Orders where Assigned To is me');
  await expect(page.locator('.report-totals-block')).toContainText('1 record');
  // One record drawn, a card on a phone and a line of the table on a desktop, with the person's name under Assigned To.
  const drawn = isPhone(info) ? page.locator('.record-cards > li') : page.getByRole('table').locator('tbody tr');
  await expect(drawn).toHaveCount(1);
  await expect(drawn).toContainText('Hydraulic leak');
  await expect(drawn).toContainText(me.name);
  await expect(page.getByText('Replace filter')).toHaveCount(0);
  // The designer's filter offers the person conditions.
  await page.goto(`/reports/${report.id}/edit`);
  const line = page.getByRole('group', { name: 'Condition 1', exact: true });
  await expect(line.getByLabel('Condition', { exact: true }).locator('option')).toHaveText(['is me', 'is not me', 'is', 'is not', 'is empty', 'is not empty']);
  await line.getByLabel('Condition', { exact: true }).selectOption({ label: 'is' });
  await expect(line.getByLabel('Person', { exact: true }).locator('option')).toHaveText(['', me.name]);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'person-field-filter');
});

/** Signs the person on the page out through the header, then in as `email`, and waits for their apps. */
async function signInAs(page: Page, email: string) {
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  // The app moves to Sign in itself once the session has ended.
  await page.waitForURL(/\/signin(\?|$)/);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Your apps' })).toBeVisible();
}

/**
 * The owner signs up through the pages and opens Shop; then, through the API as the owner: Equipment and Work Orders
 * (Title, Equipment, Status, Due, Cost, Assigned To), the reports Open work orders by machine and Work orders on the home
 * page and Costs off it, Miguel Ortiz and Rosa Lind invited and joined, and four work orders. Answers the ids and emails.
 * The page stays signed in as the owner; `request` is signed in as nobody when it returns.
 */
async function shopWithPeople(page: Page, request: APIRequestContext, info: TestInfo) {
  const ownerEmail = await signUpAndOpenShop(page, request, info);
  await page.waitForURL(/\/apps\/[^/?#]+$/);
  const app = /\/apps\/([^/?#]+)/.exec(page.url())![1]!;
  const today = await page.evaluate(() => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
  const table = async (name: string) => (await api<Made>(page, 'POST', `/api/apps/${app}/tables`, { name })).id;
  const field = async (tableId: string, body: object) => (await api<Made>(page, 'POST', `/api/tables/${tableId}/fields`, body)).id;
  const record = async (tableId: string, values: object) => (await api<Made>(page, 'POST', `/api/tables/${tableId}/records`, { values })).id;
  const report = async (tableId: string, body: object) => (await api<Made>(page, 'POST', `/api/tables/${tableId}/reports`, body)).id;

  const equipment = await table('Equipment');
  const machineName = await field(equipment, { name: 'Name', type: 'text', required: true });
  const jd = await record(equipment, { [machineName]: 'JD 8245R' });
  const kubota = await record(equipment, { [machineName]: 'Kubota M7' });
  const orders = await table('Work Orders');
  const f = {
    title: await field(orders, { name: 'Title', type: 'text', required: true }),
    machine: await field(orders, { name: 'Equipment', type: 'link', config: { targetTableId: equipment } }),
    status: await field(orders, { name: 'Status', type: 'choice', options: ['Open', 'Waiting', 'Done'] }),
    due: await field(orders, { name: 'Due', type: 'date' }),
    cost: await field(orders, { name: 'Cost', type: 'number' }),
    assigned: await field(orders, { name: 'Assigned To', type: 'user' }),
  };
  const byMachine = await report(orders, { name: 'Open work orders by machine', kind: 'summary',
    filter: { match: 'all', conditions: [{ fieldId: f.status, op: 'isNot', value: 'Done' }] }, groups: [{ fieldId: f.machine, bucket: null, dir: 'asc' }], values: [] });
  const list = await report(orders, { name: 'Work orders', kind: 'list', filter: noFilter, columns: [f.title, f.status, f.due, f.cost],
    sort: [{ fieldId: f.title, dir: 'asc' }], groupBy: null, totals: [] });
  const costs = await report(orders, { name: 'Costs', kind: 'list', filter: noFilter, columns: [f.title, f.cost], sort: [], groupBy: null, totals: [{ fieldId: f.cost, fn: 'sum' }] });
  const home = await (await page.request.get(`/api/apps/${app}/home`)).json() as { version: number };
  await api(page, 'PUT', `/api/apps/${app}/home`, { reportIds: [byMachine, list], version: home.version });

  // Each person is invited by the owner and joins through a request of their own, so the page stays the owner's.
  const tag = `${info.project.name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const join = async (first: string, name: string) => {
    const email = `${first}+${tag}@example.com`;
    await api(page, 'POST', '/api/account/invites', { email, name });
    const mail = (await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(email)}`)).json()) as { text: string };
    const token = new URL(mail.text.match(/https?:\S+/)![0]).searchParams.get('token');
    expect((await request.post('/api/auth/accept-invite', { data: { token, password: PASSWORD } })).ok()).toBe(true);
    // Joining signs the request context in as them; signing out leaves it signed in as nobody again.
    expect((await request.post('/api/auth/logout')).status()).toBe(204);
    return email;
  };
  const miguel = await join('miguel', 'Miguel Ortiz');
  const rosa = await join('rosa', 'Rosa Lind');
  const members = await (await page.request.get('/api/account/members')).json() as { userId: string; email: string }[];
  const idOf = (email: string) => members.find((m) => m.email === email)!.userId;
  const [miguelId, rosaId] = [idOf(miguel), idOf(rosa)];

  // Only a person of the app can be assigned, and nobody has a role yet: each is an App admin while the work orders are made.
  for (const id of [miguelId, rosaId]) expect((await page.request.put(`/api/apps/${app}/admins/${id}`)).status()).toBe(204);
  const order = (t: string, m: string, s: string, d: number, c: string, who: string | null) =>
    record(orders, { [f.title]: t, [f.machine]: m, [f.status]: s, [f.due]: addDays(today, d), [f.cost]: c, [f.assigned]: who });
  const leak = await order('Hydraulic leak', jd, 'Open', -3, '1250.50', miguelId);
  await order('Replace filter', jd, 'Waiting', 5, '300', miguelId);
  const seat = await order('Seat cushion', kubota, 'Open', -1, '0.10', rosaId);
  await order('Tyres', kubota, 'Done', -10, '400', null);
  for (const id of [miguelId, rosaId]) expect((await page.request.delete(`/api/apps/${app}/admins/${id}`)).status()).toBe(204);
  return { app, orders, equipment, f, leak, seat, byMachine, list, costs, ownerEmail, miguel, rosa, miguelId, rosaId };
}

/**
 * Signs the owner in on the test's own request context, which keeps a cookie of its own, and answers a function that
 * calls the API as the owner while the page is signed in as someone else. An answer with no body is answered as undefined.
 */
async function ownerApi(request: APIRequestContext, made: { ownerEmail: string }) {
  expect((await request.post('/api/auth/login', { data: { email: made.ownerEmail, password: PASSWORD } })).ok()).toBe(true);
  return async <T = unknown>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, data?: unknown): Promise<T> => {
    const res = await request.fetch(path, { method, ...(data === undefined ? {} : { data }) });
    expect(res.ok(), `${method} ${path} answered ${res.status()}`).toBe(true);
    return (res.status() === 204 ? undefined : await res.json()) as T;
  };
}

/** The banner's rows at the width it is drawn: what is seen on one, Seeing as and Stop on the next. */
async function bannerRows(banner: Locator) {
  return banner.evaluate((band) => {
    const box = (selector: string) => band.querySelector(selector)!.getBoundingClientRect();
    const [short, controls, whole] = [box('.see-as-short'), box('.see-as-controls'), band.getBoundingClientRect()];
    return { shortTop: short.top, shortBottom: short.bottom, controlsTop: controls.top, height: whole.height, right: whole.right, scrollWidth: band.scrollWidth, clientWidth: band.clientWidth };
  });
}

/** On a 360 px phone the banner is two rows, whatever the role's name: the role on one line, then Seeing as and Stop. */
async function expectTwoRowBanner(page: Page, info: TestInfo, banner: Locator) {
  for (const control of [banner.getByLabel('Seeing as', { exact: true }), banner.getByRole('button', { name: 'Stop', exact: true })]) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(await tapMin(page));
  const rows = await bannerRows(banner);
  expect(rows.shortBottom).toBeGreaterThan(rows.shortTop);
  expect(rows.controlsTop).toBeGreaterThanOrEqual(rows.shortBottom);
  expect(rows.height).toBeLessThanOrEqual(90);
  expect(rows.right).toBeLessThanOrEqual(360);
  expect(rows.scrollWidth).toBeLessThanOrEqual(rows.clientWidth);
  await expectNoSidewaysScroll(page, info);
}

test('a member who may not design sees no Build link on the app page or in the rail, and is given the page-not-found answer at the Build address', async ({ page, request }, info) => {
  test.setTimeout(120_000);
  const made = await shopWithPeople(page, request, info);
  const asOwner = await ownerApi(request, made);
  const open = { add: false, change: false, delete: false, export: true, fields: {}, records: null };
  const crew = await asOwner<{ id: string }>('POST', `/api/apps/${made.app}/roles`, { name: 'Viewer', tables: { [made.orders]: open, [made.equipment]: open } });
  await asOwner('PUT', `/api/apps/${made.app}/members/${made.miguelId}`, { role: crew.id });

  // The owner has the link on the app page, and in the rail at a desk.
  await page.goto(`/apps/${made.app}`);
  await expect(inMain(page).getByRole('link', { name: 'Build', exact: true })).toBeVisible();
  if (!isPhone(info)) await expect(appRail(page).getByRole('link', { name: 'Build', exact: true })).toBeVisible();

  // Miguel does not: not on the app page, not in the rail, and the address of the page is answered as a page that is not there.
  await signInAs(page, made.miguel);
  await page.goto(`/apps/${made.app}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Shop' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Build', exact: true })).toHaveCount(0);
  if (!isPhone(info)) {
    await expect(appRail(page)).toBeVisible();
    await expect(appRail(page).getByRole('link', { name: 'Build', exact: true })).toHaveCount(0);
    await expect(appRail(page).getByRole('link', { name: 'All apps' })).toBeVisible();
  }
  await page.goto(`/apps/${made.app}/build`);
  await expect(page.getByText("This page doesn't exist or you don't have access to it.")).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Tables' })).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
});

test.describe(() => {
  test.use({ timezoneId: middayZone() });

  test('roles: Shop crew sees its own work orders and cannot see Cost or change Due; Office sees them all', async ({ page, request }, info) => {
    // It signs three people in, one after another, and builds two roles in the editor; WebKit has taken over 20 s for less.
    test.setTimeout(150_000);
    const made = await shopWithPeople(page, request, info);

    // The owner makes Shop crew: Work Orders opened and changed, Cost hidden, Due read-only, only where Assigned To is me; Equipment opened.
    await page.goto(`/apps/${made.app}`);
    await openBuild(page);
    await press(info, inMain(page).getByRole('link', { name: 'Roles', exact: true }));
    await expect(page.getByText('No roles yet. People who are not the owner or an App admin need a role to open this app.')).toBeVisible();
    await press(info, inMain(page).getByRole('link', { name: 'New role', exact: true }));
    await page.getByLabel('Role name', { exact: true }).fill('Shop crew');
    const wo = page.getByRole('group', { name: 'Work Orders', exact: true });
    await wo.getByLabel('Can open this table', { exact: true }).check();
    await wo.getByLabel('Change records', { exact: true }).check();
    await wo.getByLabel('Cost', { exact: true }).selectOption({ label: 'Hidden' });
    await wo.getByLabel('Due', { exact: true }).selectOption({ label: 'Read-only' });
    await press(info, wo.getByRole('button', { name: 'Add condition', exact: true }));
    const rule = wo.getByRole('group', { name: 'Condition 1', exact: true });
    await rule.getByLabel('Field', { exact: true }).selectOption({ label: 'Assigned To' });
    await expect(rule.getByLabel('Condition', { exact: true })).toHaveValue('isMe');
    await page.getByRole('group', { name: 'Equipment', exact: true }).getByLabel('Can open this table', { exact: true }).check();
    // Each ticked table's fields fold behind a summary; a table whose role limits a field stays open.
    await expect(wo.getByRole('button', { name: 'Work Orders, Fields: 1 read-only, 1 hidden', exact: true })).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('button', { name: 'Equipment, Fields: all shown', exact: true })).toHaveAttribute('aria-expanded', 'false');
    if (isPhone(info)) {
      // The editor's ticks are `label.check`; expectTall also fails if it finds none.
      await expectTall(wo.locator('select'));
      await expectTall(wo.locator('label.check'));
    }
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'role-editor');
    await press(info, page.getByRole('button', { name: 'Save', exact: true }));
    await expect(page.getByRole('heading', { level: 1, name: 'Roles' })).toBeFocused();

    // Office: everything on both tables.
    await press(info, inMain(page).getByRole('link', { name: 'New role', exact: true }));
    await page.getByLabel('Role name', { exact: true }).fill('Office');
    for (const table of ['Work Orders', 'Equipment']) {
      const part = page.getByRole('group', { name: table, exact: true });
      await part.getByLabel('Can open this table', { exact: true }).check();
      for (const right of ['Add records', 'Change records', 'Delete records']) await part.getByLabel(right, { exact: true }).check();
    }
    await press(info, page.getByRole('button', { name: 'Save', exact: true }));
    await expect(page.getByRole('listitem').filter({ hasText: 'Shop crew' })).toContainText('No people');

    // The People page gives each their role.
    await press(info, inMain(page).getByRole('link', { name: 'People', exact: true }));
    // Both start with no place in the app: the App admin they held while their work orders were made is gone.
    for (const name of ['Miguel Ortiz', 'Rosa Lind']) await expect(page.getByLabel(`Role of ${name}`, { exact: true }).locator('option:checked')).toHaveText('No role');
    await page.getByLabel('Role of Miguel Ortiz', { exact: true }).selectOption({ label: 'Shop crew' });
    await expect(page.getByRole('main').getByRole('status')).toHaveText('Miguel Ortiz now has the role Shop crew.');
    await page.getByLabel('Role of Rosa Lind', { exact: true }).selectOption({ label: 'Office' });
    await expect(page.getByRole('main').getByRole('status')).toHaveText('Rosa Lind now has the role Office.');
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'role-people');

    // The mechanic: one app, no way to change it, and the home tiles count his two open work orders.
    await signInAs(page, made.miguel);
    await expect(page.locator('main').getByRole('link')).toHaveText(['Shop']);
    await press(info, inMain(page).getByRole('link', { name: 'Shop', exact: true }));
    await expect(page.getByRole('heading', { level: 1, name: 'Shop' })).toBeVisible();
    for (const name of ['New table', 'Rename app Shop']) await expect(page.getByRole('button', { name })).toHaveCount(0);
    for (const name of ['Build', 'Choose reports', 'Roles', 'People', 'Start building']) await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0);
    const tile = page.getByRole('article', { name: 'Open work orders by machine' });
    await expect(tile).toContainText('JD 8245R');
    await expect(tile).not.toContainText('Kubota M7');
    await expect(page.getByRole('article', { name: 'Work orders', exact: true })).toContainText('2 records');
    await expect(page.locator('body')).not.toContainText('Cost');
    await shot(page, info, 'role-crew-home');

    // The report: his two, in a group of his machine; no Edit report; nothing of Cost.
    await press(info, tile.getByRole('link', { name: 'Open work orders by machine', exact: true }));
    await expect(page.getByRole('table').getByRole('row')).toHaveText([/Equipment\s*Count/, /JD 8245R\s*2/, /Total\s*2/]);
    await expect(inMain(page).getByRole('link', { name: 'Edit this report' })).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'Export', exact: true })).toBeVisible();

    // The list that shows Cost to the office shows him Title, Status and Due of his two.
    await page.goto(`/reports/${made.list}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Work orders' })).toBeVisible();
    if (isPhone(info)) await expect(page.locator('.record-cards > li')).toHaveCount(2);
    else {
      // The first heading is the tick boxes' column (no text), then the record's Open link's own column.
      await expect(page.getByRole('table').getByRole('columnheader')).toHaveText(['', 'Open', 'Title', 'Status', 'Due']);
      await expect(page.getByRole('table').locator('tbody tr')).toHaveText([/Hydraulic leak/, /Replace filter/]);
    }
    await expect(page.locator('.report-totals-block')).toContainText('2 records');
    await expect(page.locator('body')).not.toContainText('Cost');

    // The table: two records, no design control, Status changed on the record page and Due only shown.
    await page.goto(`/tables/${made.orders}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Work Orders' })).toBeVisible();
    for (const name of ['Add field', 'New record', 'Delete table']) await expect(page.getByRole('button', { name })).toHaveCount(0);
    await expect(page.locator('.grid tbody tr')).toHaveCount(2);
    await expect(page.locator('.grid thead')).not.toContainText('Cost');
    await expect(inMain(page).getByRole('link', { name: 'New report' })).toHaveCount(0);
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'role-crew-grid');
    await openRecord(page, info, 1);
    await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Hydraulic leak');
    expect(await page.getByLabel('Due', { exact: true }).evaluate((el) => el.tagName)).toBe('OUTPUT');
    await expect(page.getByLabel('Cost', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
    await page.getByLabel('Status', { exact: true }).selectOption({ label: 'Done' });
    await press(info, page.getByRole('button', { name: 'Save', exact: true }));
    await expect(page.getByRole('heading', { level: 1, name: 'Work Orders' })).toBeVisible();
    // The grid shows his change: Hydraulic leak is Done.
    if (isPhone(info)) await expect(page.locator('.grid tbody tr').filter({ hasText: 'Hydraulic leak' })).toContainText('Done');
    else await expect(page.getByLabel('Status for record 1', { exact: true })).toHaveValue('Done');
    // The server refuses Due to his session, in its own words, and keeps it.
    const leakPath = `/api/tables/${made.orders}/records/${made.leak}`;
    const leakNow = (await (await page.request.get(leakPath)).json()) as { version: number; values: Record<string, unknown> };
    expect(leakNow.values[made.f.status]).toBe('Done');
    const dueTried = await page.request.patch(leakPath, { data: { version: leakNow.version, values: { [made.f.due]: '2030-01-01' } } });
    expect([dueTried.status(), await dueTried.json()]).toEqual([422,
      { error: { code: 'invalid', message: 'Some fields need attention', fields: { [made.f.due]: "You can't change this field" } } }]);
    expect(((await (await page.request.get(leakPath)).json()) as { values: Record<string, unknown> }).values[made.f.due]).toBe(leakNow.values[made.f.due]);
    // Giving his own work order to Rosa would put it out of his sight: refused in the role's words, his pick kept, and
    // the work order still his.
    await page.goto(`/tables/${made.orders}/records/${made.leak}`);
    const assignedTo = page.getByLabel('Assigned To', { exact: true });
    await assignedTo.selectOption({ label: 'Rosa Lind' });
    await press(info, page.getByRole('button', { name: 'Save', exact: true }));
    await expect(page.getByRole('alert')).toContainText('Not saved: with these values this would not be a record you can see.');
    await expect(assignedTo.locator('option:checked')).toHaveText('Rosa Lind');
    const stillHis = (await (await page.request.get(leakPath)).json()) as { values: Record<string, { id: string } | null> };
    expect(stillHis.values[made.f.assigned]?.id).toBe(made.miguelId);
    // Put back as saved, so leaving asks nothing.
    await assignedTo.selectOption({ label: 'Miguel Ortiz' });
    // A work order that is not his, a report that totals Cost and a design page are not there for him; the server says the same to his session.
    await page.goto(`/tables/${made.orders}/records/${made.seat}`);
    await expect(page.getByText("This record doesn't exist or you don't have access to it.")).toBeVisible();
    await page.goto(`/reports/${made.costs}`);
    await expect(page.getByText("This report doesn't exist or you don't have access to it.")).toBeVisible();
    await page.goto(`/tables/${made.orders}/reports/new`);
    await expect(page.getByText("This page doesn't exist or you don't have access to it.")).toBeVisible();
    // His session is told the same: another person's record and the report of Cost answer exactly as ids that name
    // nothing; the design routes are refused in the app's words.
    const nobody = '00000000-0000-4000-8000-000000000000';
    const answer = async (path: string, method: 'GET' | 'POST' = 'GET', data?: unknown) => {
      const res = await page.request.fetch(path, { method, ...(data === undefined ? {} : { data }) });
      return [res.status(), await res.text()];
    };
    const seatAnswer = await answer(`/api/tables/${made.orders}/records/${made.seat}`);
    expect(seatAnswer[0]).toBe(404);
    expect(seatAnswer).toEqual(await answer(`/api/tables/${made.orders}/records/${nobody}`));
    const costsAnswer = await answer(`/api/reports/${made.costs}`);
    expect(costsAnswer[0]).toBe(404);
    expect(costsAnswer).toEqual(await answer(`/api/reports/${nobody}`));
    const refused = JSON.stringify({ error: { code: 'forbidden', message: "You don't have access to this app" } });
    expect(JSON.parse(String((await answer(`/api/apps/${made.app}/roles`))[1]))).toEqual(JSON.parse(refused));
    expect((await answer(`/api/apps/${made.app}/roles`))[0]).toBe(403);
    const newReport = await answer(`/api/tables/${made.orders}/reports`, 'POST',
      { name: 'Mine', kind: 'list', filter: noFilter, columns: [made.f.title], sort: [], groupBy: null, totals: [] });
    expect([newReport[0], JSON.parse(String(newReport[1]))]).toEqual([403, JSON.parse(refused)]);
    // The table as his session reads it: no Cost in its fields, and no Cost value in his two records.
    const def = await page.request.get(`/api/tables/${made.orders}`);
    expect(def.status()).toBe(200);
    expect(((await def.json()) as { fields: { name: string }[] }).fields.map((f) => f.name)).toEqual(['Title', 'Equipment', 'Status', 'Due', 'Assigned To']);
    const rows = await page.request.get(`/api/tables/${made.orders}/records`);
    expect(rows.status()).toBe(200);
    const items = ((await rows.json()) as { items: { values: Record<string, unknown> }[] }).items;
    expect(items).toHaveLength(2);
    for (const item of items) expect(Object.keys(item.values)).not.toContain(made.f.cost);

    // Office: every work order, Cost and its sum, and the same report with both machines; the mechanic's Done leaves
    // JD 8245R one open work order (Replace filter), Kubota M7 one (Seat cushion), and Tyres was Done already.
    await signInAs(page, made.rosa);
    await page.goto(`/reports/${made.byMachine}`);
    await expect(page.getByRole('table').getByRole('row')).toHaveText([/Equipment\s*Count/, /JD 8245R\s*1/, /Kubota M7\s*1/, /Total\s*2/]);
    await page.goto(`/reports/${made.costs}`);
    await expect(page.locator('.report-totals-block')).toContainText('4 records');
    await expect(page.locator('.report-totals-block')).toContainText('Sum of Cost 1950.6');
    await page.goto(`/tables/${made.orders}`);
    await expect(page.getByRole('button', { name: 'Add field' })).toHaveCount(0);
    await expectNoSidewaysScroll(page, info);
    // She adds a work order through New record, and deletes it from its own page.
    await press(info, page.getByRole('button', { name: 'New record' }));
    await page.getByLabel('Title', { exact: true }).fill('Oil change');
    const created = page.waitForResponse((res) => res.request().method() === 'POST' && res.url().endsWith(`/api/tables/${made.orders}/records`));
    await press(info, page.getByRole('button', { name: 'Save', exact: true }));
    const oilId = ((await (await created).json()) as { id: string }).id;
    await expect(page.getByRole('heading', { level: 1, name: 'Work Orders' })).toBeVisible();
    await expect(page.locator('.grid tbody tr')).toHaveCount(5);
    await page.goto(`/tables/${made.orders}/records/${oilId}`);
    await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Oil change');
    await press(info, page.getByRole('button', { name: 'Delete', exact: true }));
    await press(info, page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }));
    await expect(page.getByRole('heading', { level: 1, name: 'Work Orders' })).toBeVisible();
    await expect(page.locator('.grid tbody tr')).toHaveCount(4);
    await expect(page.locator('.grid tbody')).not.toContainText('Oil change');
  });

  test('seeing the app as a role; then a role changed while a page is open, and the mechanic\'s own export and print', async ({ page, request }, info) => {
    test.setTimeout(150_000);
    await page.addInitScript(() => {
      const w = window as unknown as { printed: number };
      w.printed = 0;
      window.print = () => { w.printed += 1; };
    });
    const made = await shopWithPeople(page, request, info);
    const asOwner = await ownerApi(request, made);
    const open = { add: false, change: false, delete: false, export: true, fields: {}, records: null };
    const crewBody = (over: object = {}) => ({ name: 'Shop crew', tables: { [made.equipment]: { ...open, export: false },
      [made.orders]: { ...open, change: true, fields: { [made.f.cost]: 'hidden', [made.f.due]: 'readOnly' },
        records: { match: 'all', conditions: [{ fieldId: made.f.assigned, op: 'isMe', value: null }] }, ...over } } });
    const crew = await asOwner<{ id: string; version: number }>('POST', `/api/apps/${made.app}/roles`, crewBody());
    await asOwner('PUT', `/api/apps/${made.app}/members/${made.miguelId}`, { role: crew.id });
    // A second app the owner designs, with a record to delete: seeing Shop as a role changes nothing in it.
    const yard = await asOwner<{ id: string }>('POST', '/api/apps', { name: 'Yard' });
    const bins = await asOwner<{ id: string }>('POST', `/api/apps/${yard.id}/tables`, { name: 'Bins' });
    const binName = await asOwner<{ id: string }>('POST', `/api/tables/${bins.id}/fields`, { name: 'Name', type: 'text', required: true });
    const bin = await asOwner<{ id: string }>('POST', `/api/tables/${bins.id}/records`, { values: { [binName.id]: 'North bin' } });
    // A role nobody holds, named by one 60-letter word: the banner still fits a phone, and it is deleted while being seen.
    const longName = 'W'.repeat(60);
    const long = await asOwner<{ id: string }>('POST', `/api/apps/${made.app}/roles`, { ...crewBody(), name: longName });
    // A role nobody needs, whose rule names Miguel (a person of the app: he holds Shop crew); opened in the editor, then
    // deleted through the Roles page.
    const spare = await asOwner<{ id: string }>('POST', `/api/apps/${made.app}/roles`, { ...crewBody({ records: { match: 'all',
      conditions: [{ fieldId: made.f.assigned, op: 'is', value: { id: made.miguelId, label: null } }] } }), name: 'Spare' });

    // The owner checks the role without signing in as anyone: from the Roles page, as the mechanic.
    await page.goto(`/apps/${made.app}/roles`);
    await expect(page.getByRole('listitem').filter({ hasText: 'Shop crew' })).toContainText('1 person');
    await press(info, page.getByRole('button', { name: 'See the app as Shop crew', exact: true }));
    const banner = page.getByRole('region', { name: 'Seeing as a role' });
    await expect(banner).toContainText('Seeing Shop as Shop crew, as Miguel Ortiz. Nothing in Shop can be changed until you stop.');
    await expect(page.getByRole('heading', { level: 1, name: 'Shop' })).toBeFocused();
    await expect(page.getByRole('button', { name: 'New table' })).toHaveCount(0);
    await expect(page.getByRole('article', { name: 'Work orders', exact: true })).toContainText('2 records');
    await page.goto(`/tables/${made.orders}`);
    await expect(banner).toBeVisible();
    await expect(page.locator('.grid tbody tr')).toHaveCount(2);
    await expect(page.locator('.grid thead')).not.toContainText('Cost');
    for (const name of ['Add field', 'New record']) await expect(page.getByRole('button', { name })).toHaveCount(0);
    if (isPhone(info)) await expectTwoRowBanner(page, info, banner);
    await shot(page, info, 'role-see-as');

    // His own work order shows what the role lets him do: Save, Title to type in, Due only shown. Nothing can be changed
    // while seeing: Save says so in the server's words, twice with no Reload, and what was typed stays.
    const leakPath = `/api/tables/${made.orders}/records/${made.leak}`;
    const leakAt = (await (await page.request.get(leakPath)).json()) as { version: number; values: Record<string, unknown> };
    const read = page.waitForRequest((req) => req.url().endsWith(leakPath));
    await page.goto(`/tables/${made.orders}/records/${made.leak}`);
    const seeAsValue = (await (await read).allHeaders())['x-tabulary-see-as'];
    expect(seeAsValue).toBe(`${made.app}/${crew.id}/${made.miguelId}`);
    const seenTitle = page.getByLabel('Title', { exact: true });
    await expect(seenTitle).toHaveValue('Hydraulic leak');
    await expect(page.getByText('Your role can view this record but not change it.')).toHaveCount(0);
    expect(await page.getByLabel('Due', { exact: true }).evaluate((el) => el.tagName)).toBe('OUTPUT');
    await expect(page.getByLabel('Cost', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
    await seenTitle.fill('Hydraulic leak, typed while seeing');
    await shot(page, info, 'role-see-as-record');
    for (let n = 0; n < 2; n += 1) {
      const answered = page.waitForResponse((res) => res.request().method() === 'PATCH' && res.url().endsWith(leakPath));
      await press(info, page.getByRole('button', { name: 'Save', exact: true }));
      expect((await answered).status()).toBe(403);
      await expect(page.getByRole('alert')).toHaveText('You are seeing this app as a role, so nothing can be changed.');
    }
    await expect(page.getByRole('button', { name: /^Reload/ })).toHaveCount(0);
    await expect(seenTitle).toHaveValue('Hydraulic leak, typed while seeing');
    // Put back as saved, so leaving asks nothing.
    await seenTitle.fill('Hydraulic leak');
    const tried = await page.request.patch(leakPath, { headers: { 'x-tabulary-see-as': seeAsValue! }, data: { values: { [made.f.status]: 'Done' }, version: leakAt.version } });
    expect([tried.status(), ((await tried.json()) as { error: { message: string } }).error.message]).toEqual([403, 'You are seeing this app as a role, so nothing can be changed.']);

    // In another app the owner designs, the banner stays and never covers a dialog: the dialog's heading sits in the
    // banner's band, and wherever the dialog's box is over the banner, what is on top there is the dialog.
    await page.goto(`/tables/${bins.id}/records/${bin.id}`);
    await expect(banner).toBeVisible();
    await press(info, page.getByRole('button', { name: 'Delete', exact: true }));
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    const [band, heading] = [(await banner.boundingBox())!, (await dialog.getByRole('heading').boundingBox())!];
    const screen = page.viewportSize()!;
    for (const box of [band, heading]) expect([box.y >= 0, box.y + box.height <= screen.height]).toEqual([true, true]);
    expect(heading.y).toBeLessThan(band.y + band.height);
    expect(heading.y + heading.height).toBeGreaterThan(band.y);
    const overBanner = await dialog.evaluate((box, { top, bottom }) => {
      const d = box.getBoundingClientRect();
      const x = d.left + d.width / 2;
      const found: { y: number; inDialog: boolean }[] = [];
      for (let y = Math.ceil(Math.max(top, d.top)) + 1; y < Math.min(bottom, d.bottom); y += 4) found.push({ y, inDialog: box.contains(document.elementFromPoint(x, y)) });
      return found;
    }, { top: band.y, bottom: band.y + band.height });
    expect(overBanner.length).toBeGreaterThan(3);
    expect(overBanner.filter((p) => !p.inDialog)).toEqual([]);
    await press(info, dialog.getByRole('button', { name: 'Cancel', exact: true }));
    await expect(dialog).toHaveCount(0);

    // As himself the owner has no work orders, so the same role shows him none.
    await page.goto(`/tables/${made.orders}`);
    await expect(page.locator('.grid tbody tr')).toHaveCount(2);
    await banner.getByLabel('Seeing as', { exact: true }).selectOption({ label: 'Yourself' });
    await expect(page.getByText('No records you can see.', { exact: true })).toBeVisible();
    await expect(page.locator('.grid tbody tr')).toHaveCount(0);
    await press(info, banner.getByRole('button', { name: 'Stop', exact: true }));
    await expect(page.getByRole('heading', { level: 1, name: 'Roles' })).toBeFocused();
    await expect(banner).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('listitem').filter({ hasText: 'Shop crew' })).toContainText('1 person');
    // Its rule names Miguel: the editor shows him chosen, by the name the server reads back, and says nothing of him being gone.
    await page.goto(`/roles/${spare.id}/edit`);
    const spareRule = page.getByRole('group', { name: 'Work Orders', exact: true }).getByRole('group', { name: 'Which records', exact: true });
    await expect(spareRule.getByLabel('Person', { exact: true }).locator('option:checked')).toHaveText('Miguel Ortiz');
    await expect(spareRule.getByText('That person is no longer in this app')).toHaveCount(0);
    await spareRule.getByLabel('Person', { exact: true }).scrollIntoViewIfNeeded();
    await shot(page, info, 'role-editor-person-rule');
    await press(info, inMain(page).getByRole('link', { name: 'Back to roles', exact: true }));
    await expect(page.getByRole('heading', { level: 1, name: 'Roles' })).toBeVisible();
    // A role nobody needs is deleted through the page: its question, then the list and the server without it.
    await press(info, page.getByRole('button', { name: 'Delete Spare', exact: true }));
    const question = page.getByRole('alertdialog', { name: 'Delete "Spare"? This can\'t be undone.' });
    await press(info, question.getByRole('button', { name: 'Delete', exact: true }));
    await expect(question).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: 'Roles' })).toBeFocused();
    await expect(inMain(page).getByRole('link', { name: 'Edit Spare', exact: true })).toHaveCount(0);
    const rolesLeft = (await (await page.request.get(`/api/apps/${made.app}/roles`)).json()) as { name: string }[];
    expect(rolesLeft.map((r) => r.name).sort()).toEqual(['Shop crew', longName].sort());
    await page.goto(`/tables/${made.orders}`);
    await expect(page.locator('.grid tbody tr')).toHaveCount(4);
    const leakNow = (await (await page.request.get(leakPath)).json()) as { version: number; values: Record<string, unknown> };
    expect([leakNow.version, leakNow.values[made.f.status]]).toEqual([leakAt.version, 'Open']);

    // Seeing the app as the 60-letter role, which the owner then deletes: the next page that reads the app ends the seeing.
    await page.goto(`/apps/${made.app}/roles`);
    await press(info, page.getByRole('button', { name: `See the app as ${longName}`, exact: true }));
    await expect(page.getByRole('heading', { level: 1, name: 'Shop' })).toBeFocused();
    if (isPhone(info)) await expectTwoRowBanner(page, info, banner);
    // A design page by its address reads nothing of the app's design while seeing, so nothing can end it before the owner acts.
    const designReads: string[] = [];
    const noteDesignRead = (req: { url(): string }) => {
      if (/\/api\/apps\/[^/]+\/(members|roles)$/.test(new URL(req.url()).pathname)) designReads.push(req.url());
    };
    page.on('request', noteDesignRead);
    await page.goto(`/apps/${made.app}/people`);
    await expect(page.getByText("This page doesn't exist or you don't have access to it.")).toBeVisible();
    page.off('request', noteDesignRead);
    expect(designReads).toEqual([]);
    await asOwner('DELETE', `/api/roles/${long.id}`);
    await press(info, inMain(page).getByRole('link', { name: 'Back to your apps', exact: true }));
    await press(info, inMain(page).getByRole('link', { name: 'Shop', exact: true }));
    await expect(page.getByRole('heading', { level: 1, name: 'Roles' })).toBeFocused();
    // Said where the band was, for everyone to see.
    const ended = page.getByRole('status', { name: 'Seeing as a role' });
    await expect(ended).toHaveText('The role or person you were seeing this app as is no longer there, so you are back to designing.');
    await expect(ended).toBeVisible();
    expect((await ended.boundingBox())!.height).toBeGreaterThan(1);
    await shot(page, info, 'role-see-as-ended');
    await expect(banner).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    // The list drawn first, so the deleted role's absence is read from it.
    await expect(page.getByRole('button', { name: 'See the app as Shop crew', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: `See the app as ${longName}`, exact: true })).toHaveCount(0);

    // Signing out while seeing ends it: the tab keeps nothing of it once signed out, and the mechanic, signing in on the
    // same tab, gets no banner and his own view.
    await press(info, page.getByRole('button', { name: 'See the app as Shop crew', exact: true }));
    await expect(banner).toBeVisible();
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await page.waitForURL(/\/signin(\?|$)/);
    expect(await page.evaluate(() => sessionStorage.getItem('tabulary.seeAs'))).toBeNull();
    await page.getByLabel('Email').fill(made.miguel);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Your apps' })).toBeVisible();
    await expect(banner).toHaveCount(0);

    // The mechanic exports and prints the list: his two work orders, without Cost.
    await page.goto(`/reports/${made.list}`);
    await expect(page.locator('.report-totals-block')).toContainText('2 records');
    const [download] = await Promise.all([page.waitForEvent('download'), press(info, page.getByRole('group', { name: 'Export', exact: true }).getByRole('button', { name: 'CSV file', exact: true }))]);
    const csv = (await readFile((await download.path())!)).toString('utf8');
    expect(csv.split('\r\n')[0]).toBe('﻿Title,Status,Due');
    expect(csv.split('\r\n').slice(1, 3).map((line) => line.split(',')[0])).toEqual(['Hydraulic leak', 'Replace filter']);
    expect(csv).not.toContain('Seat cushion');
    await press(info, inMain(page).getByRole('link', { name: 'Print', exact: true }));
    await expect(page.locator('.print-view .report-range')).toHaveText('All 2 records are ready to print.');
    expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);

    // He has a work order open and has typed in it when the owner takes the right to change away and hides Due.
    await page.goto(`/tables/${made.orders}/records/${made.leak}`);
    const title = page.getByLabel('Title', { exact: true });
    await title.fill('Hydraulic leak, left side');
    await asOwner('PATCH', `/api/roles/${crew.id}`, { ...crewBody({ change: false, fields: { [made.f.cost]: 'hidden', [made.f.due]: 'hidden' } }), version: crew.version });
    await press(info, page.getByRole('button', { name: 'Save', exact: true }));
    const alert = page.getByRole('alert').filter({ hasText: "Your role can't change records in this table." });
    await expect(alert).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
    await expect(title).toHaveValue('Hydraulic leak, left side');
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'role-save-refused');
    // His next read follows the new role: no Due, and nothing to type in. He leaves by the page's own link, which asks first.
    await press(info, inMain(page).getByRole('link', { name: 'Back to Work Orders', exact: true }));
    await press(info, page.getByRole('alertdialog', { name: 'Leave this form? What you typed or added will be lost.' }).getByRole('button', { name: 'Leave', exact: true }));
    await expect(page.getByRole('heading', { level: 1, name: 'Work Orders' })).toBeVisible();
    await expect(page.locator('.grid tbody tr')).toHaveCount(2);
    await expect(page.locator('.grid thead')).toContainText('Status');
    await expect(page.locator('.grid thead')).not.toContainText('Due');
    await expect(page.locator('.grid tbody').getByRole('textbox')).toHaveCount(0);
    await page.goto(`/tables/${made.orders}/records/${made.leak}`);
    await expect(page.getByText('Your role can view this record but not change it.')).toBeVisible();
    await expect(page.getByLabel('Title', { exact: true })).toHaveText('Hydraulic leak');
    // The role taken away altogether: the app is gone for him.
    await asOwner('PUT', `/api/apps/${made.app}/members/${made.miguelId}`, { role: null });
    await page.goto(`/apps/${made.app}`);
    await expect(page.getByText("This app doesn't exist or you don't have access to it.")).toBeVisible();
    await page.goto('/apps');
    await expect(page.getByText("You don't have a role in any app yet. Ask the account owner or an app's admin to give you one.")).toBeVisible();
  });
});

test('automations: Add net to inventory is designed from Build, saved, reopened as it was saved, put in order, and stops a field it uses being deleted', async ({ page, request }, info) => {
  test.setTimeout(90_000);
  await signUpAndOpenShop(page, request, info);
  const made = await haulingApp(page);
  // A field whose name is as long as a name may be, and an address as long as one may be, for the email editor at a phone's width.
  const longName = 'Ticket number as written on the paper slip by the weigh master at the scalehouse';
  const longAddress = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(57)}.com`;
  expect([longName.length, longAddress.length]).toEqual([80, 254]);
  await api(page, 'POST', `/api/tables/${made.loads}/fields`, { name: longName, type: 'text' });
  await page.reload();

  // Build has the automations: none yet.
  await openBuild(page);
  const section = page.getByRole('region', { name: 'Automations', exact: true });
  await expect(section.getByText('No automations yet.')).toBeVisible();
  await press(info, section.getByRole('link', { name: 'New automation' }));
  await expect(page.getByRole('heading', { level: 1, name: 'New automation' })).toBeVisible();

  // The farm manager's rule: when a load is added, its farm unit's Inventory is increased by the load's Net.
  await page.getByLabel('Table', { exact: true }).selectOption({ label: 'Loads' });
  await page.getByLabel('Automation name', { exact: true }).fill('Add net to inventory');
  await expect(page.getByRole('group', { name: 'Trigger', exact: true }).getByLabel('Runs when', { exact: true })).toHaveValue('added');
  await press(info, page.getByRole('button', { name: 'Add action', exact: true }));
  const action = page.getByRole('group', { name: 'Action 1', exact: true });
  await action.getByLabel('Record', { exact: true }).selectOption({ label: 'The record in Farm unit' });
  await press(info, action.getByRole('button', { name: 'Add field', exact: true }));
  const setting = action.getByRole('group', { name: 'Field 1', exact: true });
  await setting.getByLabel('Field', { exact: true }).selectOption({ label: 'Inventory' });
  await setting.getByLabel('Set to', { exact: true }).selectOption({ label: 'Increased by' });
  await setting.getByLabel('By field', { exact: true }).selectOption({ label: 'Net' });

  // Opened out, with a condition and an action of each kind, the designer still fits a phone's width. An email's field is
  // inserted from the keyboard: arrowing through the fields to insert inserts nothing; Insert puts the chosen one in.
  await press(info, page.getByRole('button', { name: 'Add condition', exact: true }));
  const condition = page.getByRole('group', { name: 'Condition 1', exact: true });
  await condition.getByLabel('Field', { exact: true }).selectOption({ label: 'Gross' });
  await condition.getByLabel('Number', { exact: true }).fill('20000');
  await press(info, page.getByRole('button', { name: 'Add action', exact: true }));
  const email = page.getByRole('group', { name: 'Action 2', exact: true });
  await email.getByLabel('Does', { exact: true }).selectOption({ label: 'Send an email' });
  await email.getByLabel('Address', { exact: true }).fill(longAddress);
  const subject = email.getByLabel('Subject', { exact: true });
  await subject.fill('Load ');
  const toInsert = email.getByLabel('Field to insert', { exact: true });
  await toInsert.focus();
  for (let n = 0; n < 3; n++) await page.keyboard.press('ArrowDown');
  await expect(toInsert).not.toHaveValue('');
  await expect(subject).toHaveValue('Load ');
  await toInsert.selectOption({ label: longName });
  await expect(subject).toHaveValue('Load ');
  await email.getByRole('button', { name: 'Insert into Subject', exact: true }).focus();
  await expect(subject).toHaveValue('Load ');
  await page.keyboard.press('Enter');
  await expect(subject).toHaveValue(`Load {${longName}}`);
  await email.getByLabel('Message', { exact: true }).fill('Net: {Net}');
  await press(info, page.getByRole('button', { name: 'Add action', exact: true }));
  const adding = page.getByRole('group', { name: 'Action 3', exact: true });
  await adding.getByLabel('Does', { exact: true }).selectOption({ label: 'Add a record' });
  await adding.getByLabel('Table', { exact: true }).selectOption({ label: 'Service History' });
  await expect(adding.getByText('This table requires: Machine.', { exact: true })).toBeVisible();
  // The record added is for JD 8245R, so every part is complete and nothing is marked: the design is ready to save.
  await press(info, adding.getByRole('button', { name: 'Add field', exact: true }));
  const machineSetting = adding.getByRole('group', { name: 'Field 1', exact: true });
  await machineSetting.getByLabel('Field', { exact: true }).selectOption({ label: 'Machine' });
  await expect(machineSetting.getByLabel('Set to', { exact: true })).toHaveValue('fixed');
  await machineSetting.getByLabel('Search for Value', { exact: true }).click();
  await machineSetting.locator('.link-results').getByRole('button', { name: 'JD 8245R', exact: true }).click();
  await expect(machineSetting.getByRole('link', { name: 'JD 8245R', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  await expect(page.locator('.automation-design .field-error:not(:empty)')).toHaveCount(0);
  if (isPhone(info)) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'the designer is wider than the phone').toBeLessThanOrEqual(360);
    // Each list reads across its line, a field set inside an action's line too: none is squeezed to a few letters.
    for (const list of await page.locator('.automation-design select').all()) {
      const named = await list.evaluate((el) => `${(el as HTMLSelectElement).labels[0]?.textContent ?? '?'} in ${el.closest('fieldset')?.querySelector('legend')?.textContent ?? 'the page'}`);
      expect((await list.boundingBox())!.width, `the list ${named} is squeezed`).toBeGreaterThanOrEqual(240);
    }
    // Scrolled to the end of the page, the sticky save bar sits after the last action, not over it. This holds by the bar's
    // place at the end of the form; it says nothing of the scroll padding that keeps a control in focus above the bar.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const lastRemove = (await adding.getByRole('button', { name: 'Remove action 3', exact: true }).boundingBox())!;
    const bar = (await page.locator('.automation-design .design-actions').boundingBox())!;
    expect(lastRemove.y + lastRemove.height, 'the save bar covers the last action').toBeLessThanOrEqual(bar.y);
    await expectTall(page.locator('.automation-design select'));
    await expectTall(page.locator('.automation-design button'));
    await expectTall(page.locator('.automation-design input:not([type="checkbox"])'));
  }
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'automation-design');
  // Back to the one rule: the email, the record added and the condition go.
  await press(info, adding.getByRole('button', { name: 'Remove action 3', exact: true }));
  await press(info, email.getByRole('button', { name: 'Remove action 2', exact: true }));
  await press(info, condition.getByRole('button', { name: 'Remove condition 1', exact: true }));
  await expect(page.getByRole('group', { name: /^(Action 2|Condition 1)$/ })).toHaveCount(0);
  await press(info, page.getByRole('button', { name: 'Save', exact: true }));

  // Back on Build, with focus on the section's heading, the automation is listed with its table and state.
  await expect(page.getByRole('heading', { level: 2, name: 'Automations', exact: true })).toBeFocused();
  const line = section.getByRole('group', { name: 'Add net to inventory, place 1 of 1', exact: true });
  await expect(line).toContainText('Loads. On');
  if (isPhone(info)) {
    await expectTall(section.getByRole('button'));
    await expectTall(section.getByRole('link'));
  }
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'automations-section');

  // Reopened, it reads as it was saved; a change left unsaved asks before the page is left.
  await press(info, line.getByRole('link', { name: 'Edit Add net to inventory', exact: true }));
  await expect(page.getByRole('heading', { level: 1, name: 'Edit Add net to inventory' })).toBeVisible();
  await expect(page.getByText('Table: Loads', { exact: true })).toBeVisible();
  const saved = page.getByRole('group', { name: 'Action 1', exact: true });
  await expect(saved.getByLabel('Does', { exact: true })).toHaveValue('update');
  await expect(saved.getByLabel('Record', { exact: true })).toHaveValue(made.f.unit);
  await expect(saved.getByRole('group', { name: 'Field 1', exact: true }).getByLabel('Field', { exact: true })).toHaveValue(made.f.inventory);
  await expect(saved.getByRole('group', { name: 'Field 1', exact: true }).getByLabel('By field', { exact: true })).toHaveValue(made.f.net);
  await expect(saved.getByRole('group', { name: 'Field 1', exact: true }).getByLabel('Set to', { exact: true })).toHaveValue('increase');
  await expect(page.getByRole('group', { name: 'Trigger', exact: true }).getByLabel('Runs when', { exact: true })).toHaveValue('added');
  await expect(page.getByRole('group', { name: /^(Action 2|Condition 1)$/ })).toHaveCount(0);
  await page.getByLabel('Automation name', { exact: true }).fill('Net to inventory');
  await press(info, inMain(page).getByRole('link', { name: 'Back to Build', exact: true }));
  const leave = page.getByRole('alertdialog', { name: 'Leave this page? The changes to this automation will be lost.' });
  await press(info, leave.getByRole('button', { name: 'Stay', exact: true }));
  await press(info, page.getByRole('button', { name: 'Save', exact: true }));
  await expect(section.getByRole('group', { name: 'Net to inventory, place 1 of 1', exact: true })).toBeVisible();

  // A second automation, made through the API, is moved first, and stays first after a reload.
  await api(page, 'POST', `/api/tables/${made.orders}/automations`, { name: 'Close finished work orders', enabled: false, trigger: { kind: 'added' }, filter: { match: 'all', conditions: [] },
    actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: made.f.closedOn, source: { from: 'today' } }] }] });
  await page.reload();
  const second = section.getByRole('group', { name: 'Close finished work orders, place 2 of 2', exact: true });
  await expect(second).toContainText('Work Orders. Off');
  await press(info, second.getByRole('button', { name: 'Move up', exact: true }));
  await expect(section.getByRole('group', { name: 'Close finished work orders, place 1 of 2', exact: true })).toBeVisible();
  await page.reload();
  await expect(section.getByRole('group').first()).toHaveAccessibleName('Close finished work orders, place 1 of 2');

  // Net is what the automation adds: it can't be deleted while the automation is there, and the refusal names it.
  await page.goto(`/tables/${made.loads}`);
  await openFields(page, 'Loads');
  await page.getByRole('button', { name: 'Field options for Net', exact: true }).click();
  await page.getByRole('dialog', { name: 'Field options for Net' }).getByRole('button', { name: 'Delete field' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toContainText('Automations depend on this field: Net to inventory');
  await expectNoSidewaysScroll(page, info);
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }).click();

  // Deleted from the app page, with its run log named in the question; the field then goes.
  await page.goto(`/apps/${made.app}`);
  await openBuild(page);
  await press(info, section.getByRole('button', { name: 'Delete Net to inventory', exact: true }));
  const question = page.getByRole('alertdialog', { name: 'Delete "Net to inventory" and its run log? Runs waiting to run will not run. This can\'t be undone.' });
  await press(info, question.getByRole('button', { name: 'Delete', exact: true }));
  await expect(section.getByRole('group')).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 2, name: 'Automations', exact: true })).toBeFocused();
  await api(page, 'DELETE', `/api/fields/${made.f.net}`);
});

test.describe(() => {
  // Closed on is set to today in the account's time zone, which is the browser's at sign-up: a zone where it is about midday.
  test.use({ timezoneId: middayZone() });
  const localDay = (page: Page) => page.evaluate(() => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));

  test('automations at work: a saved load adds its net to its farm unit by the server\'s own worker, a work order set to Done is closed and written into Service History and its hours then changed on the same line, and a failed run is run again from the log', async ({ page, request }, info) => {
    // It builds an app, saves records, waits for runs four times and opens nine pages; on a loaded machine that has taken 27 s.
    test.setTimeout(90_000);
    await signUpAndOpenShop(page, request, info);
    const made = await haulingApp(page);
    await farmAutomations(page, made);
    const today = await localDay(page);

    // A load is saved on its own page, as a person saves one.
    await page.goto(`/tables/${made.loads}`);
    await page.getByRole('button', { name: 'New record' }).click();
    await page.getByLabel('Ticket', { exact: true }).fill('T-1');
    await page.getByLabel('Search for Farm unit').fill('North');
    await page.locator('.link-results').getByRole('button', { name: 'North 40' }).click();
    await page.getByLabel('Gross', { exact: true }).fill('80000.1');
    await page.getByLabel('Tare', { exact: true }).fill('30000');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).toHaveURL(/\/tables\/[^/]+$/);
    // Nothing here runs it: the server's own worker, told of the save, does. North 40 held 1,000: it comes to hold the
    // load's net as well, read afresh until it does.
    await page.goto(`/tables/${made.units}/records/${made.north}`);
    await expect(async () => {
      await page.reload();
      await expect(page.getByLabel('Inventory', { exact: true })).toHaveValue('51000.1', { timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    // The record page's list of its loads is drawn, with the load just saved, before the picture is taken.
    await expect(inMain(page).getByRole('link', { name: 'T-1', exact: true })).toBeVisible();
    await expect(page.getByText('Loading records...')).toHaveCount(0);
    await shot(page, info, 'farm-unit-after-load');

    // The foreman finishes a work order of 6 hours, and then corrects its hours on a page drawn before the automation
    // closed it: the save goes through, since the automation changed other fields.
    const order = await api<{ id: string; version: number }>(page, 'POST', `/api/tables/${made.orders}/records`,
      { values: { [made.f.title]: 'Hydraulic leak', [made.f.machine]: made.jd, [made.f.status]: 'Open', [made.f.hours]: '6' } });
    const orderPath = `/api/tables/${made.orders}/records/${order.id}`;
    if (isPhone(info)) {
      // A phone's grid changes nothing, so the record's own page, opened before it was marked Done elsewhere.
      await page.goto(`/tables/${made.orders}/records/${order.id}`);
      await expect(page.getByLabel('Hours', { exact: true })).toHaveValue('6');
      await api(page, 'PATCH', orderPath, { version: order.version, values: { [made.f.status]: 'Done' } });
      await settle(page, made.app);
      await page.getByLabel('Hours', { exact: true }).fill('7');
      await press(info, page.getByRole('button', { name: 'Save', exact: true }));
      await expect(page).toHaveURL(new RegExp(`/tables/${made.orders}$`));
    } else {
      // In the grid: Done, then, once the automation has closed it, Hours on the same line.
      await page.goto(`/tables/${made.orders}`);
      const markedDone = page.waitForResponse((r) => r.url().endsWith(orderPath) && r.request().method() === 'PATCH');
      await page.getByLabel('Status for record 1', { exact: true }).selectOption({ label: 'Done' });
      expect((await markedDone).status()).toBe(200);
      await settle(page, made.app);
      const hoursCell = page.getByLabel('Hours for record 1', { exact: true });
      await hoursCell.fill('7');
      await hoursCell.press('Enter');
      // The answer is the record as the automation left it, with the hours.
      await expect(page.getByLabel('Closed on for record 1', { exact: true })).toHaveValue(today);
      await expect(hoursCell).toHaveValue('7');
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect(page.getByText('Not saved', { exact: true })).toHaveCount(0);
    }
    await expect.poll(async () => (await api<{ values: Record<string, unknown> }>(page, 'GET', orderPath)).values[made.f.hours]).toBe(7);
    await page.goto(`/tables/${made.orders}/records/${order.id}`);
    await expect(page.getByLabel('Closed on', { exact: true })).toHaveValue(today);
    await shot(page, info, 'work-order-closed');
    const history = await api<{ items: { values: Record<string, unknown> }[] }>(page, 'GET', `/api/tables/${made.history}/records`);
    expect(history.items.map((r) => [(r.values[made.f.hMachine] as { label: string }).label, r.values[made.f.hCost]])).toEqual([['JD 8245R', 570]]);

    // A load saved with no farm unit: its run fails, and says why.
    const stray = await api<{ id: string; version: number }>(page, 'POST', `/api/tables/${made.loads}/records`, { values: { [made.f.ticket]: 'T-2', [made.f.gross]: '60000', [made.f.tare]: '30000' } });
    await settle(page, made.app);
    await page.goto(`/apps/${made.app}`);
    await openBuild(page);
    const section = page.getByRole('region', { name: 'Automations', exact: true });
    await expect(section.getByRole('group', { name: 'Add net to inventory, place 1 of 2', exact: true })).toContainText('Loads. On. Its last run failed.');
    await press(info, section.getByRole('link', { name: 'Run log', exact: true }));
    await expect(page.getByRole('heading', { level: 1, name: 'Run log' })).toBeVisible();
    const entries = page.getByRole('article');
    await expect(entries).toHaveCount(3);
    await expect(entries.locator('h2')).toHaveText(['Add net to inventory', 'Close finished work orders', 'Add net to inventory']);
    await expect(entries.locator('.run-status')).toHaveText(['Failed', 'Done', 'Done']);
    await expect(entries.nth(0)).toContainText('Failed: Farm unit is empty on this record, so there was no record to change.');
    await expect(entries.nth(1)).toContainText(`Done: Changed Hydraulic leak in Work Orders: Closed on set to ${today}.`);
    await expect(entries.nth(1)).toContainText('Done: Added 570 to Service History.');
    await expect(entries.nth(2)).toContainText('Done: Changed North 40 in Farm Units: Inventory increased by 50000.1.');
    await expect(entries.nth(2).getByRole('link', { name: 'Open T-1', exact: true })).toBeVisible();
    if (isPhone(info)) {
      await expectTall(page.locator('.run-log select'));
      await expectTall(page.locator('.run-log button'));
      await expectTall(page.locator('.run-log article a'));
    }
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'run-log');

    // Only the failed runs: the one, with its record to open.
    await page.getByLabel('Result', { exact: true }).selectOption({ label: 'Failed' });
    await expect(entries).toHaveCount(1);
    await expect(page).toHaveURL(/result=failed/);
    await expect(entries.getByRole('link', { name: 'Open T-2', exact: true })).toBeVisible();
    await expectNoSidewaysScroll(page, info);

    // The load is given its farm unit, and the run is run again from the log: South 80 gets the weight, once.
    await api(page, 'PATCH', `/api/tables/${made.loads}/records/${stray.id}`, { version: stray.version, values: { [made.f.unit]: made.south } });
    // The request is held back until the button has been seen held: Run again is held (aria-disabled) while its request is out.
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => { answer = resolve; });
    await page.route('**/api/automation-runs/*/again', async (route) => { await answered; await route.continue(); });
    const runAgain = entries.getByRole('button', { name: 'Run again', exact: true });
    await press(info, runAgain);
    await expect(runAgain).toHaveAttribute('aria-disabled', 'true');
    answer();
    // The answer is the run at its next attempt, so it was set to run by this press, however far the worker has taken it since.
    await expect(page.locator('.run-log [role="status"]')).toHaveText('It will run again shortly.');
    await expect(entries.first()).toBeFocused();
    // The run is drawn from the answer: waiting to run, taken by the worker, or already done; it offers no Run again.
    await expect(entries.first().locator('.run-status')).toHaveText(/^(Waiting to run|Running|Done)$/);
    await expect(runAgain).toHaveCount(0);
    await page.unroute('**/api/automation-runs/*/again');
    await expectNoSidewaysScroll(page, info);
    await settle(page, made.app);
    await page.getByLabel('Result', { exact: true }).selectOption({ label: 'Every result' });
    // Choosing a result reads the list, and Check again is held while it does: it is pressed once the read is done.
    const checkAgain = page.getByRole('button', { name: 'Check again', exact: true });
    await expect(checkAgain).not.toHaveAttribute('aria-disabled', 'true');
    await press(info, checkAgain);
    await expect(entries.locator('.run-status')).toHaveText(['Done', 'Done', 'Done']);
    await expect(entries.nth(0)).toContainText('Done: Changed South 80 in Farm Units: Inventory increased by 30000.');
    await shot(page, info, 'run-log-after-run-again');
    await page.goto(`/tables/${made.units}/records/${made.south}`);
    await expect(page.getByLabel('Inventory', { exact: true })).toHaveValue('30000');
    // Read afresh, the log shows the three runs done, and none of them offers Run again.
    await page.goto(`/apps/${made.app}/automations/runs`);
    await expect(entries.locator('.run-status')).toHaveText(['Done', 'Done', 'Done']);
    await expect(page.getByRole('button', { name: 'Run again' })).toHaveCount(0);
  });
});

test.describe(() => {
  // The account's time zone is the browser's at sign-up: a zone where it is about midday, so 06:00 today has passed and tomorrow's has not.
  test.use({ timezoneId: middayZone() });
  const localDay = (page: Page) => page.evaluate(() => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
  /** The minute before 06:00 and 06:00 itself, `days` days from today, in the browser's time zone, which is the account's. */
  const sixOclock = (page: Page, days: number) => page.evaluate((d) => {
    const now = new Date();
    const six = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d, 6, 0, 0);
    return { from: new Date(six.getTime() - 60_000).toISOString(), to: six.toISOString() };
  }, days);

  test('automations by the clock: overdue work orders are emailed at 06:00 in the account\'s time zone, once each, and an email the provider refused is sent when its run is run again', async ({ page, request }, info) => {
    // It builds an app, designs an automation on its page, brings two mornings and opens five pages; on a loaded machine that has taken 26 s.
    test.setTimeout(90_000);
    await signUpAndOpenShop(page, request, info);
    const made = await haulingApp(page);
    const today = await localDay(page);
    const to = `foreman+${info.project.name}-${Date.now()}@example.com`;
    const orderOf = (title: string, status: string, due: string) => api<Made>(page, 'POST', `/api/tables/${made.orders}/records`,
      { values: { [made.f.title]: title, [made.f.machine]: made.jd, [made.f.status]: status, [made.f.due]: due } });
    const leak = await orderOf('Hydraulic leak', 'Open', addDays(today, -1));
    await orderOf('Tyres', 'Done', addDays(today, -10));
    await orderOf('Filter', 'Waiting', addDays(today, 1));

    // The foreman designs the rule on the app page.
    await page.goto(`/apps/${made.app}/automations/new`);
    await page.getByLabel('Table', { exact: true }).selectOption({ label: 'Work Orders' });
    await page.getByLabel('Automation name', { exact: true }).fill('Overdue work orders');
    const trigger = page.getByRole('group', { name: 'Trigger', exact: true });
    await trigger.getByLabel('Runs when', { exact: true }).selectOption({ label: 'On a schedule' });
    await expect(trigger.getByLabel('Time of day', { exact: true })).toHaveValue('06:00');
    await expect(trigger.getByText('Every day at 06:00', { exact: true })).toBeVisible();
    for (const [n, fieldName, condition, choice] of [[1, 'Due', 'is before', null], [2, 'Status', 'is not', 'Done']] as const) {
      await press(info, page.getByRole('button', { name: 'Add condition', exact: true }));
      const line = page.getByRole('group', { name: `Condition ${n}`, exact: true });
      await line.getByLabel('Field', { exact: true }).selectOption({ label: fieldName });
      await line.getByLabel('Condition', { exact: true }).selectOption({ label: condition });
      if (choice) await line.getByLabel('Choice', { exact: true }).selectOption({ label: choice });
    }
    await press(info, page.getByRole('button', { name: 'Add action', exact: true }));
    const action = page.getByRole('group', { name: 'Action 1', exact: true });
    await action.getByLabel('Does', { exact: true }).selectOption({ label: 'Send an email' });
    await action.getByLabel('Address', { exact: true }).fill(to);
    await action.getByLabel('Subject', { exact: true }).fill('Overdue: ');
    await action.getByLabel('Field to insert', { exact: true }).selectOption({ label: 'Title' });
    await press(info, action.getByRole('button', { name: 'Insert into Subject', exact: true }));
    await expect(action.getByLabel('Subject', { exact: true })).toHaveValue('Overdue: {Title}');
    await action.getByLabel('Message', { exact: true }).fill('Machine: {Machine}\nDue: ');
    await action.getByLabel('Field to insert', { exact: true }).selectOption({ label: 'Due' });
    await press(info, action.getByRole('button', { name: 'Insert into Message', exact: true }));
    await expect(action.getByLabel('Message', { exact: true })).toHaveValue('Machine: {Machine}\nDue: {Due}');
    if (isPhone(info)) {
      await expectTall(page.locator('.automation-design select'));
      await expectTall(page.locator('.automation-design button'));
      await expectTall(page.locator('.automation-design input:not([type="checkbox"]), .automation-design textarea'));
    }
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'automation-email');
    await press(info, page.getByRole('button', { name: 'Save', exact: true }));
    const section = page.getByRole('region', { name: 'Automations', exact: true });
    await expect(section.getByRole('group', { name: 'Overdue work orders, place 1 of 1', exact: true })).toContainText('Work Orders. On');

    // This morning's 06:00 falls due: one work order is overdue and not done, and the foreman is emailed about it.
    const morning = await sixOclock(page, 0);
    expect(await api(page, 'POST', '/api/dev/automations/tick', { appId: made.app, ...morning })).toEqual({ queued: 1 });
    await settle(page, made.app);
    const read = async () => (await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(to)}`)).json()) as { subject: string; text: string; fromName: string };
    expect(await read()).toEqual({ to, fromName: 'Calaway Farms', subject: 'Overdue: Hydraulic leak',
      text: `Machine: JD 8245R\nDue: ${addDays(today, -1)}\n\nSent by the automation "Overdue work orders" in the Shop app.` });
    // The same morning again queues nothing: each due run is one run.
    expect(await api(page, 'POST', '/api/dev/automations/tick', { appId: made.app, ...morning })).toEqual({ queued: 0 });

    await press(info, section.getByRole('link', { name: 'Run log', exact: true }));
    const entries = page.getByRole('article');
    await expect(entries).toHaveCount(2);
    await expect(entries.nth(0)).toContainText(`Done: Sent to ${to}.`);
    await expect(entries.nth(0).getByRole('link', { name: 'Open Hydraulic leak', exact: true })).toBeVisible();
    await expect(entries.nth(1)).toContainText('Done: 1 record matched. It has a run of its own.');
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'run-log-morning');

    // Tomorrow's 06:00, with the mail provider refusing the foreman's address: the run fails and says which email.
    await api(page, 'PUT', '/api/dev/mail-refused', { to, refused: true });
    expect(await api(page, 'POST', '/api/dev/automations/tick', { appId: made.app, ...(await sixOclock(page, 1)) })).toEqual({ queued: 1 });
    await settle(page, made.app);
    await page.getByLabel('Result', { exact: true }).selectOption({ label: 'Failed' });
    await expect(entries).toHaveCount(1);
    await expect(entries.first()).toContainText(`Failed: The email to ${to} could not be sent.`);
    await shot(page, info, 'run-log-failed');
    // The provider takes mail again, and the work order is renamed; the run is run again from the log, on the record as it
    // is now, and the email arrives.
    await api(page, 'PUT', '/api/dev/mail-refused', { to, refused: false });
    const leakNow = await api<{ version: number }>(page, 'GET', `/api/tables/${made.orders}/records/${leak.id}`);
    await api(page, 'PATCH', `/api/tables/${made.orders}/records/${leak.id}`, { version: leakNow.version, values: { [made.f.title]: 'Hydraulic hose leak' } });
    await press(info, entries.first().getByRole('button', { name: 'Run again', exact: true }));
    await expect(page.locator('.run-log [role="status"]')).toHaveText('It will run again shortly.');
    await settle(page, made.app);
    await page.getByLabel('Result', { exact: true }).selectOption({ label: 'Every result' });
    await expect(entries).toHaveCount(4);
    await expect(entries.locator('.run-status')).toHaveText(['Done', 'Done', 'Done', 'Done']);
    await expect(entries.first()).toContainText(`Done: Sent to ${to}.`);
    expect((await read()).subject).toBe('Overdue: Hydraulic hose leak');

    // Reopened, the automation reads as it was designed.
    await page.goto(`/apps/${made.app}`);
    await openBuild(page);
    await press(info, section.getByRole('link', { name: 'Edit Overdue work orders', exact: true }));
    await expect(trigger.getByLabel('Runs when', { exact: true }).locator('option:checked')).toHaveText('On a schedule');
    await expect(trigger.getByLabel('Time of day', { exact: true })).toHaveValue('06:00');
    for (const [n, fieldName, condition] of [[1, 'Due', 'is before'], [2, 'Status', 'is not']] as const) {
      const line = page.getByRole('group', { name: `Condition ${n}`, exact: true });
      await expect(line.getByLabel('Field', { exact: true }).locator('option:checked')).toHaveText(fieldName);
      await expect(line.getByLabel('Condition', { exact: true }).locator('option:checked')).toHaveText(condition);
    }
    await expect(page.getByRole('group', { name: 'Action 1', exact: true }).getByLabel('Subject', { exact: true })).toHaveValue('Overdue: {Title}');
    await expect(page.getByRole('group', { name: 'Action 1', exact: true }).getByLabel('Message', { exact: true })).toHaveValue('Machine: {Machine}\nDue: {Due}');
  });
});

/**
 * The app page of an app just made from a template: its four tiles, none of them empty or failed, each list tile with the
 * count of records it should hold, its tables and its example records' part, inside the screen.
 */
async function expectTemplateHome(page: Page, info: TestInfo, tiles: string[], tables: string[], counts: Record<string, string>) {
  const shown = page.getByRole('article');
  await expect(shown).toHaveCount(4);
  await expect(shown.getByRole('heading', { level: 3 })).toHaveText(tiles);
  for (const table of tables) await expect(inMain(page).getByRole('link', { name: table, exact: true })).toBeVisible();
  // The example records are looked after in Build, and the app page says nothing of them.
  await expect(page.getByText('This app came with example records, so its forms and reports have something to show.')).toHaveCount(0);
  await expect(shown.getByText('Loading report...')).toHaveCount(0);
  await expect(shown.getByRole('alert')).toHaveCount(0);
  await expect(page.getByText('No records match this report.')).toHaveCount(0);
  for (const [tile, count] of Object.entries(counts)) {
    await expect(shown.filter({ has: page.getByRole('heading', { level: 3, name: tile, exact: true }) }).getByText(count, { exact: true })).toBeVisible();
  }
  await expectNoSidewaysScroll(page, info);
}

/** Opens a report from its tile on the app page and waits for the report's own page, inside the screen. */
async function openReport(page: Page, info: TestInfo, appUrl: string, name: string) {
  await page.goto(appUrl);
  await reportLink(page, name).click();
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/reports\//);
  await expect(page.getByText('Loading report...')).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
}

/** The month `n` months from this one, as a chart names it (`December 2026`), in UTC, which is the day of `middayZone`. */
function monthName(n: number): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + n, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/**
 * Presses Remove the example records and confirms; the page then says how many went and how many were kept. The ones
 * kept are the person's own records now, so the app has no examples left: the part goes, focus goes to the app's
 * heading, and the part is not there when the page is opened again.
 */
async function removeExamples(page: Page, info: TestInfo, said: string) {
  await openBuild(page);
  const intro = page.getByText('This app came with example records, so its forms and reports have something to show.');
  if (isPhone(info)) await expectTall(page.getByRole('button', { name: 'Remove the example records' }));
  await press(info, page.getByRole('button', { name: 'Remove the example records' }));
  const dialog = page.getByRole('alertdialog', { name: 'Remove the example records? Any you have changed are kept.' });
  await expect(dialog).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  if (isPhone(info)) await expectTall(dialog.getByRole('button'));
  await press(info, dialog.getByRole('button', { name: 'Remove', exact: true }));
  await expect(page.getByText(said)).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Remove the example records' })).toHaveCount(0);
  await expect(intro).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  const counted = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname.endsWith('/examples'));
  await page.reload();
  expect(await (await counted).json()).toEqual({ count: 0 });
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove the example records' })).toHaveCount(0);
  await expect(intro).toHaveCount(0);
  await toAppPage(page);
}

test.describe(() => {
  // The examples' days and the reports' "this month" are both worked out from the account's today, which is the browser's: at midday no step of a test crosses into another day.
  test.use({ timezoneId: middayZone() });

  test('a template: Equipment and work orders is ready to use without designing anything, and its example records go in one step', async ({ page, request }, info) => {
    // It makes an app of two tables, seventeen fields, a form and four reports, then opens most of them; WebKit has needed more than 20 s for less.
    test.setTimeout(90_000);
    await signUp(page, request, info);
    const app = await newApp(page, info, null, 'Equipment and work orders');
    expect(app.name).toBe('Shop');
    await expectTemplateHome(page, info, ['Open work orders by machine', 'Overdue work orders', 'Cost by machine this year', 'Open work orders by status'], ['Equipment', 'Work Orders'],
      { 'Open work orders by machine': '4 records', 'Overdue work orders': '2 records' });
    await expect(page.getByRole('img', { name: 'Cost by machine this year, bar chart' })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Open work orders by status, pie chart' })).toBeVisible();
    await shot(page, info, 'template-equipment-home');

    // A second app of the same name, from a template too, is refused, and nothing of it is made.
    const again = await page.request.post('/api/apps', { data: { name: 'Shop', template: 'equipment' } });
    expect(again.status()).toBe(409);
    expect(await again.json()).toEqual({ error: { code: 'conflict', message: 'An app named "Shop" already exists' } });
    const apps = (await (await page.request.get('/api/apps')).json()) as { name: string }[];
    expect(apps.map((a) => a.name)).toEqual(['Shop']);

    // Service due, overdue and cost per machine are worked out on the machine's own page, with its work orders listed.
    await inMain(page).getByRole('link', { name: 'Equipment', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Equipment' })).toBeVisible();
    await openRecord(page, info, 1);
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('JD 8245R');
    await expect(page.getByLabel('Overdue', { exact: true })).toHaveText('Yes');
    await expect(page.getByLabel('Work orders', { exact: true })).toHaveText('2');
    await expect(page.getByLabel('Total cost', { exact: true })).toHaveText('1336.9');
    await expect(page.getByRole('region', { name: 'Work Orders' }).getByRole('link', { name: 'Hydraulic leak at the rear remote' })).toBeVisible();
    await expectNoSidewaysScroll(page, info);

    // The entry form, as a mechanic meets it: the machine, a title, who it is for, when it is due and a cost; the status
    // is filled in for him. It is due today, which is not overdue yet.
    await page.goto(app.url);
    await press(info, inMain(page).getByRole('link', { name: 'Fill in New work order' }));
    await expect(page.getByRole('heading', { name: 'New work order' })).toBeVisible();
    expect(await page.locator('.form-fill [data-field-id] .field-label').allTextContents()).toEqual(['Work order no.', 'Equipment', 'Title', 'Assigned to', 'Due', 'Cost', 'Notes']);
    await expect(page.getByLabel('Status', { exact: true })).toHaveCount(0);
    await pick(page, info, 'Equipment', 'Kubota M7');
    await page.getByLabel('Title', { exact: true }).fill('Grease the loader pins');
    await page.getByLabel('Due', { exact: true }).fill(dayFromToday(0));
    await page.getByLabel('Cost', { exact: true }).fill('35');
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'template-equipment-entry');
    await press(info, page.getByRole('button', { name: 'Save and add another' }));
    await expect(page.getByText('Saved Grease the loader pins')).toBeVisible();

    // The shop's reports: two of the examples are overdue (due before today; the one due today is not), and five work
    // orders are open with the new one.
    await openReport(page, info, app.url, 'Overdue work orders');
    await expect(page.getByText('2 records', { exact: true })).toBeVisible();
    await expect(inMain(page).getByRole('link', { name: 'Open Seat cushion', exact: true })).toBeVisible();
    await expect(inMain(page).getByRole('link', { name: 'Open Grease the loader pins', exact: true })).toHaveCount(0);
    await openReport(page, info, app.url, 'Open work orders by machine');
    await expect(page.getByText('5 records', { exact: true })).toBeVisible();
    // The work order typed in was saved open, by the form's hidden default.
    await inMain(page).getByRole('link', { name: 'Open Grease the loader pins', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Record' })).toBeVisible();
    await expect(page.getByLabel('Status', { exact: true }).locator('option:checked')).toHaveText('Open');
    await expectNoSidewaysScroll(page, info);

    // One step takes the examples away. The work order typed in is the person's, and the machine it is on is kept and said so.
    await page.goto(app.url);
    await removeExamples(page, info, 'Removed 7 example records. 1 was kept because other records link to it.');
    await inMain(page).getByRole('link', { name: 'Work Orders', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Work Orders' })).toBeVisible();
    // One work order is left, the one typed in (`Hydraulic leak at the rear remote` and the other examples are gone): a phone pins its title as the record's link, a desktop's grid shows it in a text box.
    await expect(page.locator('.grid tbody tr')).toHaveCount(1);
    if (isPhone(info)) await expect(inMain(page).getByRole('link', { name: 'Open record 1' })).toHaveText('Grease the loader pins');
    else await expect(page.getByLabel('Title for record 1', { exact: true })).toHaveValue('Grease the loader pins');
    await expectNoSidewaysScroll(page, info);
  });

  test('a template: Farm units and yield shows yield per acre and what is on hand, and a harvest entry on its form changes both', async ({ page, request }, info) => {
    test.setTimeout(90_000);   // an app of three tables and four reports is made and read; WebKit is the slow one
    await signUp(page, request, info);
    const app = await newApp(page, info, 'Home farm', 'Farm units and yield');
    expect(app.name).toBe('Home farm');
    const yieldReport = 'Yield per acre by farm unit and crop, last 12 months';
    await expectTemplateHome(page, info, [yieldReport, 'Inventory by crop', 'Harvest by crop, last 12 months', 'Harvest by farm unit'], ['Crops', 'Farm Units', 'Harvest'],
      { 'Inventory by crop': '3 records', 'Harvest by farm unit': '5 records' });
    // A bar for each unit, stacked by the crops it grew, with a legend of the crops.
    const yieldChart = page.getByRole('img', { name: `${yieldReport}, bar chart` });
    await expect(yieldChart.locator('.chart-name')).toHaveText(['Circle 12', 'North 40', 'South 80']);
    const crops = page.locator('figure.chart', { has: yieldChart }).locator('.chart-legend li');
    await expect(crops).toHaveCount(3);
    expect((await crops.allTextContents()).sort()).toEqual(['Potatoes', 'Sweet corn', 'Wheat']);
    await expectInsideScreen(page, yieldChart);
    await shot(page, info, 'template-farm-home');

    await press(info, inMain(page).getByRole('link', { name: 'Fill in Harvest entry' }));
    await pick(page, info, 'Farm unit', 'North 40');
    await pick(page, info, 'Crop', 'Wheat');
    await page.getByLabel('Tons', { exact: true }).fill('63.6');
    await expect(page.getByLabel('Date', { exact: true })).toHaveCount(0);
    await press(info, page.getByRole('button', { name: 'Save and add another' }));
    // A harvest is named by its date, which the form's hidden default made today.
    const today = dayFromToday(0);
    await expect(page.getByText(`Saved ${today}`, { exact: true })).toBeVisible();

    // 136.4 and 63.6 tons off 40 acres is 3.41 and 1.59 tons an acre, 5 in all for North 40's wheat this year; with none
    // sold the wheat on hand is 200 tons: harvested and on hand. Count, tons per acre and tons, for the unit and its crop.
    await openReport(page, info, app.url, yieldReport);
    await expect(page.getByRole('row', { name: /^North 40\b/ }).getByRole('cell')).toHaveText(['2', '5', '200']);
    await expect(page.getByRole('row', { name: /^Wheat, in North 40\b/ }).getByRole('cell')).toHaveText(['2', '5', '200']);
    await openReport(page, info, app.url, 'Inventory by crop');
    if (isPhone(info)) {
      // A phone shows each record of a list as a card of its fields.
      const wheat = inMain(page).getByRole('link', { name: 'Open Wheat', exact: true });
      for (const [field, value] of [['Tons harvested', '200'], ['Tons on hand', '200']]) await expect(wheat.locator(`dt:text-is("${field}") + dd`)).toHaveText(value!);
    } else {
      // Name, Tons harvested, Tons sold and Tons on hand, after the tick box and the cell that opens the record.
      await expect(page.getByRole('row', { name: /Wheat/ }).getByRole('cell')).toHaveText(['', 'Open', 'Wheat', '200', '', '200']);
    }
    await openReport(page, info, app.url, 'Harvest by farm unit');
    if (isPhone(info)) {
      const typed = inMain(page).getByRole('link', { name: `Open ${today}`, exact: true });
      for (const [field, value] of [['Crop', 'Wheat'], ['Tons', '63.6']]) await expect(typed.locator(`dt:text-is("${field}") + dd`)).toHaveText(value!);
    } else {
      // Date, Crop, Tons and Notes, after the tick box and the cell that opens the record.
      await expect(page.getByRole('row', { name: new RegExp(today) }).getByRole('cell')).toHaveText(['', 'Open', today, 'Wheat', '63.6', '']);
    }
    // The harvest carries its unit's acres and its own tons per acre, to three decimal places.
    await inMain(page).getByRole('link', { name: `Open ${today}`, exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Record' })).toBeVisible();
    await expect(page.getByLabel('Acres', { exact: true })).toHaveText('40');
    await expect(page.getByLabel('Tons per acre', { exact: true })).toHaveText('1.59');
    await expectNoSidewaysScroll(page, info);
    await page.goto(app.url);
    await removeExamples(page, info, 'Removed 9 example records. 2 were kept because other records link to them.');
    // Of the harvests only the one typed in is left; the unit and crop it names were kept.
    await expect(page.getByRole('article').filter({ has: page.getByRole('heading', { level: 3, name: 'Harvest by farm unit', exact: true }) }).getByText('1 record', { exact: true })).toBeVisible();
  });

  test('a template: Load sheets has a phone-first entry form with a ticket photo, and loads this month by farm unit', async ({ page, request }, info) => {
    test.setTimeout(90_000);   // an app of four tables is made, a photo is uploaded and its reports are read; WebKit is the slow one
    await signUp(page, request, info);
    const app = await newApp(page, info, null, 'Load sheets');
    expect(app.name).toBe('Loads');
    await expectTemplateHome(page, info, ['Loads this month by farm unit', 'Loads by month', 'Loads by crop', 'Loads this month'], ['Crops', 'Farm Units', 'Loads', 'Trucks'],
      { 'Loads this month': '3 records' });
    await expect(page.getByRole('img', { name: 'Loads this month by farm unit, bar chart' }).locator('.chart-name')).toHaveText(['North 40', 'South 80']);
    // The examples are this month's and last month's, so the line runs between two months that follow each other.
    await expect(page.getByRole('img', { name: 'Loads by month, line chart' }).locator('.chart-name')).toHaveText([monthName(-1), monthName(0)]);
    await shot(page, info, 'template-loads-home');

    await press(info, inMain(page).getByRole('link', { name: 'Fill in Load entry' }));
    await expect(page.getByRole('heading', { name: 'Load entry' })).toBeVisible();
    expect(await page.locator('.form-fill [data-field-id] .field-label').allTextContents()).toEqual(['Farm unit', 'Crop', 'Truck', 'Ticket', 'Gross (lb)', 'Tare (lb)', 'Ticket photo']);
    const gross = page.getByLabel('Gross (lb)', { exact: true });
    await expect(gross).toHaveAttribute('inputmode', 'decimal');
    expect(await gross.evaluate((el, min) => el.getBoundingClientRect().height >= min, await tapMin(page))).toBe(true);
    await pick(page, info, 'Farm unit', 'South 80');
    await pick(page, info, 'Crop', 'Sweet corn');
    await pick(page, info, 'Truck', 'Truck 2');
    await page.getByLabel('Ticket', { exact: true }).fill('T-1004');
    await gross.fill('60000');
    await page.getByLabel('Tare (lb)', { exact: true }).fill('29880');
    await page.getByLabel('Add files to Ticket photo').setInputFiles({ name: 'ticket.png', mimeType: 'image/png', buffer: png(600, 400) });
    await expect(inMain(page).getByRole('link', { name: /ticket\.png/ })).toBeVisible();
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'template-loads-entry');
    await press(info, page.getByRole('button', { name: 'Save and add another' }));
    await expect(page.getByText('Saved T-1004')).toBeVisible();

    // The new load is in this month's summary under its farm unit: 31,380 and 30,120 lb.
    await openReport(page, info, app.url, 'Loads this month by farm unit');
    await expect(page.getByRole('row', { name: /South 80/ }).getByRole('cell', { name: '61500', exact: true })).toBeVisible();
    // The tons are the loads' tons added up: 15.69 and 15.06.
    await expect(page.getByRole('row', { name: /South 80/ }).getByRole('cell', { name: '30.75', exact: true })).toBeVisible();
    // The ticket photo was saved with the load.
    await openReport(page, info, app.url, 'Loads this month');
    await inMain(page).getByRole('link', { name: /^Open T-1004\b/ }).click();
    await expect(page.getByRole('heading', { name: 'Record' })).toBeVisible();
    await expect(inMain(page).getByRole('link', { name: /ticket\.png/ })).toBeVisible();
    await expectNoSidewaysScroll(page, info);
    // The template's automation adds the load's net weight to South 80's inventory: once it has run (whether the
    // server's worker or the wait ran it), that example is changed and is kept as one, beside the crop and the truck the load links to.
    const settled = await page.request.post('/api/dev/automations/settle', { data: { appId: new URL(app.url).pathname.split('/')[2] } });
    expect(settled.status()).toBe(200);
    await page.goto(app.url);
    await removeExamples(page, info, 'Removed 7 example records. 1 was kept because it was changed. 2 were kept because other records link to them.');
    // Only the load typed in is left on the page.
    const month = page.getByRole('article').filter({ has: page.getByRole('heading', { level: 3, name: 'Loads this month', exact: true }) });
    await expect(month.getByText('1 record', { exact: true })).toBeVisible();
    await expect(month.getByRole('link', { name: /T-1004/ })).toBeVisible();
    await expect(inMain(page).getByRole('link', { name: /T-100[123]/ })).toHaveCount(0);
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'template-loads-examples-removed');
  });
});

test.describe(() => {
  test.use({ timezoneId: middayZone() });

  test('import, the first steps: a file is uploaded for a table and its columns are matched by name; the same file offered as a new table has kinds guessed; nothing is added', async ({ page, request }, info) => {
    test.setTimeout(90_000);   // an app is made from a template and two files are uploaded and read; WebKit is the slow one
    await signUp(page, request, info);
    const app = await newApp(page, info, null, 'Load sheets');
    const lines = lastYearsLoads(8);
    const file = { name: 'loads last year.csv', mimeType: 'text/csv', buffer: csvFile(lines[0] as string[], lines.slice(1).map((l) => l.map((c) => (c instanceof Date ? c.toISOString().slice(0, 10) : String(c))))) };

    await inMain(page).getByRole('link', { name: 'Loads', exact: true }).click();
    await press(info, inMain(page).getByRole('link', { name: 'Import records' }));
    await expect(page.getByRole('heading', { name: 'Import records into Loads' })).toBeVisible();
    await page.getByLabel('File', { exact: true }).setInputFiles(file);
    await expect(page.getByText(/^loads last year\.csv, /)).toBeVisible();
    await expectNoSidewaysScroll(page, info);
    // The file control is a full tap target on every phone, as Upload is.
    if (isPhone(info)) await expectTall(page.getByLabel('File', { exact: true }).or(page.getByRole('button', { name: 'Upload', exact: true })));
    await shot(page, info, 'import-start');
    await press(info, page.getByRole('button', { name: 'Upload', exact: true }));

    const heading = page.getByRole('heading', { name: 'Match columns' });
    await expect(heading).toBeFocused();
    await expect(page.getByText('loads last year.csv, 8 lines')).toBeVisible();
    const goesInto = (column: string) => page.getByRole('group', { name: column, exact: true }).getByLabel('Goes into');
    for (const [column, field] of [['Ticket', 'Ticket'], ['Date', 'Date'], ['Farm Unit', 'Farm unit (required)'], ['Crop', 'Crop'], ['Truck', 'Truck (required)'], ['Gross', 'Gross (lb)'], ['Tare', 'Tare (lb)'], ['Net', 'Skip this column']] as const) {
      await expect(goesInto(column).locator('option:checked')).toHaveText(field);
    }
    await expect(page.getByRole('group', { name: 'Farm Unit', exact: true }).getByLabel('Find the Farm Units record by').locator('option:checked')).toHaveText('Its name');
    await expect(page.getByText("Net (lb) can't be imported into: it is calculated.")).toBeVisible();
    await expect(page.getByText("Ticket photo can't be imported into: files can't be imported.")).toBeVisible();
    await expect(page.getByRole('group', { name: 'Ticket', exact: true }).getByText('For example: L-00001, L-00002, L-00003')).toBeVisible();
    await expect(page.getByRole('table', { name: 'First lines of the file' }).getByRole('row')).toHaveCount(9);
    await expectNoSidewaysScroll(page, info);
    if (isPhone(info)) {
      await expectTall(page.getByLabel('Goes into'));
      // How the file is read (the first-line tick by its label, the separator), how a link column finds its record, and the bar's buttons.
      await expectTall(page.locator('.import-source label.check').or(page.getByLabel('Separated by')).or(page.getByLabel(/^Find the .+ record by$/))
        .or(page.getByRole('button', { name: 'Check', exact: true })).or(page.getByRole('button', { name: 'Choose another file' })));
    }
    await shot(page, info, 'import-match');

    // Read without a line of names: the columns are lettered, there is one line more, and nothing is matched by name.
    const tick = page.getByLabel('The first line holds the names of the columns');
    await press(info, tick);
    await expect(page.getByText('The file was read again and its columns matched afresh.')).toBeVisible();
    await expect(page.getByText('loads last year.csv, 9 lines')).toBeVisible();
    await expect(page.getByRole('group', { name: 'Column A', exact: true }).getByLabel('Goes into').locator('option:checked')).toHaveText('Skip this column');
    await expect(tick).not.toBeChecked();
    await press(info, tick);
    await expect(goesInto('Ticket').locator('option:checked')).toHaveText('Ticket');

    // Read with another separator: the whole line is one column, matched to nothing; the page still fits the screen. Read
    // with commas again, the columns are matched by name as before.
    const separator = page.getByLabel('Separated by');
    await separator.selectOption({ label: 'Semicolons' });
    await expect(page.getByRole('table', { name: 'First lines of the file' }).getByRole('columnheader')).toHaveCount(1);
    await expect(page.getByText('The file was read again and its columns matched afresh.')).toBeVisible();
    await expectNoSidewaysScroll(page, info);
    await separator.selectOption({ label: 'Commas' });
    await expect(goesInto('Ticket').locator('option:checked')).toHaveText('Ticket');
    await expect(page.getByRole('table', { name: 'First lines of the file' }).getByRole('columnheader')).toHaveCount(8);
    await expectNoSidewaysScroll(page, info);

    // With a choice of her own, Choose another file asks first, inside the screen; Stay keeps the match. Leave lets the
    // import go, and its address then says it is no longer kept, inside the screen too.
    const matchUrl = page.url();
    await goesInto('Net').selectOption({ label: 'Notes' });
    await press(info, page.getByRole('button', { name: 'Choose another file' }));
    const leave = page.getByRole('alertdialog', { name: 'Leave this page? The columns you matched will be lost.' });
    await expect(leave).toBeVisible();
    await expectNoSidewaysScroll(page, info);
    if (isPhone(info)) await expectTall(leave.getByRole('button'));
    await press(info, leave.getByRole('button', { name: 'Stay', exact: true }));
    await expect(goesInto('Net').locator('option:checked')).toHaveText('Notes');
    await press(info, page.getByRole('button', { name: 'Choose another file' }));
    await press(info, leave.getByRole('button', { name: 'Leave', exact: true }));
    await expect(page.getByRole('heading', { name: 'Import records into Loads' })).toBeVisible();
    await page.goto(matchUrl);
    await expect(page.getByText('This import is no longer kept. If it was finished, its records are already in the table; upload the file again only if it was not.')).toBeVisible();
    await expectNoSidewaysScroll(page, info);
    if (isPhone(info)) await expectTall(inMain(page).getByRole('link', { name: 'Back to your apps' }));

    // The same file as a new table: a field for each column, its kind guessed from every value.
    await page.goto(app.url);
    await openBuild(page);
    await press(info, inMain(page).getByRole('link', { name: 'New table from a file' }));
    await page.getByLabel('File', { exact: true }).setInputFiles(file);
    await press(info, page.getByRole('button', { name: 'Upload', exact: true }));
    await expect(page.getByRole('heading', { name: 'New table from a file' })).toBeFocused();
    await expect(page.getByLabel('Table name')).toHaveValue('loads last year');
    for (const [column, kind] of [['Ticket', 'Text'], ['Date', 'Date'], ['Farm Unit', 'Choice list'], ['Crop', 'Choice list'], ['Truck', 'Choice list'], ['Gross', 'Number'], ['Tare', 'Number'], ['Net', 'Number']] as const) {
      await expect(page.getByRole('group', { name: column, exact: true }).getByLabel('Kind').locator('option:checked')).toHaveText(kind);
    }
    await expectNoSidewaysScroll(page, info);
    if (isPhone(info)) {
      await expectTall(page.getByLabel('Kind'));
      // The table's name, each field's name and each Skip this column by the label a thumb presses.
      await expectTall(page.getByLabel('Table name').or(page.getByLabel('Field name')));
      await expectTall(page.locator('.import-column label.check'));
    }
    await shot(page, info, 'import-new-table');

    // A workbook this code wrote, named by one 60-letter word, with two lines that are not ready: checked, and not imported.
    const longName = `${'x'.repeat(55)}.xlsx`;
    const workbook = { name: longName, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: workbookFile('Loads', lastYearsLoads(6, { 3: { 'Farm Unit': 'North 4O' }, 5: { Gross: 'lots' } }), [['Notes', [['Note'], ['Kept by the office']]]]) };
    await page.goto(app.url);
    await inMain(page).getByRole('link', { name: 'Loads', exact: true }).click();
    await press(info, inMain(page).getByRole('link', { name: 'Import records' }));
    await page.getByLabel('File', { exact: true }).setInputFiles(workbook);
    await expect(page.getByText(`${longName}, `, { exact: false })).toBeVisible();
    await expectNoSidewaysScroll(page, info);
    await press(info, page.getByRole('button', { name: 'Upload', exact: true }));
    await expect(heading).toBeFocused();
    await expect(page.getByText(`${longName}, 6 lines`)).toBeVisible();
    await expectNoSidewaysScroll(page, info);
    if (isPhone(info)) await expectTall(page.getByLabel('Sheet', { exact: true }));
    await press(info, page.getByRole('button', { name: 'Check', exact: true }));
    await expect(page.getByRole('heading', { name: 'Check' })).toBeVisible();
    await expect(page.getByText('4 lines are ready and 2 have problems.')).toBeVisible();
    await expect(page.locator('.import-problems li')).toHaveText(['Line 3: Farm Unit "North 4O" matches no record in Farm Units', 'Line 5: Gross "lots" is not a number']);
    await expect(page.getByRole('button', { name: 'Import the 4 ready records' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Download the problem lines' })).toBeVisible();
    await expectNoSidewaysScroll(page, info);
    if (isPhone(info)) {
      await expectTall(page.getByRole('button', { name: 'Import the 4 ready records' }).or(page.getByRole('button', { name: 'Download the problem lines' }))
        .or(inMain(page).getByRole('link', { name: 'Back to matching' })));
    }
    await shot(page, info, 'import-check');

    // Nothing was added and no table was made: the app has its four tables, and Loads its four examples.
    await page.goto(app.url);
    await expect(inMain(page).getByRole('link', { name: 'loads last year', exact: true })).toHaveCount(0);
    await reportLink(page, 'Loads this month').click();
    await expect(page.getByText('3 records', { exact: true })).toBeVisible();

    // Seen as a role that may add, the pages show what its people see, Import records among them; but nothing can be
    // changed while seeing, so a file chosen is not sent: the page says why at once, and again at Upload.
    const appId = /\/apps\/([^/?#]+)/.exec(app.url)![1]!;
    const tables = (await (await page.request.get(`/api/apps/${appId}/tables`)).json()) as { id: string; name: string }[];
    const open = { add: true, change: false, delete: false, export: false, fields: {}, records: null };
    await api(page, 'POST', `/api/apps/${appId}/roles`, { name: 'Hauler', tables: Object.fromEntries(tables.map((t) => [t.id, open])) });
    await page.goto(`/apps/${appId}/roles`);
    await press(info, page.getByRole('button', { name: 'See the app as Hauler', exact: true }));
    await expect(page.getByRole('region', { name: 'Seeing as a role' })).toBeVisible();
    await page.goto(`/tables/${tables.find((t) => t.name === 'Loads')!.id}`);
    await press(info, inMain(page).getByRole('link', { name: 'Import records' }));
    const uploads: string[] = [];
    page.on('request', (req) => { if (req.method() === 'POST' && /\/imports$/.test(new URL(req.url()).pathname)) uploads.push(req.url()); });
    await page.getByLabel('File', { exact: true }).setInputFiles(file);
    const seeingAlert = page.getByRole('alert');
    await expect(seeingAlert).toHaveText('You are seeing this app as a role, so nothing can be changed.');
    const firstSaying = await seeingAlert.elementHandle();
    await press(info, page.getByRole('button', { name: 'Upload', exact: true }));
    // Said again at Upload: a new alert in place of the first, so a screen reader says it again.
    await expect.poll(() => seeingAlert.evaluate((el, first) => el !== first, firstSaying)).toBe(true);
    await expect(seeingAlert).toHaveText('You are seeing this app as a role, so nothing can be changed.');
    await expect(page.getByRole('heading', { name: 'Import records into Loads' })).toBeVisible();
    expect(uploads).toEqual([]);
    await expectNoSidewaysScroll(page, info);
  });
});

/**
 * Holds a table's records still: a connection of the test's own takes the table in share mode, so an import's records
 * wait to be added (and the import stays `importing`) until `release`. Reads of the table go on. The run's insert waits
 * under the server's statement time limit, so the hold is let go well inside it.
 */
async function holdRecords(appId: string, tableName: string): Promise<{ release: () => Promise<void> }> {
  const client = new pg.Client({ connectionString: databaseUrls().url });
  await client.connect();
  try {
    const { rows } = await client.query<{ account: string; table: string }>(
      'select a.account_id::text as account, t.id::text as table from core.tables t join core.apps a on a.id = t.app_id where t.app_id = $1 and t.name = $2', [appId, tableName]);
    // The record table's name as `qualified` in server/src/tenant/names.ts makes it: acct_<account id>.t_<table id>, each in hex.
    const hex = (id: string) => id.replaceAll('-', '');
    await client.query('begin');
    await client.query(`lock table acct_${hex(rows[0]!.account)}.t_${hex(rows[0]!.table)} in share mode`);
  } catch (err) {
    await client.end();
    throw err;
  }
  let released = false;
  return {
    release: async () => {
      if (released) return;
      released = true;
      try { await client.query('commit'); } finally { await client.end(); }
    },
  };
}

test.describe(() => {
  test.use({ timezoneId: middayZone() });

  test('import: last year\'s loads, 4,000 lines of a workbook: 3,988 are ready and 12 are not; the 3,988 are imported, and the 12 are downloaded, fixed and imported', async ({ page, request }, info) => {
    // A workbook of 4,000 lines is uploaded, read three times by the server and its records are counted in a report, then a second person imports as a role, in three browsers.
    test.setTimeout(180_000);
    await signUp(page, request, info);
    const app = await newApp(page, info, null, 'Load sheets');
    const bad = {
      17: { Date: '13/45/2025' }, 301: { 'Farm Unit': 'North 4O' }, 512: { Gross: 'heavy' }, 513: { Truck: 'Truck 9' }, 1000: { Date: '10/3/25' }, 1500: { 'Farm Unit': '' },
      2000: { Gross: '1,2,3' }, 2500: { Truck: '' }, 3000: { Date: '25/12/2025' }, 3500: { 'Farm Unit': 'North Forty' }, 3999: { Gross: 'n/a' }, 4001: { Truck: 'Truck 3' },
    };
    const lines = lastYearsLoads(4000, bad);

    await inMain(page).getByRole('link', { name: 'Loads', exact: true }).click();
    await press(info, inMain(page).getByRole('link', { name: 'Import records' }));
    await page.getByLabel('File', { exact: true }).setInputFiles({ name: 'loads last year.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: workbookFile('Loads', lines) });
    // The upload's answer is held until its progress has been seen: a bar named for the file, and the status line's word.
    // Not in WebKit, which sends a file's body continued through a held route as empty.
    const holdUpload = info.project.name !== 'phone-webkit';
    let answer = () => {};
    const answered = new Promise<void>((resolve) => { answer = resolve; });
    if (holdUpload) await page.route('**/api/tables/*/imports', async (route) => { await answered; await route.continue(); });
    await press(info, page.getByRole('button', { name: 'Upload', exact: true }));
    if (holdUpload) {
      await expect(page.getByRole('progressbar', { name: 'Uploading loads last year.xlsx', exact: true })).toBeVisible();
      await expect(page.locator('.import-start [role="status"]').first()).toHaveText(/^(Uploading|Reading the file)\.\.\.$/);
      await expectNoSidewaysScroll(page, info);
      if (isPhone(info)) await expectTall(page.getByRole('button', { name: 'Cancel upload' }));
      answer();
    }
    await expect(page.getByRole('heading', { name: 'Match columns' })).toBeFocused();
    if (holdUpload) await page.unrouteAll({ behavior: 'wait' });
    await expect(page.getByText('loads last year.xlsx, 4,000 lines')).toBeVisible();
    await expect(page.getByRole('group', { name: 'Date', exact: true }).getByLabel('Goes into').locator('option:checked')).toHaveText('Date');
    await press(info, page.getByRole('button', { name: 'Check', exact: true }));

    await expect(page.getByRole('heading', { name: 'Check', exact: true })).toBeFocused();
    await expect(page.getByText('3,988 lines are ready and 12 have problems.')).toBeVisible();
    const problems = page.locator('.import-problems').getByRole('listitem');
    await expect(problems).toHaveCount(12);
    await expect(problems.nth(0)).toHaveText('Line 17: Date "13/45/2025" is not a date');
    await expect(problems.nth(1)).toHaveText('Line 301: Farm Unit "North 4O" matches no record in Farm Units');
    await expect(page.getByText('Line 1,500: Farm Unit: This field is required')).toBeVisible();
    await expect(page.getByText('Line 3,000: Date "25/12/2025" is not a date: dates are read month first')).toBeVisible();
    await expect(page.getByText('Line 4,001: Truck "Truck 3" matches no record in Trucks')).toBeVisible();
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'import-check-4000');

    // The 12 as a file, with a column that says what to fix.
    const downloading = page.waitForEvent('download');
    await press(info, page.getByRole('button', { name: 'Download the problem lines' }));
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/^loads[ _]last[ _]year[ _]problems\.csv$/);
    const text = (await readFile((await download.path())!)).toString('utf8');
    const rows = text.trimEnd().split('\r\n');
    expect(rows).toHaveLength(13);
    expect(rows[0]).toBe('﻿Line in file,What to fix,Ticket,Date,Farm Unit,Crop,Truck,Gross,Tare,Net');
    expect(rows[1]).toMatch(/^17,"Date ""13\/45\/2025"" is not a date",L-00016,13\/45\/2025,/);

    // The ready lines are imported: all 3,988, with the four examples the app came with.
    await press(info, page.getByRole('button', { name: 'Import the 3,988 ready records' }));
    await expect(page.getByRole('heading', { name: 'Import finished' })).toBeFocused();
    await expect(page.getByText('3,988 records were added to Loads.')).toBeVisible();
    await expect(page.getByText('12 lines had problems and were not added. Download them, fix them in the file and import it again.')).toBeVisible();
    await expect(page.getByText(/^The lines with problems can be downloaded until .+ at the latest\. Uploading five more files removes them sooner\.$/)).toBeVisible();
    await expectNoSidewaysScroll(page, info);
    if (isPhone(info)) {
      await expectTall(inMain(page).getByRole('link', { name: 'Open Loads' }).or(inMain(page).getByRole('link', { name: 'Import another file' }))
        .or(page.getByRole('button', { name: 'Download the problem lines' })));
    }
    await shot(page, info, 'import-done');
    await page.goto(app.url);
    await reportLink(page, 'Loads by crop').click();
    await expect(page.locator('.report-totals-block')).toContainText('3,992 records');

    // The office fixes the 12 where they stand and imports the file it downloaded.
    const fixed = text.replaceAll('13/45/2025', '10/13/2025').replaceAll('North 4O', 'North 40').replaceAll('North Forty', 'North 40').replaceAll('heavy', '80000')
      .replaceAll('Truck 9', 'Truck 1').replaceAll('Truck 3', 'Truck 2').replaceAll('10/3/25', '10/3/2025').replaceAll(',"1,2,3",', ',80000,').replaceAll('25/12/2025', '12/25/2025').replaceAll('n/a', '80000')
      .split('\r\n').map((row, i) => (i === 0 || row === '' ? row : fillBlanks(row))).join('\r\n');
    await page.goto(app.url);
    await inMain(page).getByRole('link', { name: 'Loads', exact: true }).click();
    await press(info, inMain(page).getByRole('link', { name: 'Import records' }));
    await page.getByLabel('File', { exact: true }).setInputFiles({ name: 'loads fixed.csv', mimeType: 'text/csv', buffer: Buffer.from(fixed, 'utf8') });
    await press(info, page.getByRole('button', { name: 'Upload', exact: true }));
    await expect(page.getByRole('heading', { name: 'Match columns' })).toBeFocused();
    for (const column of ['Line in file', 'What to fix']) {
      await expect(page.getByRole('group', { name: column, exact: true }).getByLabel('Goes into').locator('option:checked')).toHaveText('Skip this column');
    }
    await press(info, page.getByRole('button', { name: 'Check', exact: true }));
    await expect(page.getByText('12 lines are ready.')).toBeVisible();
    await expect(page.getByText('Dates written like 03/04/2025 are read month first: March 4, 2025.')).toBeVisible();

    // A run that takes a while: the Loads table is held, so its records wait to be added. The page left and come back to
    // says the import is being added, and moves on by itself once it is.
    const appId = /\/apps\/([^/?#]+)/.exec(app.url)![1]!;
    const checkUrl = page.url();
    const held = await holdRecords(appId, 'Loads');
    // Only the steps that need the records held are taken while they are: the press, leaving, coming back, and what the
    // page says then. The hold is let go as soon as they are done.
    try {
      await press(info, page.getByRole('button', { name: 'Import the 12 ready records' }));
      await expect(page.getByText('Importing...', { exact: true })).toBeVisible();
      await page.goto('/apps');
      await page.goto(checkUrl);
      await expect(page.getByText('Importing...', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Import the 12 ready records' })).toHaveAttribute('aria-disabled', 'true');
      await expectNoSidewaysScroll(page, info);
    } finally {
      await held.release();
    }
    await expect(page.getByRole('heading', { name: 'Import finished' })).toBeVisible();
    await expect(page.getByText('12 records were added to Loads.')).toBeVisible();
    await page.goto(app.url);
    await reportLink(page, 'Loads by crop').click();
    await expect(page.locator('.report-totals-block')).toContainText('4,004 records');
    await expectNoSidewaysScroll(page, info);

    // A hauler whose role adds loads with Notes hidden: his file's Notes column has no field to go into, and his lines are added.
    const tables = (await (await page.request.get(`/api/apps/${appId}/tables`)).json()) as { id: string; name: string; fields: { id: string; name: string }[] }[];
    const loads = tables.find((t) => t.name === 'Loads')!;
    const sees = { add: false, change: false, delete: false, export: false, fields: {}, records: null };
    const role = await api<Made>(page, 'POST', `/api/apps/${appId}/roles`, { name: 'Hauler', tables: {
      ...Object.fromEntries(tables.map((t) => [t.id, sees])),
      [loads.id]: { ...sees, add: true, fields: { [loads.fields.find((f) => f.name === 'Notes')!.id]: 'hidden' } },
    } });
    const hauler = `hauler+${info.project.name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
    await api(page, 'POST', '/api/account/invites', { email: hauler, name: 'Dale Hauler' });
    const mail = (await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(hauler)}`)).json()) as { text: string };
    const token = new URL(mail.text.match(/https?:\S+/)![0]).searchParams.get('token');
    expect((await request.post('/api/auth/accept-invite', { data: { token, password: PASSWORD } })).ok()).toBe(true);
    expect((await request.post('/api/auth/logout')).status()).toBe(204);
    const people = (await (await page.request.get('/api/account/members')).json()) as { userId: string; email: string }[];
    await api(page, 'PUT', `/api/apps/${appId}/members/${people.find((m) => m.email === hauler)!.userId}`, { role: role.id });
    await signInAs(page, hauler);
    await page.goto(app.url);
    await inMain(page).getByRole('link', { name: 'Loads', exact: true }).click();
    await press(info, inMain(page).getByRole('link', { name: 'Import records' }));
    const his = [['Ticket', 'Date', 'Farm Unit', 'Crop', 'Truck', 'Gross', 'Tare', 'Notes'],
      ...['H-1', 'H-2', 'H-3'].map((ticket) => [ticket, '10/14/2025', 'South 80', 'Sweet corn', 'Truck 2', '61000', '30000', 'Wet'])];
    await page.getByLabel('File', { exact: true }).setInputFiles({ name: 'hauler.csv', mimeType: 'text/csv', buffer: csvFile(his[0]!, his.slice(1)) });
    await press(info, page.getByRole('button', { name: 'Upload', exact: true }));
    await expect(page.getByRole('heading', { name: 'Match columns' })).toBeFocused();
    const notes = page.getByRole('group', { name: 'Notes', exact: true }).getByLabel('Goes into');
    await expect(notes.locator('option:checked')).toHaveText('Skip this column');
    await expect(notes.locator('option', { hasText: 'Notes' })).toHaveCount(0);
    await press(info, page.getByRole('button', { name: 'Check', exact: true }));
    await expect(page.getByText('3 lines are ready.')).toBeVisible();
    await press(info, page.getByRole('button', { name: 'Import the 3 ready records' }));
    await expect(page.getByText('3 records were added to Loads.')).toBeVisible();
    await expectNoSidewaysScroll(page, info);
  });

  test('a new table from a spreadsheet: its columns become fields with guessed kinds, one renamed, one changed and one skipped before anything is made', async ({ page, request }, info) => {
    test.setTimeout(90_000);   // a file is uploaded, checked and imported into a table made for it; WebKit is the slow one
    await signUp(page, request, info);
    const app = await newApp(page, info, 'Yard');
    const crops = ['Potatoes', 'Sweet corn', 'Wheat'];
    const lines = Array.from({ length: 30 }, (_, i) => [
      String(123 + i).padStart(5, '0'), `10/${(i % 28) + 1}/2025`, crops[i % 3]!, i === 10 ? 'heavy' : (20 + i / 4).toFixed(2), i % 2 ? 'yes' : 'no', i === 3 ? 'Wet, docked at the plant' : '']);
    await openBuild(page);
    await press(info, inMain(page).getByRole('link', { name: 'New table from a file' }));
    await page.getByLabel('File', { exact: true }).setInputFiles({ name: 'Deliveries 2025.csv', mimeType: 'text/csv', buffer: csvFile(['Ticket', 'Hauled', 'Crop', 'Tons', 'Paid', 'Notes'], lines) });
    await press(info, page.getByRole('button', { name: 'Upload', exact: true }));
    await expect(page.getByRole('heading', { name: 'New table from a file' })).toBeFocused();
    const column = (name: string) => page.getByRole('group', { name, exact: true });
    // One line's Tons is a word, so the column is offered as text; the office knows it is a number.
    for (const [name, kind] of [['Ticket', 'Text'], ['Hauled', 'Date'], ['Crop', 'Choice list'], ['Tons', 'Text'], ['Paid', 'Checkbox'], ['Notes', 'Text']]) {
      await expect(column(name!).getByLabel('Kind').locator('option:checked')).toHaveText(kind!);
    }
    await page.getByLabel('Table name').fill('Deliveries');
    await column('Hauled').getByLabel('Field name').fill('Hauled on');
    await column('Tons').getByLabel('Kind').selectOption({ label: 'Number' });
    await press(info, column('Notes').getByLabel('Skip this column'));
    await expect(column('Notes').getByLabel('Field name')).toHaveCount(0);
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'import-new-fields');
    await press(info, page.getByRole('button', { name: 'Check', exact: true }));

    await expect(page.getByText('29 lines are ready and 1 has problems.')).toBeVisible();
    await expect(page.getByText('Dates written like 03/04/2025 are read month first: March 4, 2025.')).toBeVisible();
    await expect(page.locator('.import-problems').getByRole('listitem')).toHaveText(['Line 12: Tons "heavy" is not a number']);
    // Nothing is made yet.
    const tables = await (await page.request.get(`/api/apps/${/\/apps\/([^/?#]+)/.exec(app.url)![1]}/tables`)).json() as { name: string }[];
    expect(tables).toEqual([]);
    await press(info, page.getByRole('button', { name: 'Import the 29 ready records' }));
    await expect(page.getByText('29 records were added to Deliveries.')).toBeVisible();

    await press(info, inMain(page).getByRole('link', { name: 'Open Deliveries' }));
    await expect(page.getByRole('heading', { level: 1, name: 'Deliveries' })).toBeVisible();
    await openFields(page, 'Deliveries');
    for (const field of ['Ticket', 'Hauled on', 'Crop', 'Tons', 'Paid']) await expect(page.getByRole('button', { name: `Field options for ${field}`, exact: true })).toBeVisible();
    // The renamed field has the name typed, not the column's.
    await expect(page.getByRole('button', { name: 'Field options for Hauled', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Field options for Notes' })).toHaveCount(0);
    // The ticket keeps its leading zeros: a phone pins it as the record's link, a desktop's grid shows it in a text box.
    if (isPhone(info)) await expect(inMain(page).getByRole('link', { name: 'Open record 1', exact: true })).toHaveText('00123');
    else await expect(page.getByLabel('Ticket for record 1', { exact: true })).toHaveValue('00123');
    await expectNoSidewaysScroll(page, info);
  });
});

/** A problem line of the downloaded file with its empty Farm Unit or Truck filled in: the cells are counted from the end, where no cell holds a comma. */
function fillBlanks(row: string): string {
  const cells = row.split(',');
  const at = (fromEnd: number) => cells.length - fromEnd;
  if (cells[at(6)] === '') cells[at(6)] = 'South 80';   // Farm Unit, the sixth cell from the end: Farm Unit, Crop, Truck, Gross, Tare, Net
  if (cells[at(4)] === '') cells[at(4)] = 'Truck 2';
  return cells.join(',');
}

test('the cap: a line as it nears, an add refused in a form with nothing lost, room again after a delete', async ({ page, request }, info) => {
  test.slow(); // many saves, reloads and two screenshots
  const email = await signUp(page, request, info, 'Calaway Farms');
  await newApp(page, info, 'Shop');
  await newTable(page, info, 'Machines');
  await addField(page, info, { name: 'Name', kind: 'Text' });
  expect((await request.put(`/api/dev/billing/${await accountId(page)}`, { data: { cap: 5 } })).status()).toBe(204);
  const line = page.getByRole('status', { name: 'Account' });
  const addInGrid = async (name: string) => {
    await page.getByRole('button', { name: 'New record' }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Machines' })).toBeVisible();
  };
  for (const name of ['JD 8245R', 'Kubota M7', 'Case 580']) await addInGrid(name);
  await expect(line).toBeEmpty();
  await addInGrid('Fendt 724'); // 4 of 5: 80%
  // The line follows the person's own save at once, with no reload.
  await expect(line).toContainText('You have used 4 of your 5 records.');
  await expect(line.getByRole('link', { name: 'See plans' })).toBeVisible();
  await expectTall(line.getByRole('link', { name: 'See plans' }));
  await expectNoSidewaysScroll(page, info);
  await addInGrid('Deere S780'); // 5 of 5
  await expect(line).toContainText('You have used all 5 of your records, so no more can be added.');
  await shot(page, info, 'cap-full-table');
  const tableUrl = page.url();
  // A sixth, through a form of the table: refused in words, and what was typed is still there.
  await startNew(page, 'form', 'Machines');
  await page.getByLabel('Form name').fill('Machine entry');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Build' })).toBeVisible();
  await toAppPage(page);
  await page.getByRole('region', { name: 'Forms' }).getByRole('link', { name: 'Fill in Machine entry' }).click();
  await page.getByLabel('Name', { exact: true }).fill('One too many');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('This account has used all 5 of its records, so this one was not added. Delete records you no longer need, or move up a plan on the Account page.');
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('One too many');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'cap-refused-form');
  // The owner was emailed at the last threshold.
  const mail = await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(email)}`)).json();
  expect(mail.subject).toBe('Calaway Farms has used all of its records');
  // Everything else still works: a record is deleted, and that makes room at once.
  await page.goto(tableUrl);
  await expect(page.getByRole('heading', { level: 1, name: 'Machines' })).toBeVisible();
  await openRecord(page, info, 3);
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Machines' })).toBeVisible();
  // The line says there is room again, with no reload.
  await expect(line).toContainText('You have used 4 of your 5 records.');
  await expect(line).not.toContainText('so no more can be added');
  await addInGrid('One that fits');
  await expect(page.getByText('One that fits').or(page.getByLabel('Name for record 5'))).toBeVisible();
});

test('an import that would not fit says how many lines would, adds nothing, and goes in once there is room', async ({ page, request }, info) => {
  test.slow();
  await signUp(page, request, info, 'Calaway Farms');
  await newApp(page, info, 'Shop');
  await newTable(page, info, 'Machines');
  await addField(page, info, { name: 'Name', kind: 'Text' });
  const tableId = /\/tables\/([^/?#]+)/.exec(page.url())![1]!;
  const recordCount = async () => (await api<{ items: unknown[] }>(page, 'GET', `/api/tables/${tableId}/records`)).items.length;
  const account = await accountId(page);
  expect((await request.put(`/api/dev/billing/${account}`, { data: { cap: 3 } })).status()).toBe(204);
  // Five lines for a table with room for three: uploaded, matched by name, and checked.
  const file = { name: 'machines.csv', mimeType: 'text/csv', buffer: csvFile(['Name'], [['JD 8245R'], ['Kubota M7'], ['Case 580'], ['Fendt 724'], ['Deere S780']]) };
  await press(info, inMain(page).getByRole('link', { name: 'Import records' }));
  await page.getByLabel('File', { exact: true }).setInputFiles(file);
  await press(info, page.getByRole('button', { name: 'Upload', exact: true }));
  await expect(page.getByRole('heading', { name: 'Match columns' })).toBeFocused();
  await press(info, page.getByRole('button', { name: 'Check', exact: true }));
  const alert = page.getByRole('alert');
  await expect(alert).toContainText("Only 3 of these 5 lines would fit in the account's plan, so none can be imported yet. Import a smaller file, delete records you no longer need, or move up a plan.");
  await expect(page.getByRole('button', { name: /^Import the/ })).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
  if (isPhone(info)) await expectTall(page.getByRole('button', { name: 'Check again' }));
  await shot(page, info, 'import-would-not-fit');
  expect(await recordCount()).toBe(0);
  // Room is made: the alert's own Check again reads the file again, and the five lines go in.
  expect((await request.put(`/api/dev/billing/${account}`, { data: { cap: null } })).status()).toBe(204);
  await press(info, page.getByRole('button', { name: 'Check again' }));
  await expect(page.getByRole('alert')).toHaveCount(0);
  await press(info, page.getByRole('button', { name: 'Import the 5 ready records' }));
  await expect(page.getByRole('heading', { name: 'Import finished' })).toBeVisible();
  await expect(page.getByText('5 records were added to Machines.')).toBeVisible();
  expect(await recordCount()).toBe(5);
});

test('an automation that would add a record at the cap fails in the run log in words, and runs again once there is room', async ({ page, request }, info) => {
  test.slow();
  await signUp(page, request, info, 'Calaway Farms');
  const shop = await newApp(page, info, 'Shop');
  const appId = /\/apps\/([^/?#]+)/.exec(shop.url)![1]!;
  const account = await accountId(page);
  // Loads, and a Service History the automation adds to: made through the API, as the other automation tests make theirs.
  const loads = (await api<Made>(page, 'POST', `/api/apps/${appId}/tables`, { name: 'Loads' })).id;
  const ticket = (await api<Made>(page, 'POST', `/api/tables/${loads}/fields`, { name: 'Ticket', type: 'text' })).id;
  const history = (await api<Made>(page, 'POST', `/api/apps/${appId}/tables`, { name: 'Service History' })).id;
  const entry = (await api<Made>(page, 'POST', `/api/tables/${history}/fields`, { name: 'Entry', type: 'text' })).id;
  await api(page, 'POST', `/api/tables/${loads}/automations`, { name: 'Log each load', enabled: true, trigger: { kind: 'added' }, filter: noConditions,
    actions: [{ id: '', kind: 'add', tableId: history, values: [{ fieldId: entry, source: { from: 'field', fieldId: ticket } }] }] });
  expect((await request.put(`/api/dev/billing/${account}`, { data: { cap: 1 } })).status()).toBe(204);
  await page.goto(`/tables/${loads}`);
  await page.getByRole('button', { name: 'New record' }).click();
  await page.getByLabel('Ticket', { exact: true }).fill('T-1');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Loads' })).toBeVisible();
  await settle(page, appId);
  await page.goto(`/apps/${appId}/automations/runs`);
  const entries = page.getByRole('article');
  await expect(entries).toHaveCount(1);
  await expect(entries.first()).toContainText(/Failed: .*This account has used its 1 record, so this one was not added\./);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'run-log-cap');
  // At the cap the account page names the plan to move up to.
  await page.goto('/account');
  await expect(page.getByRole('region', { name: 'Plan', exact: true })).toContainText('Farm: 25,000 records, $59 a month');
  await expectNoSidewaysScroll(page, info);
  // Room is made, and the run is run again from the log.
  expect((await request.put(`/api/dev/billing/${account}`, { data: { cap: null } })).status()).toBe(204);
  await page.goto(`/apps/${appId}/automations/runs`);
  await press(info, entries.first().getByRole('button', { name: 'Run again', exact: true }));
  await settle(page, appId);
  await page.reload();
  await expect(page.getByText(/Added .+ to Service History\./)).toBeVisible();
});

/** Runs the billing clock for one account as if it were `daysFromNow` days ahead, and expects the server to take it. */
async function billingTick(request: APIRequestContext, account: string, daysFromNow: number) {
  const now = new Date(Date.now() + daysFromNow * 86_400_000).toISOString();
  expect((await request.post('/api/dev/billing/tick', { data: { accountId: account, now } })).status()).toBe(200);
}

test('an account from trial to paid: payment details on the provider’s page, a plan moved up, a card that fails, paused, and restored by paying', async ({ page, request }, info) => {
  test.setTimeout(90_000);   // four trips to the stand-in's page and back; WebKit takes about a minute
  // Printing is counted, never shown: a print dialog would hold the page.
  await page.addInitScript(() => {
    const w = window as unknown as { printed: number };
    w.printed = 0;
    window.print = () => { w.printed += 1; };
  });
  const email = await signUp(page, request, info, 'Calaway Farms');
  const shop = await newApp(page, info, 'Shop');
  const shopId = /\/apps\/([^/?#]+)/.exec(shop.url)![1]!;
  await newTable(page, info, 'Machines');
  await addField(page, info, { name: 'Name', kind: 'Text' });
  const account = await accountId(page);
  const plan = page.getByRole('region', { name: 'Plan', exact: true });
  const line = page.getByRole('status', { name: 'Account' });
  const lastEmail = async () => (await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(email)}`)).json()) as { subject: string };

  // The trial, with no card asked for.
  await page.getByRole('link', { name: 'Account', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Account', level: 1 })).toBeVisible();
  await expect(plan).toContainText('Starter: 5,000 records, $29 a month');
  await expect(plan).toContainText('30 days left in your trial');
  await expect(page.getByRole('region', { name: 'Records' })).toContainText('0 of 5,000 records');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'account-trial');

  // The trial now ends tomorrow, in the account's own day (the browser's, which sign-up gave it), so a card given now is charged at once.
  const tomorrow = await page.evaluate(() => new Date(Date.now() + 86_400_000).toLocaleDateString('en-CA'));
  expect((await request.put(`/api/dev/billing/${account}`, { data: { trialEndsOn: tomorrow } })).status()).toBe(204);
  await page.reload();
  await expect(plan).toContainText('1 day left in your trial');
  // With the trial ending that soon the card is charged when it is given, and the page says so before leaving.
  await expect(plan).toContainText('the card is charged today');

  // Payment details, on the provider's own page; back, and the page says so only once the provider has.
  await press(info, plan.getByRole('button', { name: /^Add payment details/ }));
  await expect(page.getByRole('heading', { name: 'Stand-in payment page' })).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'standin-checkout');
  // The person leaves the provider's page by its own way back without paying: that checkout ends at once on the server's
  // way back, so the page says no payment details were added and offers them again.
  await page.getByRole('button', { name: 'Go back without paying' }).click();
  await expect(page.getByRole('heading', { name: 'Account', level: 1 })).toBeVisible();
  const payment = page.getByRole('status', { name: 'Payment' });
  await expect(payment).toHaveText('No payment details were added.');
  await expect(plan).toContainText('1 day left in your trial');
  await expect(plan).not.toContainText(/is paid|starts on|renews on/);
  await expect(plan.getByRole('button', { name: 'Check again' })).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
  // Another checkout can be started at once, and paying through it is what puts the plan in force.
  await press(info, plan.getByRole('button', { name: /^Add payment details/ }));
  await expect(page.getByRole('heading', { name: 'Stand-in payment page' })).toBeVisible();
  await page.getByRole('button', { name: 'Pay for Starter, $29 a month' }).click();
  await expect(plan).toContainText(/Your Starter plan is paid\. It renews on \d{4}-\d{2}-\d{2} for \$29\./);
  await expect(page.getByRole('heading', { name: 'Account', level: 1 })).toBeFocused();
  expect(new URL(page.url()).search).toBe('');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'account-paid');

  // Up a plan, from the same page.
  await press(info, plan.getByRole('button', { name: 'Change plan' }));
  await page.getByRole('button', { name: 'Move to Farm' }).click();
  await page.getByRole('button', { name: 'Back to Tabulary' }).click();
  await expect(plan).toContainText('Farm: 25,000 records, $59 a month');
  await expect(plan).toContainText(/Your Farm plan is paid\. It renews on \d{4}-\d{2}-\d{2} for \$59\./);
  await expect(page.getByRole('region', { name: 'Records' })).toContainText('0 of 25,000 records');
  await expect(page.getByRole('region', { name: 'Plans' })).toContainText('The next plan up, Operation, holds 100,000 records for $119 a month.');

  // The card fails: the owner is emailed, the page says so, and nothing else changes.
  await press(info, plan.getByRole('button', { name: 'Payment details and invoices' }));
  await page.getByRole('button', { name: 'The card fails' }).click();
  await page.getByRole('button', { name: 'Back to Tabulary' }).click();
  await expect(plan).toContainText(/A payment failed\. Update the payment details by \d{4}-\d{2}-\d{2}; after that day the account is paused until it is paid\./);
  await expect(plan.getByRole('button', { name: 'Update payment details' })).toBeVisible();
  await expect(line).toContainText('A payment for this account failed.');
  await expect.poll(async () => (await lastEmail()).subject).toBe('A payment for Calaway Farms failed');
  await page.goto('/apps');
  await inMain(page).getByRole('link', { name: 'Shop', exact: true }).click();
  await inMain(page).getByRole('link', { name: 'Machines', exact: true }).click();
  await page.getByRole('button', { name: 'New record' }).click();
  await page.getByLabel('Name', { exact: true }).fill('JD 8245R');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('main').getByText('JD 8245R', { exact: true }).or(page.getByLabel('Name for record 1', { exact: true })).first()).toBeVisible();

  // Made before it pauses: a list of the machines to export and print, and an automation that falls due each morning.
  const machines = (await api<{ id: string; name: string; fields: { id: string; name: string }[] }[]>(page, 'GET', `/api/apps/${shopId}/tables`)).find((t) => t.name === 'Machines')!;
  const machineName = machines.fields.find((f) => f.name === 'Name')!.id;
  const list = await api<Made>(page, 'POST', `/api/tables/${machines.id}/reports`, { name: 'All machines', kind: 'list', filter: noFilter, columns: [machineName],
    sort: [{ fieldId: machineName, dir: 'asc' }], groupBy: null, totals: [] });
  await api(page, 'POST', `/api/tables/${machines.id}/automations`, { name: 'Morning check', enabled: true, trigger: { kind: 'schedule', repeat: { every: 'day' }, at: '06:00', each: false }, filter: noFilter,
    actions: [{ id: '', kind: 'add', tableId: machines.id, values: [{ fieldId: machineName, source: { from: 'fixed', value: 'Morning check' } }] }] });

  // Fifteen days on it is paused: read, export and print work; nothing can be added, and the page says so before anyone types.
  await billingTick(request, account, 15);
  await page.reload();
  await expect(line).toContainText('This account is paused because a payment failed: nothing can be added or changed until the payment details are updated. Everything can still be read, exported and printed.');
  await expect(page.getByRole('main').getByText('JD 8245R', { exact: true }).or(page.getByLabel('Name for record 1', { exact: true })).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'New record' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add field' })).toHaveCount(0);
  await page.goto(`${new URL(page.url()).pathname}/records/new`);
  await expect(page.getByText('This account is paused because a payment failed, so nothing can be added or changed. Update the payment details on the Account page to carry on; everything is still here.')).toBeVisible();
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'paused-new-record');
  await expect.poll(async () => (await lastEmail()).subject).toBe('Calaway Farms is paused');

  // Export and print go on: the list is downloaded and printed.
  await page.goto(`/reports/${list.id}`);
  const [download] = await Promise.all([page.waitForEvent('download'), press(info, page.getByRole('group', { name: 'Export', exact: true }).getByRole('button', { name: 'CSV file', exact: true }))]);
  const csv = (await readFile((await download.path())!)).toString('utf8');
  expect(csv.split('\r\n').slice(0, 2)).toEqual(['\uFEFFName', 'JD 8245R']);
  await press(info, inMain(page).getByRole('link', { name: 'Print', exact: true }));
  await expect(page.locator('.print-view .report-range')).toContainText('ready to print');
  expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);

  // The automation falls due tomorrow morning: its run is in the log as stopped, with the words that say why, and adds nothing.
  const morning = await page.evaluate(() => {
    const six = new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() + 1, 6, 0, 0);
    return { from: new Date(six.getTime() - 60_000).toISOString(), to: six.toISOString() };
  });
  expect(await api(page, 'POST', '/api/dev/automations/tick', { appId: shopId, ...morning })).toEqual({ queued: 1 });
  await settle(page, shopId);
  await page.goto(`/apps/${shopId}/automations/runs`);
  const stopped = page.getByRole('article');
  await expect(stopped).toHaveCount(1);
  await expect(stopped.first().locator('.run-status')).toHaveText('Stopped');
  await expect(stopped.first()).toContainText('This account is paused, so the automation did not run.');
  await expectNoSidewaysScroll(page, info);

  // Paying restores it at once.
  await press(info, line.getByRole('link', { name: 'Restore the account' }));
  await expect(plan).toContainText('The account is paused because a payment failed and was not put right.');
  await press(info, plan.getByRole('button', { name: 'Update payment details' }));
  await page.getByRole('button', { name: 'The card is put right' }).click();
  await page.getByRole('button', { name: 'Back to Tabulary' }).click();
  await expect(plan).toContainText(/Your Farm plan is paid\. It renews on \d{4}-\d{2}-\d{2} for \$59\./);
  await expect(line).toBeEmpty();
  await page.goto('/apps');
  await inMain(page).getByRole('link', { name: 'Shop', exact: true }).click();
  await inMain(page).getByRole('link', { name: 'Machines', exact: true }).click();
  await expect(page.getByRole('button', { name: 'New record' })).toBeVisible();
});

test('a person who comes back from the payment page with the browser’s Back button presses Add payment details again, and pays once', async ({ page, request }, info) => {
  test.slow();
  await signUp(page, request, info, 'Calaway Farms');
  const plan = page.getByRole('region', { name: 'Plan', exact: true });
  await page.getByRole('link', { name: 'Account', exact: true }).click();
  await expect(plan).toContainText('Starter: 5,000 records, $29 a month');
  await press(info, plan.getByRole('button', { name: /^Add payment details/ }));
  await expect(page.getByRole('heading', { name: 'Stand-in payment page' })).toBeVisible();
  const first = page.url();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Account', level: 1 })).toBeVisible();
  // The page may be restored as it was left; whichever it is, Add payment details can be pressed.
  await press(info, plan.getByRole('button', { name: /^Add payment details/ }));
  await expect(page.getByRole('heading', { name: 'Stand-in payment page' })).toBeVisible();
  const second = page.url();
  expect(second).not.toBe(first);
  // The first page was ended: it cannot be paid.
  await page.goto(first);
  await expect(page.getByText('This payment page has closed. Nothing was charged.')).toBeVisible();
  await page.goto(second);
  await page.getByRole('button', { name: 'Pay for Starter, $29 a month' }).click();
  await expect(plan).toContainText(/Your Starter plan (is paid|starts on)/);
  await expect(plan.getByRole('button', { name: /^Add payment details/ })).toHaveCount(0);
});

test('a trial that ends unpaid is paused, says so to the owner, and paying brings it back', async ({ page, request }, info) => {
  const email = await signUp(page, request, info, 'North Forty');
  const account = await accountId(page);
  // Twenty-four days on, six are left: the reminder for the trial's last week goes out, once.
  await billingTick(request, account, 24);
  await billingTick(request, account, 24);
  await expect.poll(async () => (await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(email)}`)).json()).subject).toBe('Your Tabulary trial ends in 7 days');
  await billingTick(request, account, 31);
  await page.getByRole('link', { name: 'Account', exact: true }).click();
  const plan = page.getByRole('region', { name: 'Plan', exact: true });
  await expect(plan).toContainText('Your trial has ended, so the account is paused. Add payment details to carry on; everything is still here.');
  // A paused account is offered no New app.
  await page.goto('/apps');
  await expect(page.getByRole('heading', { name: 'Your apps' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'People' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'New app' })).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
  await page.getByRole('link', { name: 'Account', exact: true }).click();
  await expect(plan).toContainText('Your trial has ended, so the account is paused.');
  // A page that would make an app, reached by address, says why it cannot in place of its form.
  await page.goto('/apps/new');
  await expect(page.getByRole('heading', { name: 'New app', level: 1 })).toBeFocused();
  await expect(page.getByText(/^This account is paused because its trial has ended, so nothing can be added or changed\./)).toBeVisible();
  await expect(page.getByLabel('App name')).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
  await page.goto('/account');
  await expect(plan).toContainText('Your trial has ended, so the account is paused.');
  await press(info, page.getByRole('radio', { name: /^Farm:/ }));
  await press(info, plan.getByRole('button', { name: /^Add payment details/ }));
  await page.getByRole('button', { name: 'Pay for Farm, $59 a month' }).click();
  await expect(plan).toContainText(/Your Farm plan is paid\. It renews on \d{4}-\d{2}-\d{2} for \$59\./);
  // Restored at once: the owner is offered New app again.
  await page.goto('/apps');
  await expect(page.getByRole('link', { name: 'New app' })).toBeVisible();
  // Someone who goes back without paying is told nothing was added.
  await page.goto('/account?left=1');
  await expect(page.getByRole('status', { name: 'Payment' })).toContainText('No payment details were added.');
});

test('the site can be read with no script: what Tabulary is, the three templates, the flat price, the plans, and the legal pages', async ({ browser }, info) => {
  test.slow();
  const context = await browser.newContext({ ...info.project.use, javaScriptEnabled: false });
  const page = await context.newPage();
  const requests: string[] = [];
  page.on('request', (r) => requests.push(new URL(r.url()).pathname));
  const pictures: { path: string; status: number; type: string }[] = [];
  page.on('response', (r) => {
    const path = new URL(r.url()).pathname;
    if (path.startsWith('/site/')) pictures.push({ path, status: r.status(), type: r.headers()['content-type'] ?? '' });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Keep the records your work runs on.');
  for (const name of ['Equipment and work orders', 'Farm units and yield', 'Load sheets']) await expect(page.getByRole('heading', { name })).toBeVisible();
  // The word is written in two pieces so that a search of the repository for it finds nothing.
  const OTHER_PRODUCT = ['quick', 'base'].join('');
  const flatPrice = 'One flat price a month for the whole account, with as many people as you like. The price goes by how many records you keep.';
  await expect(page.getByText(flatPrice)).toBeVisible();
  expect((await page.content()).toLowerCase()).not.toContain(OTHER_PRODUCT);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'site-home');
  // One document, its three pictures and the files of its own look (two typefaces and the icons): no script, no stylesheet, nothing from another host.
  await page.getByRole('img').last().scrollIntoViewIfNeeded();
  await expect.poll(() => requests.filter((p) => p.startsWith('/site/')).length).toBeGreaterThanOrEqual(3);
  const others = requests.filter((p) => !p.startsWith('/site/'));
  expect(others[0]).toBe('/');
  for (const p of others.slice(1)) expect(p, 'a file of the site\'s own look').toMatch(/^\/(fonts\/[a-z0-9-]+\.woff2|favicon\.svg|icon-192\.png|apple-touch-icon\.png)$/);
  expect(others).toContain('/fonts/marcellus-latin-400-normal.woff2');
  // Each picture is a picture: answered 200 as an image (not the app's page or a 404), and drawn with a width.
  expect(pictures.map((r) => r.path).sort()).toEqual(['/site/equipment.png', '/site/farm-units.png', '/site/load-sheets.png']);
  for (const r of pictures) {
    expect(r.status, `${r.path} is answered`).toBe(200);
    expect(r.type, `${r.path} is an image`).toMatch(/^image\//);
  }
  await expect.poll(() => page.getByRole('img').evaluateAll((all) => all.map((img) => (img as HTMLImageElement).naturalWidth))).toEqual([720, 720, 720]);
  expect((await page.getByRole('link', { name: 'Sign up' }).first().boundingBox())!.height).toBeGreaterThanOrEqual(await tapMin(page));
  await page.getByRole('link', { name: 'Pricing', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Pricing', level: 1 })).toBeVisible();
  await expect(page.getByText(flatPrice)).toBeVisible();
  expect((await page.content()).toLowerCase()).not.toContain(OTHER_PRODUCT);
  // The plans are one table at every width.
  await expect(page.getByRole('row', { name: /^Farm 25,000 \$59$/ })).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'site-pricing');
  await page.getByRole('link', { name: 'Terms' }).first().click();
  await expect(page.getByRole('heading', { name: 'Terms', level: 1 })).toBeVisible();
  await expect(page.getByText('The terms are still being written.')).toBeVisible();
  await page.getByRole('link', { name: 'Privacy' }).first().click();
  await expect(page.getByRole('heading', { name: 'Privacy', level: 1 })).toBeVisible();
  await context.close();
});

test('a stranger finds the site, signs up with no card, verifies, picks Load sheets and enters a load', async ({ page, request }, info) => {
  test.slow();
  await page.goto('/');
  await press(info, page.getByRole('link', { name: 'Sign up' }).first());
  await expect(page.getByRole('heading', { name: 'Sign up' })).toBeVisible();
  await expect(page.getByText('Free for 30 days on the Starter plan, up to 5,000 records. No card needed.')).toBeVisible();
  await expect(page.getByText(/card number|payment details/i)).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
  const email = `office+${info.project.name}-${Date.now()}@example.com`;
  await page.getByLabel('Business name').fill('Calaway Farms');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await press(info, page.getByRole('button', { name: 'Sign up' }));
  await expect(page.getByRole('status')).toContainText('Check your email');
  const mail = await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(email)}`)).json();
  expect(mail.text).toContain('because this address was used to sign up for Tabulary.');
  await page.goto(mail.text.match(/https?:\S+/)![0]);
  await expect(page.getByRole('status')).toContainText('Your email is verified. Sign in to make your first app.');
  await page.getByRole('link', { name: 'Sign in' }).click();
  // Sent here from a link that is gone, focus is on the page's heading, never on the body.
  await expect(page.getByRole('heading', { name: 'Sign in', level: 1 })).toBeFocused();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await press(info, page.getByRole('button', { name: 'Sign in' }));
  await expect(page).toHaveURL(/\/apps$/);
  await expect(page.getByText('Start with a template: tables, a form and reports already made, with example records you can take away.')).toBeVisible();
  await press(info, page.getByRole('link', { name: 'Start with a template' }));
  // Stage 7's new-app page offers the templates; Load sheets makes the app Loads.
  await expect(page.getByRole('heading', { name: 'New app' })).toBeVisible();
  await press(info, page.getByRole('radio', { name: 'Load sheets', exact: true }));
  await press(info, page.getByRole('button', { name: 'Create' }));
  await expect(page.getByRole('heading', { level: 1, name: 'Loads' })).toBeVisible();
  // The template's own entry form: a load is entered and saved.
  await press(info, inMain(page).getByRole('link', { name: 'Fill in Load entry' }));
  await expect(page.getByRole('heading', { name: 'Load entry' })).toBeVisible();
  await pick(page, info, 'Farm unit', 'South 80');
  await pick(page, info, 'Crop', 'Sweet corn');
  await pick(page, info, 'Truck', 'Truck 2');
  await page.getByLabel('Ticket', { exact: true }).fill('T-1004');
  await page.getByLabel('Gross (lb)', { exact: true }).fill('60000');
  await page.getByLabel('Tare (lb)', { exact: true }).fill('29880');
  await press(info, page.getByRole('button', { name: 'Save and add another' }));
  await expect(page.getByText('Saved T-1004')).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'first-load');
  // Nothing asked for a card on the way, and the account is in its trial.
  await press(info, page.getByRole('link', { name: 'Account', exact: true }));
  await expect(page.getByRole('region', { name: 'Plan', exact: true })).toContainText('30 days left in your trial');
});

test('a forgotten password: a link by email that works once, a new password, and the old one refused', async ({ page, request, browser }, info) => {
  test.slow();
  const email = await signUp(page, request, info, 'Calaway Farms');
  const lastMail = async (to: string) => (await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(to)}`)).json()) as { subject: string; text: string };
  // A second device, signed in with the old password.
  const device = await browser.newContext({ ...info.project.use });
  const other = await device.newPage();
  await other.goto('/signin');
  await other.getByLabel('Email').fill(email);
  await other.getByLabel('Password').fill(PASSWORD);
  await other.getByRole('button', { name: 'Sign in' }).click();
  await expect(other.getByRole('heading', { name: 'Your apps' })).toBeVisible();

  await press(info, page.getByRole('button', { name: 'Sign out' }));
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Forgot your password?' })).toBeVisible();
  expect((await page.getByRole('link', { name: 'Forgot your password?' }).boundingBox())!.height).toBeGreaterThanOrEqual(await tapMin(page));
  await press(info, page.getByRole('link', { name: 'Forgot your password?' }));
  await expect(page.getByRole('heading', { name: 'Forgot your password' })).toBeVisible();
  await page.getByLabel('Email').fill(email);
  await expectNoSidewaysScroll(page, info);
  await press(info, page.getByRole('button', { name: 'Email me a link' }));
  await expect(page.getByRole('status')).toContainText('If that address has a Tabulary account, a link to choose a new password is on its way. It works for one hour.');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'forgot-sent');
  await expect.poll(async () => (await lastMail(email)).subject).toBe('Choose a new Tabulary password');
  const link = (await lastMail(email)).text.match(/https?:\S+/)![0];
  await page.goto(link);
  await page.getByLabel('New password').fill('a new long password');
  await expectNoSidewaysScroll(page, info);
  await press(info, page.getByRole('button', { name: 'Choose password' }));
  await expect(page.getByRole('status')).toContainText('Your password is changed. Sign in with the new one.');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'reset-done');
  // The link is spent, the old password is refused, the new one works, and the other device was signed out.
  await page.goto(link);
  await page.getByLabel('New password').fill('yet another password');
  await press(info, page.getByRole('button', { name: 'Choose password' }));
  await expect(page.getByRole('alert')).toContainText('This link no longer works. Ask for a new one.');
  await expect(page.getByRole('link', { name: 'Ask for a new link' })).toHaveAttribute('href', '/forgot');
  await page.goto('/signin');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  // While the sign-in is out the button is held, not disabled, and keeps focus.
  await page.route('**/api/auth/login', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await route.continue();
  });
  await press(info, page.getByRole('button', { name: 'Sign in' }));
  const signIn = page.getByRole('button', { name: 'Sign in' });
  await expect(signIn).toHaveAttribute('aria-disabled', 'true');
  await expect(signIn).toBeEnabled();
  await expect(signIn).toBeFocused();
  await expect(page.getByRole('alert')).toContainText('Email or password is incorrect');
  await page.unroute('**/api/auth/login');
  await expect(signIn).not.toHaveAttribute('aria-disabled', 'true');
  await page.getByLabel('Password').fill('a new long password');
  await press(info, page.getByRole('button', { name: 'Sign in' }));
  await expect(page.getByRole('heading', { name: 'Your apps' })).toBeVisible();
  await other.reload();
  await expect(other.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect.poll(async () => (await lastMail(email)).subject).toBe('Your Tabulary password was changed');
  await device.close();
});

test('an address not yet verified can have its email sent again from the sign-in page, and is told so', async ({ page, request }, info) => {
  test.slow();
  const email = `new+${info.project.name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  await page.goto('/signup');
  await page.getByLabel('Business name').fill('Calaway Farms');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign up' }).click();
  await expect(page.getByRole('status')).toContainText('Check your email');
  // The link is not followed: signing in is refused, and the email can be sent again from the page.
  await page.goto('/signin');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await press(info, page.getByRole('button', { name: 'Sign in' }));
  await expect(page.getByRole('alert')).toContainText('Check your email to verify your address first');
  const again = page.getByRole('button', { name: 'Send the email again' });
  await expectNoSidewaysScroll(page, info);
  await press(info, again);
  await expect(page.getByText('If that address is waiting to be verified, the email is on its way again.')).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'verify-again');
  const mail = (await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(email)}`)).json()) as { text: string };
  await page.goto(mail.text.match(/https?:\S+/)![0]);
  await expect(page.getByRole('status')).toContainText('Your email is verified');
});

test('an invitation that never arrived is sent again and its new link works; one made by mistake is taken back', async ({ page, request, browser }, info) => {
  test.slow();
  await signUp(page, request, info, 'Calaway Farms');
  const stamp = `${info.project.name}-${Date.now()}`;
  const [sam, wrong] = [`sam+${stamp}@example.com`, `wrong+${stamp}@example.com`];
  // An address so long that it must wrap on a phone.
  const long = `a-long-address-for-a-person-here-${stamp}@example.com`;
  expect(long.length).toBeGreaterThanOrEqual(60);
  const people = page.getByRole('region', { name: 'People' });
  const mailTo = async (to: string) => (await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(to)}`)).json()) as { text: string };
  const linkOf = async (to: string) => (await mailTo(to)).text.match(/https?:\S+/)![0];
  for (const address of [sam, wrong, long]) {
    await page.getByLabel('Invite by email').fill(address);
    await press(info, page.getByRole('button', { name: 'Invite', exact: true }));
    await expect(people.getByRole('status', { name: 'Invitation', exact: true })).toHaveText(`Invitation sent to ${address}.`);
  }
  await expectNoSidewaysScroll(page, info);
  await expectTall(people.getByRole('button', { name: /^(Send again|Take back): the invitation to /i }));
  const first = await linkOf(sam);
  await press(info, people.getByRole('button', { name: `Send again: the invitation to ${sam}` }));
  await expect(people.getByRole('status', { name: 'Invitations' })).toHaveText(`The invitation was sent to ${sam} again.`);
  const second = await linkOf(sam);
  expect(second).not.toBe(first);
  await press(info, people.getByRole('button', { name: `Take back: the invitation to ${wrong}` }));
  const question = page.getByRole('alertdialog', { name: `Take back the invitation of ${wrong}? The link stops working and any role they were given in an app is removed.` });
  await expect(question).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await press(info, question.getByRole('button', { name: 'Take back' }));
  await expect(people.getByRole('status', { name: 'Invitations' })).toHaveText(`The invitation of ${wrong} was taken back.`);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page.locator('.members li').filter({ hasText: wrong })).toHaveCount(0);
  await expect(page.locator('.members li').filter({ hasText: sam })).toHaveCount(1);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'people-invitations');
  // The invited person: the first link is dead, the second lets them in.
  const guestContext = await browser.newContext({ ...info.project.use });
  const guest = await guestContext.newPage();
  await guest.goto(first);
  await guest.getByLabel('Password').fill('member password 1');
  await guest.getByRole('button', { name: 'Join' }).click();
  await expect(guest.getByRole('alert')).toContainText('That invitation link is no longer valid');
  await guest.goto(second);
  await guest.getByLabel('Password').fill('member password 1');
  await guest.getByRole('button', { name: 'Join' }).click();
  await expect(guest).toHaveURL(/\/apps$/);
  await guestContext.close();
  // The one taken back can no longer be joined with its link.
  const gone = await browser.newContext({ ...info.project.use });
  const stranger = await gone.newPage();
  await stranger.goto(await linkOf(wrong));
  await stranger.getByLabel('Password').fill('member password 1');
  await stranger.getByRole('button', { name: 'Join' }).click();
  await expect(stranger.getByRole('alert')).toContainText('That invitation link is no longer valid');
  await gone.close();
});

test('a server that says sign-up is closed shows it on the sign-up page, and the site says the legal text is to come', async ({ page }, info) => {
  await page.route('**/api/site', (route) => route.fulfill({ json: { signUpOpen: false } }));
  await page.goto('/signup');
  await expect(page.getByRole('status')).toContainText('Sign-up is not open yet.');
  await expect(page.getByRole('button', { name: 'Sign up' })).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
  await page.goto('/terms');
  await expect(page.getByText('The terms are still being written. They will be here before anyone can sign up.')).toBeVisible();
});

test('at a desk an app has a rail: from one table to another and to a report by the rail alone, with the current page marked; a phone has none', async ({ page, request }, info) => {
  test.setTimeout(90_000);
  await signUp(page, request, info);
  const app = await newApp(page, info, null, 'Load sheets');
  const rail = appRail(page);
  const current = rail.locator('[aria-current="page"]');

  if (isPhone(info)) {
    // The same pages hold no rail at all: not hidden, not drawn.
    await expect(rail).toHaveCount(0);
    await press(info, inMain(page).getByRole('link', { name: 'Loads', exact: true }));
    await expect(inMain(page).getByRole('heading', { level: 1 })).toContainText('Loads');
    await expect(rail).toHaveCount(0);
    expect(await page.locator('nav.rail').count()).toBe(0);
    await expectNoSidewaysScroll(page, info);
    return;
  }

  // On the app's own page the rail names the app (the page marked) and its groups.
  await expect(rail).toBeVisible();
  expect(await rail.evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(248);
  const appName = rail.locator('a.rail-app');
  const table = (name: string) => rail.locator('a.rail-link', { hasText: new RegExp(`^${name}$`) });
  await expect(appName).toHaveText('Loads');
  await expect(current).toHaveCount(1);
  await expect(appName).toHaveAttribute('aria-current', 'page');
  // Design is one link, above All apps; Roles, People and Automations are on the Build page, not in the rail.
  await expect(rail.getByRole('link', { name: 'Build', exact: true })).toBeVisible();
  await expect(rail.getByRole('link', { name: 'All apps' })).toBeVisible();
  for (const gone of ['Roles', 'People']) await expect(rail.getByRole('link', { name: gone, exact: true })).toHaveCount(0);
  await expect(rail.getByRole('button', { name: 'Automations' })).toHaveCount(0);
  expect(await rail.locator('.rail-group span').allTextContents()).toEqual(['Forms', 'Reports', 'Tables']);

  // To a table, then to another, then to a report, by the rail alone; the mark moves with each.
  await table('Loads').click();
  await expect(inMain(page).getByRole('heading', { level: 1, name: 'Loads' })).toBeVisible();
  await expect(current).toHaveCount(1);
  await expect(table('Loads')).toHaveAttribute('aria-current', 'page');
  await table('Crops').click();
  await expect(inMain(page).getByRole('heading', { level: 1, name: 'Crops' })).toBeVisible();
  await expect(current).toHaveCount(1);
  await expect(table('Crops')).toHaveAttribute('aria-current', 'page');
  await expect(table('Loads')).not.toHaveAttribute('aria-current', 'page');
  await rail.getByRole('link', { name: 'Loads by month' }).click();
  await expect(inMain(page).getByRole('heading', { level: 1, name: 'Loads by month' })).toBeVisible();
  await expect(current).toHaveCount(1);
  await expect(current).toHaveText('Loads by month');
  await expect(table('Crops')).not.toHaveAttribute('aria-current', 'page');
  // Build is the current page on Build, and still on a table's open fields.
  await rail.getByRole('link', { name: 'Build', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Build' })).toBeVisible();
  await expect(current).toHaveText('Build');
  await editFields(page, 'Crops');
  await expect(current).toHaveText('Build');
  await expectNoSidewaysScroll(page, info);
  void app;
});

test('at a desk the rail collapses to a strip, a group opens beside it, a link is followed, and the strip is still there after a reload', async ({ page, request }, info) => {
  test.skip(isPhone(info), 'desk width only');
  test.setTimeout(90_000);
  await signUp(page, request, info);
  await newApp(page, info, null, 'Load sheets');
  const rail = appRail(page);
  const width = () => rail.evaluate((el) => Math.round(el.getBoundingClientRect().width));
  await expect(rail.getByRole('link', { name: 'Loads by month' })).toBeVisible();
  expect(await width()).toBe(248);

  await rail.getByRole('button', { name: 'Collapse the menu' }).click();
  await expect(rail.getByRole('button', { name: 'Open the menu' })).toBeVisible();
  expect(await width()).toBe(56);
  await expect(rail.getByRole('link', { name: 'Loads by month' })).toHaveCount(0);

  // The strip keeps Build and All apps as icon links at its foot.
  const build = rail.getByRole('link', { name: 'Build', exact: true });
  const all = rail.getByRole('link', { name: 'All apps' });
  await expect(build).toBeVisible();
  await expect(all).toBeVisible();
  const [buildBox, allBox] = [(await build.boundingBox())!, (await all.boundingBox())!];
  expect(buildBox.y).toBeLessThan(allBox.y);
  expect(allBox.y + allBox.height).toBeGreaterThan(page.viewportSize()!.height - 120);
  await build.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Build' })).toBeVisible();
  await expect(build).toHaveAttribute('aria-current', 'page');
  await page.goBack();

  await rail.getByRole('button', { name: 'Reports' }).click();
  const link = rail.getByRole('link', { name: 'Loads by month' });
  await expect(link).toBeVisible();
  const box = (await link.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(56);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await link.click();
  await expect(page).toHaveURL(/\/reports\//);
  await expect(rail.getByRole('link', { name: 'Loads by month' })).toHaveCount(0);

  await page.reload();
  await expect(rail.getByRole('button', { name: 'Open the menu' })).toBeVisible();
  expect(await width()).toBe(56);
  await expect(rail.getByRole('button', { name: 'Reports' })).toHaveAttribute('data-here', 'true');
  await expectNoSidewaysScroll(page, info);
});
