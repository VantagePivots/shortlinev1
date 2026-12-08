import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import { App } from '../App';
import { mockApi, mockApiGated, mockApiHolding, renderApp } from '../test-utils';
import { EQ, F, WO, machines, roleRoutes, shopCrew, workOrders } from './fixtures';
import { DELETE_HINT, LEAVE_ROLE, NO_TABLES, PLACE_LOST, ROLE_GONE, fieldsChangedText, fieldsReadText, fieldsSummaryText, fillsText, namedByNumberText, reportsLostText, ruleFieldGoneText } from './RoleEditor';

const sent = (method: string) => fetchMock.mock.calls.filter((c) => c[1]?.method === method).map((c) => JSON.parse(String(c[1]?.body)));
// A role query's name given as text is matched whole, so `part('Equipment')` is the table's part, never a group whose name holds it.
const part = (name: string) => screen.getByRole('group', { name });
const how = (table: string, field: string) => within(part(table)).getByLabelText(field, { exact: true });

test('a role opens as it is stored: each table with its rights, each field as shown, read-only or hidden, and its rule', async () => {
  mockApi(roleRoutes);
  renderApp(<App />, '/roles/role1/edit');
  expect(await screen.findByRole('heading', { level: 1, name: 'Shop crew' })).toBeInTheDocument();
  expect(screen.getByLabelText('Role name')).toHaveValue('Shop crew');
  const wo = part('Work Orders');
  expect(within(wo).getByLabelText('Can open this table')).toBeChecked();
  expect(['Add records', 'Change records', 'Delete records', 'Export and print'].map((n) => (within(wo).getByLabelText(n) as HTMLInputElement).checked)).toEqual([false, true, false, true]);
  expect(['Title', 'Equipment', 'Status', 'Due', 'Cost', 'Doubled', 'Assigned To'].map((n) => (how('Work Orders', n) as HTMLSelectElement).value))
    .toEqual(['shown', 'shown', 'shown', 'readOnly', 'hidden', 'hidden', 'shown']);
  // Doubled reads Cost: it is hidden with it, held so, and the page says why; so is what the role loses.
  expect(how('Work Orders', 'Doubled')).toHaveAttribute('aria-disabled', 'true');
  expect(within(wo).getByText('Also hidden, because they read a hidden field or a table this role can\'t open: Doubled.')).toBeInTheDocument();
  expect(within(wo).getByText('People with this role will not see these reports, which use a hidden field: Costs by machine.')).toBeInTheDocument();
  expect([...how('Work Orders', 'Doubled').querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Shown', 'Hidden']);
  const rule = within(wo).getByRole('group', { name: 'Which records' });
  expect(within(rule).getByLabelText('Field')).toHaveValue(F.assigned);
  expect(within(rule).getByLabelText('Condition')).toHaveValue('isMe');
  // A rule may not use what the role hides, nor a calculated field: neither is offered.
  expect([...within(rule).getByLabelText('Field').querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Title', 'Equipment', 'Status', 'Due', 'Assigned To']);
  expect(within(wo).getByText('A new record is given its maker in Assigned To when they set no one.')).toBeInTheDocument();
  // Equipment: opened and nothing more; its rollup of Cost is hidden with Cost.
  expect(within(part('Equipment')).getByText(/Also hidden.*: Total cost\.$/)).toBeInTheDocument();
  expect(within(part('Equipment')).getByText('No conditions: every record of this table.')).toBeInTheDocument();
});

test('what is saved is the role as chosen: only opened tables, only limited fields, a rule or none; then the Roles page', async () => {
  mockApi({ ...roleRoutes, 'PATCH /api/roles/role1': { body: { ...shopCrew, version: 4 } } });
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await user.selectOptions(how('Work Orders', 'Status'), 'Read-only');
  await user.selectOptions(how('Work Orders', 'Cost'), 'Shown');
  await user.click(within(part('Work Orders')).getByLabelText('Delete records'));
  await user.click(within(part('Equipment')).getByLabelText('Can open this table'));
  // Equipment closed: its part holds only the tick, and Work Orders' link to it follows.
  expect(within(part('Equipment')).queryByLabelText('Add records')).toBeNull();
  expect(within(part('Work Orders')).getByText(/Also hidden.*: Equipment\.$/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  expect(sent('PATCH')[0]).toEqual({ name: 'Shop crew', version: 3, tables: { [WO]: { add: false, change: true, delete: true, export: true,
    fields: { [F.due]: 'readOnly', [F.status]: 'readOnly' }, records: { match: 'all', conditions: [{ fieldId: F.assigned, op: 'isMe', value: null }] } } } });
  expect(await screen.findByRole('heading', { level: 1, name: 'Roles' })).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Roles' })).toHaveFocus());
});

test('a role nobody could use is not sent: each problem stands at its part, and focus goes to the first', async () => {
  mockApi(roleRoutes);
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await user.selectOptions(how('Work Orders', 'Assigned To'), 'Hidden');       // the rule uses it
  await user.click(within(part('Work Orders')).getByLabelText('Add records'));
  await user.selectOptions(how('Work Orders', 'Title'), 'Read-only');          // required, and people add
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(how('Work Orders', 'Title')).toHaveAccessibleDescription('People with this role add records and this field is required, so it must be shown and not read-only');
  expect(within(part('Work Orders')).getByRole('group', { name: 'Condition 1' }))
    .toHaveAccessibleDescription("This role hides this field, so the rule can't use it. Show the field or change the rule.");
  expect(sent('PATCH')).toEqual([]);
  await vi.waitFor(() => expect(how('Work Orders', 'Title')).toHaveFocus());
});

test('while a save is out the page is held and says so; a save someone else got in before offers to save over theirs, losing nothing', async () => {
  const gate = mockApiHolding({ ...roleRoutes, 'PATCH /api/roles/role1': { status: 409, body: { error: { code: 'conflict', message: 'Someone else saved this role while you were changing it.' } } } }, 'PATCH /api/roles/role1');
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await user.clear(screen.getByLabelText('Role name'));
  await user.type(screen.getByLabelText('Role name'), 'Crew');
  const save = screen.getByRole('button', { name: 'Save' });
  await user.click(save);
  expect([save.getAttribute('aria-disabled'), document.activeElement]).toEqual(['true', save]);
  expect(screen.getByText('Saving the role...')).toBeInTheDocument();
  expect(how('Work Orders', 'Status')).toHaveAttribute('aria-disabled', 'true');
  // A held tick box goes on showing what the role holds after a click and a Space, and keeps focus.
  for (const name of ['Add records', 'Change records', 'Can open this table']) {
    const box = within(part('Work Orders')).getByLabelText(name) as HTMLInputElement;
    const was = box.checked;
    box.focus();
    await user.click(box);
    await user.keyboard(' ');
    expect([box.checked, document.activeElement, box.getAttribute('aria-disabled')]).toEqual([was, box, 'true']);
  }
  gate.release();
  expect(await screen.findByRole('alert')).toHaveTextContent('Someone else saved this role while you were changing it.');
  expect(screen.getByLabelText('Role name')).toHaveValue('Crew');
  // Save over their changes reads the version again and sends the same role from it.
  mockApi({ ...roleRoutes, 'GET /api/roles/role1': { body: { ...shopCrew, version: 7, name: 'Theirs' } }, 'PATCH /api/roles/role1': { body: { ...shopCrew, version: 8, name: 'Crew' } } });
  await user.click(screen.getByRole('button', { name: 'Save over their changes' }));
  await waitFor(() => expect(sent('PATCH').at(-1)).toMatchObject({ name: 'Crew', version: 7 }));
});

test('a new role starts with no table opened, and a table opened starts with Export and print and nothing else', async () => {
  mockApi({ ...roleRoutes, 'POST /api/apps/app1/roles': { status: 201, body: { ...shopCrew, id: 'role9', version: 1, name: 'Office', tables: {} } } });
  renderApp(<App />, '/apps/app1/roles/new');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { level: 1, name: 'New role' })).toBeInTheDocument();
  expect(within(part('Work Orders')).getByLabelText('Can open this table')).not.toBeChecked();
  await user.type(screen.getByLabelText('Role name'), 'Office');
  await user.click(within(part('Equipment')).getByLabelText('Can open this table'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(sent('POST')).toEqual([{ name: 'Office', tables: { [EQ]: { add: false, change: false, delete: false, export: true, fields: {}, records: null } } }]));
});

test('someone who may not design is told the editor is not there, and nothing is sent', async () => {
  mockApi({ ...roleRoutes, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] },
    'GET /api/roles/role1': { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this app" } } } });
  const first = renderApp(<App />, '/roles/role1/edit');
  expect(await screen.findByText("This page doesn't exist or you don't have access to it.")).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/apps');
  first.unmount();
  // A role read for an app the apps list says the reader holds a role in: the page is not there either.
  mockApi({ ...roleRoutes, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] } });
  renderApp(<App />, '/apps/app1/roles/new');
  expect(await screen.findByText("This page doesn't exist or you don't have access to it.")).toBeInTheDocument();
  expect(screen.queryByLabelText('Role name')).toBeNull();
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method !== 'GET' && c[1]?.method !== undefined)).toEqual([]);
});

test('an app without tables says to make one first; the Delete hint and a hidden record name are said where they apply', async () => {
  mockApi({ ...roleRoutes, 'GET /api/apps/app1/tables': { body: [] } });
  const first = renderApp(<App />, '/apps/app1/roles/new');
  expect(await screen.findByText(NO_TABLES)).toBeInTheDocument();
  first.unmount();
  mockApi(roleRoutes);
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  const wo = part('Work Orders');
  expect(within(wo).queryByText(DELETE_HINT)).toBeNull();
  await user.click(within(wo).getByLabelText('Delete records'));
  // Cost is hidden, and a delete takes it with the record.
  expect(within(wo).getByText(DELETE_HINT)).toBeInTheDocument();
  await user.selectOptions(how('Work Orders', 'Cost'), 'Shown');
  expect(within(wo).queryByText(DELETE_HINT)).toBeNull();
  expect(within(wo).queryByText(/names this table's records/)).toBeNull();
  expect(within(wo).queryByText(/will not see these reports/)).toBeNull();
  await user.selectOptions(how('Work Orders', 'Title'), 'Hidden');
  expect(within(wo).getByText("This role hides Title, which names this table's records, so its people see them as Record 12, Record 13 and so on.")).toBeInTheDocument();
  expect(within(wo).getByText(DELETE_HINT)).toBeInTheDocument();
  // A list that shows only hidden fields is lost too, though it filters by one the role shows.
  expect(within(wo).getByText(reportsLostText(['Open work orders']))).toBeInTheDocument();
});

test('leaving with changes asks first; staying keeps them', async () => {
  mockApi(roleRoutes);
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await user.click(within(part('Work Orders')).getByLabelText('Add records'));
  await user.click(screen.getByRole('link', { name: 'Back to roles' }));
  const dialog = screen.getByRole('alertdialog', { name: LEAVE_ROLE });
  await user.click(within(dialog).getByRole('button', { name: 'Stay' }));
  expect(within(part('Work Orders')).getByLabelText('Add records')).toBeChecked();
  // Put back as it was opened, nothing is asked.
  await user.click(within(part('Work Orders')).getByLabelText('Add records'));
  await user.click(screen.getByRole('link', { name: 'Back to roles' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Roles' })).toBeInTheDocument();
});

test('a taken name stands under Role name, which takes focus', async () => {
  mockApi({ ...roleRoutes, 'PATCH /api/roles/role1': { status: 409, body: { error: { code: 'conflict', message: 'A role named "Office" already exists' } } } });
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await user.clear(screen.getByLabelText('Role name'));
  await user.type(screen.getByLabelText('Role name'), 'Office');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.getByLabelText('Role name')).toHaveAccessibleDescription('A role named "Office" already exists'));
  await vi.waitFor(() => expect(screen.getByLabelText('Role name')).toHaveFocus());
  expect(screen.queryByRole('button', { name: 'Save over their changes' })).toBeNull();
});

test('a save that may go through again says Not saved and offers Try again, which sends the same role', async () => {
  mockApi({ ...roleRoutes, 'PATCH /api/roles/role1': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await user.click(within(part('Work Orders')).getByLabelText('Add records'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Not saved. Someone else is changing this app. Try again.');
  await vi.waitFor(() => expect(alert).toHaveFocus());
  await user.click(within(alert).getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(sent('PATCH')).toHaveLength(2));
  expect(sent('PATCH')[1]).toEqual(sent('PATCH')[0]);
  expect(within(part('Work Orders')).getByLabelText('Add records')).toBeChecked();
});

test('the server\'s problems stand at their parts; one about the app\'s tables is said over Save with Reload, which keeps every choice', async () => {
  mockApi({ ...roleRoutes, 'PATCH /api/roles/role1': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: {
    name: ROLE_MESSAGES.reserved, [`tables.${WO}.rights`]: ROLE_MESSAGES.rights, [`tables.${WO}.fields`]: ROLE_MESSAGES.fields,
    [`tables.${WO}.fields.${F.status}`]: ROLE_MESSAGES.fieldRule, tables: ROLE_MESSAGES.tables } } } } });
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await user.clear(screen.getByLabelText('Role name'));
  await user.type(screen.getByLabelText('Role name'), 'App admin');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.getByLabelText('Role name')).toHaveAccessibleDescription(ROLE_MESSAGES.reserved));
  const wo = part('Work Orders');
  expect(within(wo).getByRole('group', { name: 'What people may do' })).toHaveAccessibleDescription(ROLE_MESSAGES.rights);
  expect(how('Work Orders', 'Status')).toHaveAccessibleDescription(ROLE_MESSAGES.fieldRule);
  // A message about a table's fields as a whole means one is gone: it names the table over Save, with Reload. What it
  // says to do stands last: the server's word about the app's tables is left out beside it.
  expect(screen.getByRole('alert')).toHaveTextContent(new RegExp(`^Not saved\\. ${fieldsChangedText(['Work Orders']).replace(/[.;]/g, '\\$&')}Reload$`));
  expect(screen.getByRole('alert')).not.toHaveTextContent(ROLE_MESSAGES.tables);
  await vi.waitFor(() => expect(screen.getByLabelText('Role name')).toHaveFocus());
  const reads = () => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/apps/app1/tables')).length;
  const before = reads();
  await user.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Reload' }));
  await waitFor(() => expect(reads()).toBe(before + 1));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(screen.getByLabelText('Role name')).toHaveValue('App admin');
});

test('an app at its most roles says so over Save, and focus goes to it', async () => {
  mockApi({ ...roleRoutes, 'POST /api/apps/app1/roles': { status: 422, body: { error: { code: 'invalid', message: ROLE_MESSAGES.tooMany } } } });
  renderApp(<App />, '/apps/app1/roles/new');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'New role' });
  await user.type(screen.getByLabelText('Role name'), 'Night shift');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(`Not saved. ${ROLE_MESSAGES.tooMany}`);
  await vi.waitFor(() => expect(alert).toHaveFocus());
  expect(screen.getByLabelText('Role name')).toHaveValue('Night shift');
});

const conflict = { status: 409, body: { error: { code: 'conflict', message: ROLE_MESSAGES.changed } } };

test('a role deleted after another person\'s save is said so, with the way back and no Save over that cannot work', async () => {
  mockApi({ ...roleRoutes, 'PATCH /api/roles/role1': conflict });
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await user.click(within(part('Work Orders')).getByLabelText('Add records'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await user.click(await screen.findByRole('button', { name: 'Save over their changes' }));
  // Read again, the role is gone.
  mockApi({ ...roleRoutes, 'GET /api/roles/role1': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  await user.click(screen.getByRole('button', { name: 'Save over their changes' }));
  const alert = await screen.findByRole('alert');
  await waitFor(() => expect(alert).toHaveTextContent(ROLE_GONE));
  expect(within(screen.getByRole('alert')).queryByRole('button')).toBeNull();
  expect(within(screen.getByRole('alert')).getByRole('link', { name: 'Back to roles' })).toHaveAttribute('href', '/apps/app1/roles');
  expect(within(part('Work Orders')).getByLabelText('Add records')).toBeChecked();
  expect(sent('PATCH')).toHaveLength(2);
});

test('a designer who may no longer design is told in the server\'s words, with no Save over', async () => {
  mockApi({ ...roleRoutes, 'PATCH /api/roles/role1': conflict });
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('button', { name: 'Save over their changes' });
  mockApi({ ...roleRoutes, 'GET /api/roles/role1': { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this app" } } } });
  await user.click(screen.getByRole('button', { name: 'Save over their changes' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("Not saved. You don't have access to this app"));
  expect(within(screen.getByRole('alert')).queryByRole('button')).toBeNull();
});

test('a save of a role deleted meanwhile says so, with no Try again', async () => {
  mockApi({ ...roleRoutes, 'PATCH /api/roles/role1': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(ROLE_GONE);
  expect(within(alert).queryByRole('button')).toBeNull();
});

test('a save answered not found after the designer lost every place in the app says the place was lost, never that the role was deleted', async () => {
  mockApi({ ...roleRoutes, 'PATCH /api/roles/role1': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await user.click(within(part('Work Orders')).getByLabelText('Add records'));
  const appsReads = () => fetchMock.mock.calls.filter((c) => new URL(String(c[0]), 'http://localhost').pathname === '/api/apps').length;
  const before = appsReads();
  // Read again, the apps list no longer holds the app.
  mockApi({ ...roleRoutes, 'GET /api/apps': { body: [] }, 'PATCH /api/roles/role1': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  await waitFor(() => expect(alert).toHaveTextContent(PLACE_LOST));
  expect(alert).not.toHaveTextContent(ROLE_GONE);
  expect(appsReads()).toBeGreaterThan(before);
  expect(within(alert).queryByRole('button')).toBeNull();
  expect(within(alert).getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/apps');
  expect(within(part('Work Orders')).getByLabelText('Add records')).toBeChecked();
});

test('a field deleted under the open page leads to Reload, which says which table changed and leaves the gone field out of the next save', async () => {
  mockApi({ ...roleRoutes, 'PATCH /api/roles/role1': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { [`tables.${WO}.fields`]: ROLE_MESSAGES.fields } } } } });
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(`Not saved. ${fieldsChangedText(['Work Orders'])}`);
  await vi.waitFor(() => expect(alert).toHaveFocus());
  // Due (read-only in the role) is deleted from Work Orders meanwhile.
  const woNow = { ...workOrders, fields: workOrders.fields.filter((f) => f.id !== F.due) };
  mockApi({ ...roleRoutes, 'GET /api/apps/app1/tables': { body: [machines, woNow] }, 'PATCH /api/roles/role1': { body: { ...shopCrew, version: 5 } } });
  await user.click(within(alert).getByRole('button', { name: 'Reload' }));
  expect(await screen.findByText(fieldsReadText(['Work Orders']))).toBeInTheDocument();
  expect(within(part('Work Orders')).queryByLabelText('Due', { exact: true })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(sent('PATCH')).toHaveLength(2));
  expect(sent('PATCH')[1].tables[WO].fields).toEqual({ [F.cost]: 'hidden' });
});

test('a fill is not promised through a field the role hides', async () => {
  mockApi(roleRoutes);
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  expect(within(part('Work Orders')).getByText(fillsText('Assigned To'))).toBeInTheDocument();
  await user.selectOptions(how('Work Orders', 'Assigned To'), 'Hidden');
  expect(within(part('Work Orders')).queryByText(fillsText('Assigned To'))).toBeNull();
});

test('the summary line of a table\'s fields says what the role limits of them', () => {
  expect([fieldsSummaryText(0, 0), fieldsSummaryText(2, 0), fieldsSummaryText(0, 1), fieldsSummaryText(2, 1)])
    .toEqual(['Fields: all shown', 'Fields: 2 read-only', 'Fields: 1 hidden', 'Fields: 2 read-only, 1 hidden']);
});

/** Shop crew with both tables opened and no field limited. */
const allShown = { ...shopCrew, tables: { [WO]: { ...shopCrew.tables[WO]!, fields: {}, records: null }, [EQ]: shopCrew.tables[EQ]! } };
const fold = (table: string) => within(part(table)).getByRole('button', { name: new RegExp(`^${table}, Fields:`) });

test('a table whose fields the role leaves alone folds them behind a line; folding changes no choice, and a folded choice is saved as it stands', async () => {
  mockApi({ ...roleRoutes, 'GET /api/roles/role1': { body: allShown }, 'PATCH /api/roles/role1': { body: { ...allShown, version: 4 } } });
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  const button = fold('Work Orders');
  expect(button).toHaveAccessibleName('Work Orders, Fields: all shown');
  expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(document.getElementById(button.getAttribute('aria-controls')!)).toBeInTheDocument();
  expect(within(part('Work Orders')).queryByLabelText('Status', { exact: true })).toBeNull();
  expect(fold('Equipment')).toHaveAttribute('aria-expanded', 'false');
  await user.click(button);
  expect([button.getAttribute('aria-expanded'), document.activeElement]).toEqual(['true', button]);
  await user.selectOptions(how('Work Orders', 'Status'), 'Read-only');
  await user.selectOptions(how('Work Orders', 'Cost'), 'Hidden');
  expect(button).toHaveAccessibleName('Work Orders, Fields: 1 read-only, 2 hidden');
  await user.click(button);
  expect([button.getAttribute('aria-expanded'), document.activeElement]).toEqual(['false', button]);
  expect(button).toHaveAccessibleName('Work Orders, Fields: 1 read-only, 2 hidden');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  expect(sent('PATCH')[0].tables[WO].fields).toEqual({ [F.status]: 'readOnly', [F.cost]: 'hidden' });
});

test('the only table opened shows its fields, and so does one whose fields the role limits', async () => {
  mockApi({ ...roleRoutes, 'GET /api/roles/role1': { body: { ...allShown, tables: { [WO]: allShown.tables[WO] } } } });
  const first = renderApp(<App />, '/roles/role1/edit');
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  expect(fold('Work Orders')).toHaveAttribute('aria-expanded', 'true');
  expect(how('Work Orders', 'Status')).toBeInTheDocument();
  first.unmount();
  mockApi(roleRoutes);
  renderApp(<App />, '/roles/role1/edit');
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  expect(fold('Work Orders')).toHaveAccessibleName('Work Orders, Fields: 1 read-only, 2 hidden');
  expect([fold('Work Orders').getAttribute('aria-expanded'), fold('Equipment').getAttribute('aria-expanded')]).toEqual(['true', 'true']);
});

test('a problem at Save in folded fields opens them and takes focus there', async () => {
  mockApi({ ...roleRoutes, 'GET /api/roles/role1': { body: allShown } });
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await user.click(fold('Work Orders'));
  await user.selectOptions(how('Work Orders', 'Title'), 'Read-only');
  await user.click(fold('Work Orders'));
  await user.click(within(part('Work Orders')).getByLabelText('Add records'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(fold('Work Orders')).toHaveAttribute('aria-expanded', 'true');
  await vi.waitFor(() => expect(how('Work Orders', 'Title')).toHaveFocus());
  expect(sent('PATCH')).toEqual([]);
});

test('a failed save says so in the page above the bar, which keeps only its status and Save', async () => {
  mockApi({ ...roleRoutes, 'PATCH /api/roles/role1': conflict });
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  const save = screen.getByRole('button', { name: 'Save' });
  await user.click(save);
  const alert = await screen.findByRole('alert');
  const bar = save.closest('.design-actions')!;
  expect(bar.contains(alert)).toBe(false);
  expect(alert.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect([...bar.children].map((el) => el.getAttribute('role') ?? el.textContent)).toEqual(['status', 'Save']);
});

/** A save answered that Work Orders' fields changed, with Reload. */
async function toReload(more: Record<string, unknown> = {}) {
  mockApi({ ...roleRoutes, 'PATCH /api/roles/role1': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { [`tables.${WO}.fields`]: ROLE_MESSAGES.fields } } } }, ...more });
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  return { user, alert: await screen.findByRole('alert') };
}

test('after Reload, a rule that names a field no longer there is named, in place of the choices left out', async () => {
  const { user, alert } = await toReload();
  // Assigned To, which the rule names, is deleted meanwhile.
  const woNow = { ...workOrders, fields: workOrders.fields.filter((f) => f.id !== F.assigned) };
  mockApi({ ...roleRoutes, 'GET /api/apps/app1/tables': { body: [machines, woNow] } });
  await user.click(within(alert).getByRole('button', { name: 'Reload' }));
  const status = screen.getAllByRole('status').at(-1)!;
  await waitFor(() => expect(status).toHaveTextContent(ruleFieldGoneText('Work Orders')));
  expect(ruleFieldGoneText('Work Orders')).toBe('The rule for Work Orders names a field that is no longer there. Change it before saving.');
  expect(status).not.toHaveTextContent(/left out/);
});

test('what Reload read again is said until the next change, and until the next save', async () => {
  const { user, alert } = await toReload();
  mockApi({ ...roleRoutes, 'GET /api/apps/app1/tables': { body: [machines, { ...workOrders, fields: workOrders.fields.filter((f) => f.id !== F.due) }] } });
  await user.click(within(alert).getByRole('button', { name: 'Reload' }));
  const status = screen.getAllByRole('status').at(-1)!;
  await waitFor(() => expect(status).toHaveTextContent(fieldsReadText(['Work Orders'])));
  await user.click(within(part('Work Orders')).getByLabelText('Add records'));
  expect(status).toBeEmptyDOMElement();
  // Said again by a second Reload, then gone at Save.
  mockApi({ ...roleRoutes, 'GET /api/apps/app1/tables': { body: [machines, { ...workOrders, fields: workOrders.fields.filter((f) => f.id !== F.due) }] },
    'PATCH /api/roles/role1': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { [`tables.${WO}.fields`]: ROLE_MESSAGES.fields } } } } });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await user.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Reload' }));
  await waitFor(() => expect(status).toHaveTextContent(fieldsReadText(['Work Orders'])));
  mockApi({ ...roleRoutes, 'PATCH /api/roles/role1': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('alert');
  expect(status).not.toHaveTextContent(/read again/);
});

test('a Reload answered that the reader may no longer design the app leaves no Reload: the page is not there, and its heading takes focus', async () => {
  const { user, alert } = await toReload();
  mockApi({ ...roleRoutes, 'GET /api/roles/role1': { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this app" } } } });
  await user.click(within(alert).getByRole('button', { name: 'Reload' }));
  expect(await screen.findByText("This page doesn't exist or you don't have access to it.")).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Not found' })).toHaveFocus());
  // Leaving asks nothing: there is nothing to save.
  await user.click(screen.getByRole('link', { name: 'Back to your apps' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

test('Try again on a role that could not be read is held and keeps focus while it reads; the editor then drawn puts focus on its heading', async () => {
  const READ = 'GET /api/roles/role1';
  const gate = mockApiGated(roleRoutes, [READ]);
  const read = gate(READ);
  read.after = { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } };
  read.release();
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  const alert = await screen.findByRole('alert');
  const retry = screen.getByRole('button', { name: 'Try again' });
  read.after = null;
  await user.click(retry);
  expect([retry.getAttribute('aria-disabled'), document.activeElement, screen.getByRole('alert')]).toEqual(['true', retry, alert]);
  read.release();
  const heading = await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await vi.waitFor(() => expect(heading).toHaveFocus());
});

test('the server\'s problem in folded fields opens them and takes focus there', async () => {
  mockApi({ ...roleRoutes, 'GET /api/roles/role1': { body: allShown },
    'PATCH /api/roles/role1': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { [`tables.${WO}.fields.${F.status}`]: ROLE_MESSAGES.fieldRule } } } } });
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  expect(fold('Work Orders')).toHaveAttribute('aria-expanded', 'false');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(fold('Work Orders')).toHaveAttribute('aria-expanded', 'true'));
  await vi.waitFor(() => expect(how('Work Orders', 'Status')).toHaveFocus());
  expect(how('Work Orders', 'Status')).toHaveAccessibleDescription(ROLE_MESSAGES.fieldRule);
});

test('the only table opened shows its fields even when the role limits none of them', async () => {
  // Equipment with its name alone reads nothing of Work Orders, so opening it alone hides nothing.
  const nameOnly = { ...machines, fields: machines.fields.filter((f) => f.id === F.name) };
  mockApi({ ...roleRoutes, 'GET /api/apps/app1/tables': { body: [nameOnly, workOrders] },
    'GET /api/roles/role1': { body: { ...shopCrew, tables: { [EQ]: shopCrew.tables[EQ]! } } } });
  renderApp(<App />, '/roles/role1/edit');
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  expect(fold('Equipment')).toHaveAccessibleName('Equipment, Fields: all shown');
  expect(fold('Equipment')).toHaveAttribute('aria-expanded', 'true');
  expect(how('Equipment', 'Name')).toBeInTheDocument();
});

test('a problem the page\'s own check finds in folded fields opens them; folded again, its summary says it needs attention', async () => {
  expect([fieldsSummaryText(1, 0, 1), fieldsSummaryText(0, 0, 2)]).toEqual(['Fields: 1 read-only. 1 needs attention', 'Fields: all shown. 2 need attention']);
  mockApi({ ...roleRoutes, 'GET /api/roles/role1': { body: allShown },
    'PATCH /api/roles/role1': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  // After a first Save (here not saved), the page's own check is shown as choices change.
  await user.click(fold('Work Orders'));
  await user.selectOptions(how('Work Orders', 'Title'), 'Read-only');
  await user.click(fold('Work Orders'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('alert');
  expect(fold('Work Orders')).toHaveAttribute('aria-expanded', 'false');
  // Add records makes Title, which is required and read-only, a problem: the part opens.
  await user.click(within(part('Work Orders')).getByLabelText('Add records'));
  await vi.waitFor(() => expect(fold('Work Orders')).toHaveAttribute('aria-expanded', 'true'));
  expect(how('Work Orders', 'Title')).toHaveAccessibleDescription(/must be shown and not read-only/);
  await user.click(fold('Work Orders'));
  expect(fold('Work Orders')).toHaveAttribute('aria-expanded', 'false');
  expect(fold('Work Orders')).toHaveAccessibleName('Work Orders, Fields: 1 read-only. 1 needs attention');
});

test('after a Reload that works focus goes to the heading, and what was read is said', async () => {
  const { user, alert } = await toReload();
  mockApi({ ...roleRoutes, 'GET /api/apps/app1/tables': { body: [machines, { ...workOrders, fields: workOrders.fields.filter((f) => f.id !== F.due) }] } });
  await user.click(within(alert).getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Shop crew' })).toHaveFocus());
  expect(screen.getAllByRole('status').at(-1)).toHaveTextContent(fieldsReadText(['Work Orders']));
  expect(screen.queryByRole('alert')).toBeNull();
});

test('Save over their changes pressed with a problem on the page shows the problem and leaves the page usable', async () => {
  mockApi({ ...roleRoutes, 'PATCH /api/roles/role1': { status: 409, body: { error: { code: 'conflict', message: ROLE_MESSAGES.changed } } } });
  const user = userEvent.setup();
  renderApp(<App />, '/roles/role1/edit');
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const over = await screen.findByRole('button', { name: 'Save over their changes' });
  // The person goes on choosing: people with the role may add records, and Title (required) becomes read-only.
  await user.click(within(part('Work Orders')).getByLabelText('Add records'));
  await user.selectOptions(how('Work Orders', 'Title'), 'readOnly');
  expect(await within(part('Work Orders')).findByText(ROLE_MESSAGES.requiredField)).toBeInTheDocument();
  const patches = sent('PATCH').length;
  await user.click(over);
  // Nothing is sent over theirs while the page's own check finds a problem, and the page takes changes again.
  await waitFor(() => expect(how('Work Orders', 'Title')).toHaveFocus());
  expect(sent('PATCH')).toHaveLength(patches);
  expect(screen.getByRole('button', { name: 'Save' })).not.toHaveAttribute('aria-disabled');
  expect(screen.queryByText('Saving the role...')).toBeNull();
  await user.selectOptions(how('Work Orders', 'Title'), 'shown');
  expect(how('Work Orders', 'Title')).toHaveValue('shown');
});

test('a saved rule naming a person and a record opens with both chosen, by the names the server reads back', async () => {
  const role = { ...shopCrew, tables: { ...shopCrew.tables, [WO]: { ...shopCrew.tables[WO]!, records: { match: 'all' as const, conditions: [
    { fieldId: F.assigned, op: 'is' as const, value: { id: 'u-dana', label: 'Dana Reyes' } },
    { fieldId: F.machine, op: 'is' as const, value: { id: '1', label: 'JD 8245R' } },
  ] } } } };
  mockApi({ ...roleRoutes, 'GET /api/roles/role1': { body: role } });
  renderApp(<App />, '/roles/role1/edit');
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  const rule = within(part('Work Orders')).getByRole('group', { name: 'Which records' });
  await within(rule).findByRole('option', { name: 'Dana Reyes' });
  expect(within(rule).getByLabelText('Person')).toHaveValue('u-dana');
  expect(within(rule).getByText('JD 8245R')).toBeInTheDocument();
  expect(within(rule).queryByText('That person is no longer in this app')).toBeNull();
  expect(within(rule).queryByText('That record no longer exists')).toBeNull();
});

test('hiding the field a table\'s records are named by is said when no name field was chosen, by the field the server names', async () => {
  const eq = { ...machines, labelFieldId: null, nameFieldId: F.name };
  const role = { ...shopCrew, tables: { ...shopCrew.tables, [EQ]: { ...shopCrew.tables[EQ]!, fields: { [F.name]: 'hidden' as const } } } };
  mockApi({ ...roleRoutes, 'GET /api/roles/role1': { body: role }, 'GET /api/apps/app1/tables': { body: [eq, workOrders] } });
  renderApp(<App />, '/roles/role1/edit');
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  expect(within(part('Equipment')).getByText(namedByNumberText('Name'))).toBeInTheDocument();
});

test('a table no field of which names its records says nothing about names', async () => {
  const eq = { ...machines, labelFieldId: null, nameFieldId: null };
  const role = { ...shopCrew, tables: { ...shopCrew.tables, [EQ]: { ...shopCrew.tables[EQ]!, fields: { [F.name]: 'hidden' as const } } } };
  mockApi({ ...roleRoutes, 'GET /api/roles/role1': { body: role }, 'GET /api/apps/app1/tables': { body: [eq, workOrders] } });
  renderApp(<App />, '/roles/role1/edit');
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  expect(within(part('Equipment')).queryByText(/which names this table's records/)).toBeNull();
});

test('a save refused because the reader may no longer design the app keeps every choice and offers no Try again; the apps are read again', async () => {
  mockApi({ ...roleRoutes, 'PATCH /api/roles/role1': { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this app" } } } });
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await user.click(within(part('Work Orders')).getByLabelText('Add records'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent("Not saved. You don't have access to this app");
  expect(within(alert).queryByRole('button')).toBeNull();
  expect(within(part('Work Orders')).getByLabelText('Add records')).toBeChecked();
  await vi.waitFor(() => expect(fetchMock.mock.calls.filter((c) => String(c[0]) === '/api/apps')).toHaveLength(2));
});

test('a role that is not there is not found', async () => {
  mockApi({ ...roleRoutes, 'GET /api/roles/role9': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<App />, '/roles/role9/edit');
  expect(await screen.findByText("This page doesn't exist or you don't have access to it.")).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/apps');
});
