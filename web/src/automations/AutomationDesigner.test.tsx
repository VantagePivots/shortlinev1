import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AutomationView, TableDef } from '@shortline/shared';
import { AUTOMATION_MESSAGES, RUN_MESSAGES } from '@shortline/shared/automations';
import { FILTER_MESSAGES } from '@shortline/shared/filter';
import { App } from '../App';
import { field } from '../tables/fixtures';
import { mockApi, mockApiHolding, owner, renderApp } from '../test-utils';
import { AUTOMATION_DELETED, LEAVE_AUTOMATION, NO_CONDITIONS, NO_TABLES, SAVING_AUTOMATION, TABLE_FIXED } from './AutomationDesigner';
import { addNet, closeDone, dueSoon, farmTables, orders, summaries, view } from './fixtures';

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/apps/app1/tables': { body: farmTables },
  'GET /api/apps/app1/automations': { body: summaries }, 'GET /api/automations/au1': { body: view(addNet) }, 'GET /api/automations/au2': { body: view(closeDone) },
};
const group = (name: string) => screen.getByRole('group', { name });
const sent = (method: string) => fetchMock.mock.calls.filter((c) => c[1]?.method === method).map((c) => JSON.parse(String(c[1]?.body)));
const { id: _id, appId: _app, tableId: _table, version: _version, offReason: _off, ...closeInput } = closeDone;
const announced = () => screen.getAllByRole('status').map((el) => el.textContent).join(' | ');
const options = (select: HTMLElement) => within(select).getAllByRole('option').map((o) => o.textContent);

test('a saved automation opens with its parts; its name changed and saved, the whole automation is sent from its version', async () => {
  mockApi({ ...base, 'PATCH /api/automations/au2': { body: { ...closeDone, version: 5 } } });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { level: 1, name: 'Edit Close finished work orders' })).toBeInTheDocument();
  expect(screen.getByLabelText('Automation name')).toHaveValue('Close finished work orders');
  expect(screen.getByText('Table: Work Orders')).toBeInTheDocument();
  expect(screen.getByLabelText('On')).toBeChecked();
  const trigger = group('Trigger');
  expect(options(within(trigger).getByLabelText('Runs when'))).toEqual([
    'A record is added', 'A record is changed', 'A record comes to meet the conditions', 'A date in a record arrives', 'On a schedule']);
  expect(within(trigger).getByLabelText('Runs when')).toHaveDisplayValue('A record comes to meet the conditions');
  expect(within(trigger).getByText('When a record comes to meet the conditions')).toBeInTheDocument();
  expect(within(group('Conditions')).getByRole('group', { name: 'Condition 1' })).toBeInTheDocument();
  expect(screen.getAllByRole('group', { name: /^Action \d$/ })).toHaveLength(2);

  await user.clear(screen.getByLabelText('Automation name'));
  await user.type(screen.getByLabelText('Automation name'), 'Close done orders');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  expect(sent('PATCH')[0]).toEqual({ ...closeInput, name: 'Close done orders', version: 4 });
  // The app page opens with focus on the Automations heading.
  const heading = await screen.findByRole('heading', { level: 2, name: 'Automations' });
  await vi.waitFor(() => expect(heading).toHaveFocus());
});

test('while a save is out every control is held and keeps focus, and a second press sends nothing; a refusal about a part is said beside Save', async () => {
  const refused = { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { 'actions.1.values.0': 'That record no longer exists' } } } };
  const gate = mockApiHolding({ ...base, 'PATCH /api/automations/au2': refused }, 'PATCH /api/automations/au2');
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Automation name');
  await user.type(name, ' now');
  const save = screen.getByRole('button', { name: 'Save' });
  await user.click(save);
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  expect(save).toHaveAttribute('aria-disabled', 'true');
  expect(save).toHaveFocus();
  expect(announced()).toContain(SAVING_AUTOMATION);
  expect(name).toHaveAttribute('readonly');
  for (const control of [screen.getByLabelText('On'), within(group('Trigger')).getByLabelText('Runs when'), screen.getByRole('button', { name: 'Add action' })]) {
    expect(control).toHaveAttribute('aria-disabled', 'true');
  }
  await user.click(save);
  await user.click(screen.getByLabelText('On'));
  expect(sent('PATCH')).toHaveLength(1);
  expect(screen.getByLabelText('On')).toBeChecked();
  await act(async () => { gate.release(); });
  await vi.waitFor(() => expect(announced()).toContain('Action 2, field 1: That record no longer exists.'));
  expect(screen.getByLabelText('Automation name')).toHaveValue('Close finished work orders now');
});

