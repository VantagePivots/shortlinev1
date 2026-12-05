import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test';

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

async function addField(page: Page, info: TestInfo, field: { name: string; kind: string; required?: boolean; choices?: string[]; selects?: Record<string, string> }) {
  await page.getByRole('button', { name: 'Add field' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add field' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Field name').fill(field.name);
  await dialog.getByLabel('Kind').selectOption({ label: field.kind });
  // The selects appear one after another, each once the one before it has a choice.
  for (const [label, option] of Object.entries(field.selects ?? {})) await dialog.getByLabel(label, { exact: true }).selectOption({ label: option });
  if (field.choices) await dialog.getByLabel('Choices (one per line)').fill(field.choices.join('\n'));
  if (field.required) await dialog.getByLabel('Required').check();
  await expectNoSidewaysScroll(page, info);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
}

async function signUpAndOpenShop(page: Page, request: APIRequestContext, info: TestInfo) {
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
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  await page.getByRole('button', { name: 'New record' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Kubota M7');
  await page.getByRole('button', { name: 'Save' }).click();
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
    await page.getByRole('button', { name: 'Save' }).click();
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
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  await expect(page.getByRole('button', { name: 'Rename table Work Orders' })).toBeVisible();

  // A fourth work order with no machine, so the grid has a row whose link is empty.
  await page.getByRole('button', { name: 'New record' }).click();
  await page.getByLabel('Title', { exact: true }).fill('Oil change');
  await page.getByRole('button', { name: 'Save' }).click();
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
    await page.getByRole('button', { name: 'Save' }).click();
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
