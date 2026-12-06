import { expect, test as base, type APIRequestContext, type ConsoleMessage, type Locator, type Page, type TestInfo } from '@playwright/test';

/**
 * Every test fails if the page raised an uncaught error or logged a console error, which a person never sees.
 * A 4xx or 5xx answer from the API, which the app handles and shows, is logged by the browser as a failed resource load;
 * only that is let through. A script or stylesheet that fails to load still fails the test.
 */
const failedLoad = /^Failed to load resource: the server responded with a status of [45]\d\d\b/;
function handledApiAnswer(message: ConsoleMessage): boolean {
  if (!failedLoad.test(message.text())) return false;
  try {
    return new URL(message.location().url).pathname.startsWith('/api/');
  } catch {
    return false;
  }
}
const test = base.extend({
  page: async ({ page }, use) => {
    const seen: string[] = [];
    page.on('pageerror', (error) => seen.push(`page error: ${error.stack ?? error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error' && !handledApiAnswer(message)) seen.push(`console error: ${message.text()} (${message.location().url})`);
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
  const ask = page.getByRole('alertdialog', { name: 'Leave this form? What you typed will be lost.' });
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