test('someone else saved it meanwhile: Save over their changes reads its version again and saves over it', async () => {
  const conflict = { status: 409, body: { error: { code: 'conflict', message: AUTOMATION_MESSAGES.changed } } };
  mockApi({ ...base, 'PATCH /api/automations/au2': conflict });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  await user.click(await screen.findByLabelText('On'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(AUTOMATION_MESSAGES.changed);
  await vi.waitFor(() => expect(alert).toHaveFocus());
  mockApi({ ...base, 'GET /api/automations/au2': { body: view({ ...closeDone, version: 9, name: 'Theirs' }) }, 'PATCH /api/automations/au2': { body: { ...closeDone, version: 10 } } });
  await user.click(within(alert).getByRole('button', { name: 'Save over their changes' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(2));
  expect(sent('PATCH')[1]).toEqual({ ...closeInput, enabled: false, version: 9 });
});

test('an automation deleted while it was being changed says so and can no longer be saved; one that is not there is not found', async () => {
  mockApi({ ...base, 'PATCH /api/automations/au2': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  const first = renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  await user.click(await screen.findByLabelText('On'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(AUTOMATION_DELETED);
  expect(within(alert).getByRole('link', { name: 'Back to the app' })).toHaveAttribute('href', '/apps/app1');
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  expect(screen.getByLabelText('On')).not.toBeChecked();
  first.unmount();
  mockApi({ ...base, 'GET /api/automations/nope': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<App />, '/automations/nope/edit');
  expect(await screen.findByRole('link', { name: 'Back to your apps' })).toBeInTheDocument();
});

test('leaving with changes asks first; an automation turned off by its failures says why under On until it is turned on', async () => {
  mockApi({ ...base, 'GET /api/automations/au2': { body: view({ ...closeDone, enabled: false, offReason: 'failures' }) } });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const on = await screen.findByLabelText('On');
  expect(on).not.toBeChecked();
  expect(screen.getByText(RUN_MESSAGES.turnedOff)).toBeInTheDocument();
  await user.click(on);
  expect(screen.queryByText(RUN_MESSAGES.turnedOff)).not.toBeInTheDocument();
  await user.click(screen.getByRole('link', { name: 'Back to the app' }));
  const prompt = await screen.findByRole('alertdialog', { name: LEAVE_AUTOMATION });
  await user.click(within(prompt).getByRole('button', { name: 'Stay' }));
  expect(screen.getByRole('heading', { level: 1, name: 'Edit Close finished work orders' })).toBeInTheDocument();
});

test('a new automation: its table is chosen first and is fixed once the design has an action; an app with no table says to make one', async () => {
  mockApi(base);
  const first = renderApp(<App />, '/apps/app1/automations/new');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { level: 1, name: 'New automation' })).toBeInTheDocument();
  const table = screen.getByLabelText('Table');
  expect(options(table)).toEqual(['Equipment', 'Farm Units', 'Loads', 'Service History', 'Work Orders']);
  expect(screen.getByLabelText('On')).toBeChecked();
  expect(within(group('Trigger')).getByLabelText('Runs when')).toHaveDisplayValue('A record is added');
  await user.selectOptions(table, 'Loads');
  await user.selectOptions(within(group('Trigger')).getByLabelText('Runs when'), 'A record is changed');
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  expect(within(group('Actions')).getByText(AUTOMATION_MESSAGES.actionsNeeded)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Add action' }));
  expect(table).toHaveAttribute('aria-disabled', 'true');
  expect(screen.getByText(TABLE_FIXED)).toBeInTheDocument();
  await user.selectOptions(table, 'Work Orders');
  expect(table).toHaveDisplayValue('Loads');
  first.unmount();
  mockApi({ ...base, 'GET /api/apps/app1/tables': { body: [] } });
  renderApp(<App />, '/apps/app1/automations/new');
  expect(await screen.findByText(NO_TABLES)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to the app' })).toHaveAttribute('href', '/apps/app1');
});

test('actions are added up to five, removed and moved, with focus on what the press leaves', async () => {
  mockApi(base);
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const add = await screen.findByRole('button', { name: 'Add action' });
  expect(options(within(group('Action 1')).getByLabelText('Does'))).toEqual(['Send an email', 'Add a record', 'Change a record']);
  expect(within(group('Action 2')).getByLabelText('Does')).toHaveDisplayValue('Add a record');
  await user.click(add);
  await vi.waitFor(() => expect(within(group('Action 3')).getByLabelText('Does')).toHaveFocus());
  expect(within(group('Action 3')).getByLabelText('Does')).toHaveDisplayValue('Change a record');
  await user.click(add);
  await user.click(add);
  expect(add).toBeDisabled();
  expect(within(group('Actions')).getByText(AUTOMATION_MESSAGES.actionsTooMany)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Remove action 5' }));
  await vi.waitFor(() => expect(within(group('Action 4')).getByLabelText('Does')).toHaveFocus());
  // The second action goes first: it is said, and focus stays with the line that moved.
  await user.click(within(group('Action 2')).getByRole('button', { name: 'Move up' }));
  expect(announced()).toContain('Action 2 moved to position 1 of 4');
  expect(within(group('Action 1')).getByLabelText('Does')).toHaveDisplayValue('Add a record');
  await vi.waitFor(() => expect(within(group('Action 1')).getByRole('button', { name: 'Move down' })).toHaveFocus());
});

test('a person who may not design the app finds no designer by its address', async () => {
  mockApi({ ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] } });
  const first = renderApp(<App />, '/apps/app1/automations/new');
  expect(await screen.findByRole('link', { name: 'Back to your apps' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'New automation' })).toBeNull();
  expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/api/apps/app1/tables'))).toBe(false);
  first.unmount();
  mockApi({ ...base, 'GET /api/automations/au2': { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this app" } } } });
  renderApp(<App />, '/automations/au2/edit');
  expect(await screen.findByRole('link', { name: 'Back to your apps' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
});

test('Save says why it is unavailable: a part that does not fit, or no name', async () => {
  mockApi(base);
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const conditions = await screen.findByRole('group', { name: 'Conditions' });
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save).toBeEnabled();
  // The trigger needs a condition to come to be met.
  await user.click(within(conditions).getByRole('button', { name: 'Remove condition 1' }));
  expect(within(conditions).getByText(AUTOMATION_MESSAGES.reachesNeeds)).toBeInTheDocument();
  expect(save).toBeDisabled();
  expect(announced()).toContain('Fix the parts marked above.');
  await user.selectOptions(within(group('Trigger')).getByLabelText('Runs when'), 'A record is added');
  expect(within(conditions).getByText(NO_CONDITIONS)).toBeInTheDocument();
  expect(within(group('Trigger')).getByText('When a record is added')).toBeInTheDocument();
  expect(save).toBeEnabled();
  await user.clear(screen.getByLabelText('Automation name'));
  expect(save).toBeDisabled();
  expect(announced()).toContain('Give the automation a name.');
});

test('what the check says of a part not yet drawn is shown in that part: a trigger with no date field, an action with nothing set', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/new');
  const user = userEvent.setup();
  const table = await screen.findByLabelText('Table');
  await user.selectOptions(table, 'Equipment');
  await user.selectOptions(within(group('Trigger')).getByLabelText('Runs when'), 'A date in a record arrives');
  expect(within(group('Trigger')).getByText(AUTOMATION_MESSAGES.dateField)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Add action' }));
  expect(within(group('Action 1')).getByText(`Action 1, Fields: ${AUTOMATION_MESSAGES.valuesNeeded}.`)).toBeInTheDocument();
  await user.selectOptions(within(group('Action 1')).getByLabelText('Does'), 'Send an email');
  expect(within(group('Action 1')).getByText(`Action 1, To: ${AUTOMATION_MESSAGES.toNeeded}.`)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
});

test('a trigger with options and an action changed to another kind and back are saved as they were', async () => {
  mockApi({ ...base, 'GET /api/automations/au5': { body: view(dueSoon) }, 'PATCH /api/automations/au5': { body: { ...dueSoon, version: 4 } },
    'PATCH /api/automations/au2': { body: { ...closeDone, version: 5 } } });
  const first = renderApp(<App />, '/automations/au5/edit');
  const user = userEvent.setup();
  expect(await screen.findByText('2 days before Due, at 07:00')).toBeInTheDocument();
  await user.click(screen.getByLabelText('On'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  const { id: _i, appId: _a, tableId: _t, version: _v, offReason: _o, ...dueInput } = dueSoon;
  expect(sent('PATCH')[0]).toEqual({ ...dueInput, enabled: true, version: 3 });
  first.unmount();

  renderApp(<App />, '/automations/au2/edit');
  const does = within(await screen.findByRole('group', { name: 'Action 1' })).getByLabelText('Does');
  await user.selectOptions(does, 'Send an email');
  await user.selectOptions(does, 'Change a record');
  await user.selectOptions(within(group('Trigger')).getByLabelText('Runs when'), 'A record is changed');
  await user.selectOptions(within(group('Trigger')).getByLabelText('Runs when'), 'A record comes to meet the conditions');
  await user.click(screen.getByLabelText('On'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(2));
  expect(sent('PATCH')[1]).toEqual({ ...closeInput, enabled: false, version: 4 });
});

test('a person field is no "me" for an automation: is me is not offered, and a stored one says why', async () => {
  const crew: TableDef = { ...orders, fields: [...orders.fields, field('f_who', 't20', 'Assigned to', 'user', null, 9)] };
  const stored: AutomationView = { ...view(closeDone), table: crew,
    automation: { ...closeDone, filter: { match: 'all', conditions: [{ fieldId: 'f_who', op: 'isMe', value: null }] } } };
  mockApi({ ...base, 'GET /api/apps/app1/tables': { body: farmTables.map((t) => (t.id === crew.id ? crew : t)) },
    'GET /api/automations/au2': { body: stored }, 'GET /api/apps/app1/people': { body: [] } });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const one = await screen.findByRole('group', { name: 'Condition 1' });
  expect(within(one).getByText(AUTOMATION_MESSAGES.noMe)).toBeInTheDocument();
  expect(within(one).getByLabelText('Condition')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.noMe);
  expect(options(within(one).getByLabelText('Condition'))).toEqual(['is me (no longer fits)', 'is', 'is not', 'is empty', 'is not empty']);
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  await user.click(within(group('Conditions')).getByRole('button', { name: 'Add condition' }));
  const two = group('Condition 2');
  await user.selectOptions(within(two).getByLabelText('Field'), 'Assigned to');
  expect(options(within(two).getByLabelText('Condition'))).toEqual(['is', 'is not', 'is empty', 'is not empty']);
  expect(within(two).getByLabelText('Condition')).toHaveDisplayValue('is');
});

const tablesRead = () => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/apps/app1/tables') && (c[1]?.method ?? 'GET') === 'GET').length;
const internal = { status: 500, body: { error: { code: 'internal', message: 'Something went wrong. Try again.' } } };

describe('Try again on a failed first read puts focus on the heading of the page it leads to', () => {
  test('the designer of a saved automation', async () => {
    mockApi({ ...base, 'GET /api/automations/au2': internal });
    renderApp(<App />, '/automations/au2/edit');
    const user = userEvent.setup();
    const again = await screen.findByRole('button', { name: 'Try again' });
    mockApi(base);
    await user.click(again);
    const heading = await screen.findByRole('heading', { level: 1, name: 'Edit Close finished work orders' });
    await vi.waitFor(() => expect(heading).toHaveFocus());
  });

  test('a new automation', async () => {
    mockApi({ ...base, 'GET /api/apps/app1/tables': internal });
    renderApp(<App />, '/apps/app1/automations/new');
    const user = userEvent.setup();
    const again = await screen.findByRole('button', { name: 'Try again' });
    mockApi(base);
    await user.click(again);
    const heading = await screen.findByRole('heading', { level: 1, name: 'New automation' });
    await vi.waitFor(() => expect(heading).toHaveFocus());
  });

  test('an automation that turns out not to be there', async () => {
    mockApi({ ...base, 'GET /api/automations/au2': internal });
    renderApp(<App />, '/automations/au2/edit');
    const user = userEvent.setup();
    const again = await screen.findByRole('button', { name: 'Try again' });
    mockApi({ ...base, 'GET /api/automations/au2': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
    await user.click(again);
    const heading = await screen.findByRole('heading', { level: 1, name: 'Not found' });
    await vi.waitFor(() => expect(heading).toHaveFocus());
  });
});

test('each refused Save is a fresh alert that takes focus', async () => {
  mockApi({ ...base, 'PATCH /api/automations/au2': { status: 422, body: { error: { code: 'invalid', message: 'That could not be saved as it is' } } } });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Automation name'), '!');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent('That could not be saved as it is');
  await vi.waitFor(() => expect(first).toHaveFocus());
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(2));
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
});

test('a refusal about an action reads the tables again and puts focus on that action', async () => {
  const refused = { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { 'actions.1.values.0': 'That record no longer exists' } } } };
  mockApi({ ...base, 'PATCH /api/automations/au2': refused });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Automation name'), '!');
  const before = tablesRead();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(within(group('Action 2')).getByLabelText('Does')).toHaveFocus());
  expect(within(group('Action 2')).getByText('Action 2, field 1: That record no longer exists.')).toBeInTheDocument();
  await vi.waitFor(() => expect(tablesRead()).toBe(before + 1));
});

test('Save over their changes with a design that no longer fits the table as now saved marks the part and sends nothing', async () => {
  const conflict = { status: 409, body: { error: { code: 'conflict', message: AUTOMATION_MESSAGES.changed } } };
  mockApi({ ...base, 'PATCH /api/automations/au2': conflict });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  await user.click(await screen.findByLabelText('On'));
  const before = tablesRead();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  // Another person's save may have changed the tables too: they are read again.
  await vi.waitFor(() => expect(tablesRead()).toBe(before + 1));
  const noStatus = { ...orders, fields: orders.fields.filter((f) => f.id !== 'f_status') };
  mockApi({ ...base, 'GET /api/automations/au2': { body: { ...view({ ...closeDone, version: 9 }), table: noStatus } } });
  await user.click(within(alert).getByRole('button', { name: 'Save over their changes' }));
  expect(await within(group('Condition 1')).findByText(FILTER_MESSAGES.field)).toBeInTheDocument();
  expect(sent('PATCH')).toHaveLength(1);
  expect(screen.getByLabelText('On')).not.toBeChecked();
});

test('a save met by a session that ended opens the sign-in dialog; once signed in everything chosen is there and Save goes through', async () => {
  mockApi({ ...base, 'PATCH /api/automations/au2': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Automation name');
  await user.clear(name);
  await user.type(name, 'Shop orders');
  await user.click(screen.getByLabelText('On'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const dialog = await screen.findByRole('dialog', { name: 'Your session ended' });
  mockApi({ ...base, 'POST /api/auth/login': { body: {} }, 'PATCH /api/automations/au2': { body: { ...closeDone, version: 5 } } });
  await user.type(within(dialog).getByLabelText('Password'), 'correct horse 1');
  await user.click(within(dialog).getByRole('button', { name: 'Sign in' }));
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.getByRole('button', { name: 'Save' })).toHaveFocus();
  expect(screen.getByRole('alert')).toHaveTextContent('Not saved. Your session ended. Sign in, then try again.');
  expect(screen.getByLabelText('Automation name')).toHaveValue('Shop orders');
  expect(screen.getByLabelText('On')).not.toBeChecked();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('heading', { level: 2, name: 'Automations' })).toBeInTheDocument();
  const patches = sent('PATCH');
  expect(patches).toHaveLength(2);
  expect(patches[1]).toEqual(patches[0]);
  expect(patches[1]).toEqual({ ...closeInput, name: 'Shop orders', enabled: false, version: 4 });
});

test('a save with the connection lost says Not saved, and Try again saves', async () => {
  mockApi({ ...base, 'PATCH /api/automations/au2': { body: { ...closeDone, version: 5 } } });
  const answer = fetchMock.getMockImplementation()!;
  let refused = false;
  fetchMock.mockImplementation((input, init) => {
    if (init?.method === 'PATCH' && !refused) {
      refused = true;
      return Promise.reject(new TypeError('Failed to fetch'));
    }
    return answer(input, init);
  });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Automation name'), '!');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent("Not saved. Can't reach Shortline. Check your connection and try again.");
  await user.click(within(alert).getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('heading', { level: 2, name: 'Automations' })).toBeInTheDocument();
  const body = { ...closeInput, name: 'Close finished work orders!', version: 4 };
  // The first never arrived; the second is the same.
  expect(sent('PATCH')).toEqual([body, body]);
});

test('a new automation asks before leaving once its table is chosen', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/new');
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByLabelText('Table'), 'Loads');
  await user.click(screen.getByRole('link', { name: 'Back to the app' }));
  expect(await screen.findByRole('alertdialog', { name: LEAVE_AUTOMATION })).toBeInTheDocument();
});
