import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AutomationView, TableDef } from '@shortline/shared';
import { AUTOMATION_MESSAGES, RUN_MESSAGES, automationNameTaken } from '@shortline/shared/automations';
import { FILTER_MESSAGES } from '@shortline/shared/filter';
import { App } from '../App';
import { field } from '../tables/fixtures';
import { mockApi, mockApiGated, mockApiHolding, owner, renderApp } from '../test-utils';
import { AUTOMATION_DELETED, LEAVE_AUTOMATION, NO_CONDITIONS, NO_TABLES, SAVING_AUTOMATION, TABLE_FIXED } from './AutomationDesigner';
import { SAVED_FIRST_TIME } from './AutomationsSection';
import { PLACEHOLDER_HINT } from './EmailActionEditor';
import { addNet, closeDone, dueSoon, farmTables, orders, overdue, summaries, view } from './fixtures';
import { ANY_CHANGE, SHORT_MONTH, ZONE_HINT, zoneHint } from './TriggerPart';

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/apps/app1/tables': { body: farmTables },
  'GET /api/apps/app1/automations': { body: summaries }, 'GET /api/automations/au1': { body: view(addNet) }, 'GET /api/automations/au2': { body: view(closeDone) },
};
const group = (name: string) => screen.getByRole('group', { name });
const sent = (method: string) => fetchMock.mock.calls.filter((c) => c[1]?.method === method).map((c) => JSON.parse(String(c[1]?.body)));
const { id: _id, appId: _app, tableId: _table, version: _version, offReason: _off, ...closeInput } = closeDone;
const announced = () => screen.getAllByRole('status').map((el) => el.textContent).join(' | ');
const options = (select: HTMLElement) => within(select).getAllByRole('option').map((o) => o.textContent);

test('a saved automation opens with its parts; its trigger changed to two days before Due and saved, the whole automation is sent from its version', async () => {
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

  await user.selectOptions(within(trigger).getByLabelText('Runs when'), 'A date in a record arrives');
  expect(options(within(trigger).getByLabelText('Date field'))).toEqual(['Due', 'Closed on']);
  await user.selectOptions(within(trigger).getByLabelText('When'), 'Days before');
  await user.type(within(trigger).getByLabelText('Days'), '2');
  expect(within(trigger).getByLabelText('Time of day')).toHaveValue('06:00');
  expect(within(trigger).getByText('2 days before Due, at 06:00')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  expect(sent('PATCH')[0]).toEqual({ ...closeInput, trigger: { kind: 'date', fieldId: 'f_due', days: -2, at: '06:00' }, version: 4 });
  // The app page opens with focus on the Automations heading.
  const heading = await screen.findByRole('heading', { level: 2, name: 'Automations' });
  await vi.waitFor(() => expect(heading).toHaveFocus());
});

test('each trigger has its own options, and changing the trigger and back loses none of them', async () => {
  mockApi(base);
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const trigger = await screen.findByRole('group', { name: 'Trigger' });
  const runsWhen = within(trigger).getByLabelText('Runs when');
  await user.selectOptions(runsWhen, 'A record is changed');
  const watched = within(trigger).getByRole('group', { name: 'Only when one of these changes' });
  // The fields a person fills in: no formula, lookup, rollup or files.
  expect(within(watched).getAllByRole('checkbox').map((box) => (box as HTMLInputElement).labels?.[0]?.textContent))
    .toEqual(['Title', 'Equipment', 'Status', 'Due', 'Cost', 'Done', 'Closed on', 'Foreman email']);
  expect(within(watched).getByText(ANY_CHANGE)).toBeInTheDocument();
  await user.click(within(watched).getByLabelText('Status'));
  expect(within(trigger).getByText('When Status is changed')).toBeInTheDocument();

  await user.selectOptions(runsWhen, 'On a schedule');
  await user.selectOptions(within(trigger).getByLabelText('Repeats'), 'On days of the week');
  const days = within(trigger).getByRole('group', { name: 'Days of the week' });
  expect(within(trigger).getByText('Choose at least one day of the week')).toBeInTheDocument();
  await user.click(within(days).getByLabelText('Monday'));
  await user.click(within(days).getByLabelText('Thursday'));
  expect(within(trigger).getByText('On Monday and Thursday at 06:00')).toBeInTheDocument();
  expect(options(within(trigger).getByLabelText('Run for'))).toEqual(['Each record that meets the conditions', 'Once, with no record']);
  await user.selectOptions(within(trigger).getByLabelText('Repeats'), 'On a day of the month');
  await user.type(within(trigger).getByLabelText('Day of the month'), '31');
  expect(within(trigger).getByText(SHORT_MONTH)).toBeInTheDocument();
  expect(within(trigger).getByText('On day 31 of each month at 06:00')).toBeInTheDocument();

  await user.selectOptions(runsWhen, 'A record is changed');
  expect(within(within(trigger).getByRole('group', { name: 'Only when one of these changes' })).getByLabelText('Status')).toBeChecked();
  await user.selectOptions(runsWhen, 'On a schedule');
  expect(within(trigger).getByLabelText('Day of the month')).toHaveValue('31');
  await user.selectOptions(within(trigger).getByLabelText('Repeats'), 'On days of the week');
  expect(within(within(trigger).getByRole('group', { name: 'Days of the week' })).getByLabelText('Thursday')).toBeChecked();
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
  // A held tick box lets Space through to its change handler, which takes nothing, as every held tick box does.
  expect(fireEvent.keyDown(screen.getByLabelText('On'), { key: ' ' })).toBe(true);
  expect(fireEvent.keyDown(screen.getByLabelText('On'), { key: 'Enter' })).toBe(false);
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
  expect(within(group('Only when one of these changes')).getAllByRole('checkbox')).toHaveLength(7);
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

test('a part that does not fit says so where it is and beside Save, which stays unavailable until it is fixed', async () => {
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
  // A time that is not one, under its own box.
  await user.type(screen.getByLabelText('Automation name'), 'Close');
  await user.selectOptions(within(group('Trigger')).getByLabelText('Runs when'), 'A date in a record arrives');
  await user.selectOptions(within(group('Trigger')).getByLabelText('When'), 'Days after');
  expect(within(group('Trigger')).getByLabelText('Days')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.days);
  expect(save).toBeDisabled();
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
  expect(within(group('Action 1')).getByRole('group', { name: 'Fields to set' })).toHaveAccessibleDescription(AUTOMATION_MESSAGES.valuesNeeded);
  await user.selectOptions(within(group('Action 1')).getByLabelText('Does'), 'Send an email');
  // A new email has one address line, nothing typed: each box says what it needs.
  expect(within(group('Action 1')).getByLabelText('Address')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.address);
  // Each box's own message first, then how names in braces work.
  expect(within(group('Action 1')).getByLabelText('Subject')).toHaveAccessibleDescription(`${AUTOMATION_MESSAGES.subject} ${PLACEHOLDER_HINT}`);
  expect(within(group('Action 1')).getByLabelText('Message')).toHaveAccessibleDescription(`${AUTOMATION_MESSAGES.body} ${PLACEHOLDER_HINT}`);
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

describe('Try again on a failed first read stays in place, held and keeping focus, while its read is out', () => {
  test.each([
    ['the designer of a saved automation', '/automations/au2/edit', 'GET /api/automations/au2', 'Edit Close finished work orders'],
    ['a new automation', '/apps/app1/automations/new', 'GET /api/apps/app1/tables', 'New automation'],
  ])('%s, after a first and a second failure', async (_what, address, read, title) => {
    const gate = mockApiGated(base, [read]);
    gate(read).after = internal;
    gate(read).release();
    renderApp(<App />, address);
    const user = userEvent.setup();
    const first = await screen.findByRole('button', { name: 'Try again' });
    const firstAlert = screen.getByRole('alert');
    await user.click(first);
    await vi.waitFor(() => expect(fetchMock.mock.calls.filter((c) => `GET ${new URL(String(c[0]), 'http://localhost').pathname}` === read)).toHaveLength(2));
    // The failure it asked about stays on screen, its button held and focused; a press sends nothing.
    expect(screen.getByRole('button', { name: 'Try again' })).toBe(first);
    expect(first).toHaveAttribute('aria-disabled', 'true');
    expect(first).toHaveFocus();
    expect(screen.getByRole('alert')).toBe(firstAlert);
    await user.click(first);
    expect(fetchMock.mock.calls.filter((c) => `GET ${new URL(String(c[0]), 'http://localhost').pathname}` === read)).toHaveLength(2);
    // It fails again: a fresh alert, and focus on the Try again drawn with it.
    await act(async () => { gate(read).release(); });
    await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(firstAlert));
    const second = screen.getByRole('button', { name: 'Try again' });
    await vi.waitFor(() => expect(second).toHaveFocus());
    expect(second).not.toHaveAttribute('aria-disabled');
    gate(read).after = null;
    await user.click(second);
    expect(second).toHaveFocus();
    await act(async () => { gate(read).release(); });
    const heading = await screen.findByRole('heading', { level: 1, name: title });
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
  // To the control of the setting the message is about, which says it.
  const from = within(within(group('Action 2')).getByRole('group', { name: 'Field 1' })).getByLabelText('From field');
  await vi.waitFor(() => expect(from).toHaveFocus());
  expect(from).toHaveAccessibleDescription('That record no longer exists');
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

test('the trigger is put in words only once its options fit: never a field no longer in the table, never NaN days', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/new');
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByLabelText('Table'), 'Equipment');
  const trigger = group('Trigger');
  await user.selectOptions(within(trigger).getByLabelText('Runs when'), 'A date in a record arrives');
  // Equipment has no date field: the list says so, and no words stand for a trigger that cannot be.
  expect(within(trigger).getByLabelText('Date field')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.dateField);
  expect(within(trigger).getAllByText(AUTOMATION_MESSAGES.dateField)).toHaveLength(1);
  expect(trigger).not.toHaveTextContent('no longer in this table');
  // A table with a date field: the trigger, never set to one, takes its first.
  await user.selectOptions(screen.getByLabelText('Table'), 'Work Orders');
  expect(within(trigger).getByText('On Due, at 06:00')).toBeInTheDocument();
  await user.selectOptions(within(trigger).getByLabelText('When'), 'Days before');
  await user.type(within(trigger).getByLabelText('Days'), 'x2');
  expect(within(trigger).getByLabelText('Days')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.days);
  expect(trigger).not.toHaveTextContent('NaN');
  expect(trigger).not.toHaveTextContent('before Due');
  await user.clear(within(trigger).getByLabelText('Days'));
  await user.type(within(trigger).getByLabelText('Days'), '1');
  expect(within(trigger).getByText('1 day before Due, at 06:00')).toBeInTheDocument();
  expect(within(trigger).getByLabelText('Days')).not.toHaveAccessibleDescription();
});

test('choosing another table keeps the date field chosen and marks it, and drops the old table\'s watched fields', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/new');
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByLabelText('Table'), 'Work Orders');
  const trigger = group('Trigger');
  const runsWhen = within(trigger).getByLabelText('Runs when');
  await user.selectOptions(runsWhen, 'A record is changed');
  await user.click(within(group('Only when one of these changes')).getByLabelText('Status'));
  expect(within(trigger).getByText('When Status is changed')).toBeInTheDocument();
  await user.selectOptions(runsWhen, 'A date in a record arrives');
  await user.selectOptions(within(trigger).getByLabelText('Date field'), 'Closed on');
  expect(within(trigger).getByText('On Closed on, at 06:00')).toBeInTheDocument();

  await user.selectOptions(screen.getByLabelText('Table'), 'Loads');
  const dateField = within(trigger).getByLabelText('Date field');
  expect(options(dateField)).toEqual(['A field no longer in this table', 'Date']);
  expect(dateField).toHaveDisplayValue('A field no longer in this table');
  expect(dateField).toHaveAccessibleDescription(AUTOMATION_MESSAGES.dateField);
  expect(trigger).not.toHaveTextContent('On A field no longer in this table');
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  // The watched fields were the old table's: none is kept.
  await user.selectOptions(runsWhen, 'A record is changed');
  const watched = group('Only when one of these changes');
  expect(within(watched).queryByLabelText('A field no longer in this table')).toBeNull();
  expect(within(watched).queryByText(AUTOMATION_MESSAGES.changedFields)).toBeNull();
  expect(within(trigger).getByText('When a record is changed')).toBeInTheDocument();
  await user.selectOptions(runsWhen, 'A date in a record arrives');
  await user.selectOptions(within(trigger).getByLabelText('Date field'), 'Date');
  expect(options(within(trigger).getByLabelText('Date field'))).toEqual(['Date']);
  expect(within(trigger).getByText('On Date, at 06:00')).toBeInTheDocument();
});

test('a date field only ever given by default is no choice: it follows the table chosen, and nothing is marked', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/new');
  const user = userEvent.setup();
  const table = await screen.findByLabelText('Table');
  await user.selectOptions(table, 'Equipment');
  await user.selectOptions(table, 'Work Orders');
  await user.selectOptions(table, 'Loads');
  const trigger = group('Trigger');
  await user.selectOptions(within(trigger).getByLabelText('Runs when'), 'A date in a record arrives');
  expect(within(trigger).getByText('On Date, at 06:00')).toBeInTheDocument();
  expect(options(within(trigger).getByLabelText('Date field'))).toEqual(['Date']);
  expect(within(trigger).getByLabelText('Date field')).not.toHaveAccessibleDescription();
  expect(trigger.querySelector('.field-error')).toBeNull();
  // The default is followed again however often the table changes, while nothing is chosen.
  await user.selectOptions(table, 'Work Orders');
  expect(within(trigger).getByText('On Due, at 06:00')).toBeInTheDocument();
});

test('the day of the month that the words name is what says a shorter month runs on its last day', async () => {
  mockApi(base);
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const trigger = await screen.findByRole('group', { name: 'Trigger' });
  await user.selectOptions(within(trigger).getByLabelText('Runs when'), 'On a schedule');
  await user.selectOptions(within(trigger).getByLabelText('Repeats'), 'On a day of the month');
  const day = within(trigger).getByLabelText('Day of the month');
  await user.type(day, '031');
  expect(within(trigger).getByText('On day 31 of each month at 06:00')).toBeInTheDocument();
  expect(day).toHaveAccessibleDescription(SHORT_MONTH);
  await user.clear(day);
  await user.type(day, '28');
  expect(within(trigger).getByText('On day 28 of each month at 06:00')).toBeInTheDocument();
  expect(within(trigger).queryByText(SHORT_MONTH)).toBeNull();
  expect(day).not.toHaveAccessibleDescription();
});

test('weekdays ticked in any order are said and sent in the order of the week; a stored order is sent back as it was', async () => {
  mockApi({ ...base, 'GET /api/automations/au3': { body: view(overdue) }, 'PATCH /api/automations/au3': { body: { ...overdue, version: 2 } } });
  const first = renderApp(<App />, '/automations/au3/edit');
  const user = userEvent.setup();
  const trigger = await screen.findByRole('group', { name: 'Trigger' });
  await user.selectOptions(within(trigger).getByLabelText('Repeats'), 'On days of the week');
  const days = within(trigger).getByRole('group', { name: 'Days of the week' });
  await user.click(within(days).getByLabelText('Thursday'));
  await user.click(within(days).getByLabelText('Monday'));
  expect(within(trigger).getByText('On Monday and Thursday at 06:00')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  expect(sent('PATCH')[0].trigger).toEqual({ kind: 'schedule', repeat: { every: 'week', days: [1, 4] }, at: '06:00', each: true });
  await screen.findByRole('heading', { level: 2, name: 'Automations' });
  first.unmount();

  const backwards = { ...overdue, trigger: { kind: 'schedule' as const, repeat: { every: 'week' as const, days: [4, 1] }, at: '06:00', each: true } };
  mockApi({ ...base, 'GET /api/automations/au3': { body: view(backwards) }, 'PATCH /api/automations/au3': { body: { ...backwards, version: 2 } } });
  renderApp(<App />, '/automations/au3/edit');
  await screen.findByRole('group', { name: 'Trigger' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  // The calls of the first page are still counted: this is the second save.
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(2));
  expect(JSON.stringify(sent('PATCH')[1].trigger)).toBe(JSON.stringify(backwards.trigger));
  await screen.findByRole('heading', { level: 2, name: 'Automations' });
});

test('a message about an option not drawn is said under the words and describes Runs when, which takes focus', async () => {
  const onTheDay = { ...closeDone, trigger: { kind: 'date' as const, fieldId: 'f_due', days: 0, at: '06:00' } };
  const refused = { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { 'trigger.days': AUTOMATION_MESSAGES.days } } } };
  mockApi({ ...base, 'GET /api/automations/au2': { body: view(onTheDay) }, 'PATCH /api/automations/au2': refused });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const trigger = await screen.findByRole('group', { name: 'Trigger' });
  expect(within(trigger).getByLabelText('When')).toHaveDisplayValue('On the day');
  expect(within(trigger).getByLabelText('Runs when')).not.toHaveAccessibleDescription();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const runsWhen = within(trigger).getByLabelText('Runs when');
  await vi.waitFor(() => expect(runsWhen).toHaveFocus());
  expect(runsWhen).toHaveAccessibleDescription(AUTOMATION_MESSAGES.days);
  expect(runsWhen).toHaveAttribute('aria-invalid', 'true');
  expect(within(trigger).getAllByText(AUTOMATION_MESSAGES.days)).toHaveLength(1);
});

test("while a save is out the trigger's options are held; a refusal about one of them is said once, at its control, which takes focus", async () => {
  const refused = { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { 'trigger.at': AUTOMATION_MESSAGES.at } } } };
  const gate = mockApiHolding({ ...base, 'GET /api/automations/au5': { body: view(dueSoon) }, 'PATCH /api/automations/au5': refused }, 'PATCH /api/automations/au5');
  renderApp(<App />, '/automations/au5/edit');
  const user = userEvent.setup();
  const trigger = await screen.findByRole('group', { name: 'Trigger' });
  expect(within(trigger).getByLabelText('Date field')).toHaveDisplayValue('Due');
  expect(within(trigger).getByLabelText('When')).toHaveDisplayValue('Days before');
  const days = within(trigger).getByLabelText('Days');
  expect(days).toHaveValue('2');
  expect(days).toHaveAttribute('inputmode', 'numeric');
  const time = within(trigger).getByLabelText('Time of day');
  expect(time).toHaveAttribute('type', 'time');
  // The account's zone, as the automation's read gives it.
  expect(zoneHint('America/Los_Angeles')).toBe("Times are in the account's time zone, America/Los Angeles.");
  expect(time).toHaveAccessibleDescription(zoneHint('America/Los_Angeles'));
  await user.clear(days);
  await user.type(days, '3');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  expect(sent('PATCH')[0].trigger).toEqual({ kind: 'date', fieldId: 'f_due', days: -3, at: '07:00' });
  expect(days).toHaveAttribute('readonly');
  expect(time).toHaveAttribute('readonly');
  for (const name of ['Date field', 'When']) expect(within(trigger).getByLabelText(name)).toHaveAttribute('aria-disabled', 'true');
  await user.type(days, '9');
  expect(days).toHaveValue('3');
  await act(async () => { gate.release(); });
  await vi.waitFor(() => expect(within(trigger).getByLabelText('Time of day')).toHaveFocus());
  expect(within(trigger).getByLabelText('Time of day')).toHaveAccessibleDescription(`${zoneHint('America/Los_Angeles')} ${AUTOMATION_MESSAGES.at}`);
  expect(within(trigger).getAllByText(AUTOMATION_MESSAGES.at)).toHaveLength(1);
  expect(trigger).not.toHaveTextContent('3 days before Due');
  expect(announced()).toContain(`Trigger: ${AUTOMATION_MESSAGES.at}.`);
});

test('a stored schedule on days of the week opens as it was and goes back as it was; a weekday is held while a save is out', async () => {
  const weekly = { ...overdue, filter: { match: 'all' as const, conditions: [] },
    trigger: { kind: 'schedule' as const, repeat: { every: 'week' as const, days: [1, 4] }, at: '05:30', each: false },
    actions: [{ id: 'ac1', kind: 'email' as const, to: [{ kind: 'address' as const, address: 'shop@example.com' }], subject: 'Weekly check', body: 'Look over the shop.' }] };
  const gate = mockApiHolding({ ...base, 'GET /api/automations/au3': { body: view(weekly) }, 'PATCH /api/automations/au3': { body: { ...weekly, version: 2 } } },
    'PATCH /api/automations/au3');
  renderApp(<App />, '/automations/au3/edit');
  const user = userEvent.setup();
  const trigger = await screen.findByRole('group', { name: 'Trigger' });
  expect(within(trigger).getByText('On Monday and Thursday at 05:30')).toBeInTheDocument();
  expect(within(trigger).getByLabelText('Repeats')).toHaveDisplayValue('On days of the week');
  expect(within(trigger).getByLabelText('Run for')).toHaveDisplayValue('Once, with no record');
  const days = within(trigger).getByRole('group', { name: 'Days of the week' });
  expect(within(days).getAllByRole('checkbox').filter((box) => (box as HTMLInputElement).checked)
    .map((box) => (box as HTMLInputElement).labels?.[0]?.textContent)).toEqual(['Monday', 'Thursday']);
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  const friday = within(days).getByLabelText('Friday');
  expect(friday).toHaveAttribute('aria-disabled', 'true');
  await user.click(friday);
  expect(friday).not.toBeChecked();
  for (const name of ['Repeats', 'Run for']) expect(within(trigger).getByLabelText(name)).toHaveAttribute('aria-disabled', 'true');
  await act(async () => { gate.release(); });
  expect(await screen.findByRole('heading', { level: 2, name: 'Automations' })).toBeInTheDocument();
  const { id: _i, appId: _a, tableId: _t, version: _v, offReason: _o, ...weeklyInput } = weekly;
  expect(JSON.stringify(sent('PATCH')[0])).toBe(JSON.stringify({ ...weeklyInput, version: 1 }));
});

test('a record changed can be watched for a change of person, as the check allows', async () => {
  const crew: TableDef = { ...orders, fields: [...orders.fields, field('f_who', 't20', 'Assigned to', 'user', null, 9)] };
  mockApi({ ...base, 'GET /api/apps/app1/tables': { body: farmTables.map((t) => (t.id === crew.id ? crew : t)) },
    'GET /api/automations/au2': { body: { ...view(closeDone), table: crew } }, 'GET /api/apps/app1/people': { body: [] } });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const trigger = await screen.findByRole('group', { name: 'Trigger' });
  await user.selectOptions(within(trigger).getByLabelText('Runs when'), 'A record is changed');
  const watched = group('Only when one of these changes');
  expect(within(watched).getAllByRole('checkbox').map((box) => (box as HTMLInputElement).labels?.[0]?.textContent))
    .toEqual(['Title', 'Equipment', 'Status', 'Due', 'Cost', 'Done', 'Closed on', 'Foreman email', 'Assigned to']);
  await user.click(within(watched).getByLabelText('Assigned to'));
  await user.click(within(watched).getByLabelText('Due'));
  expect(within(trigger).getByText('When Assigned to or Due is changed')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
});

describe('a save whose answer was lost, refused when sent again, is judged by what is stored', () => {
  const lostAnswer = { status: 500, body: { error: { code: 'internal', message: 'Something went wrong. Try again.' } } };
  const taken = { status: 409, body: { error: { code: 'conflict', message: automationNameTaken('Mark done') } } };
  const changed = { status: 409, body: { error: { code: 'conflict', message: AUTOMATION_MESSAGES.changed } } };
  const markDone = { ...closeDone, id: 'au9', version: 1, name: 'Mark done', trigger: { kind: 'added' as const }, filter: { match: 'all' as const, conditions: [] },
    actions: [{ id: 'ac7', kind: 'update' as const, linkFieldId: null, values: [{ fieldId: 'f_title', source: { from: 'fixed' as const, value: 'Finished' } }] }] };
  const withMarkDone = [...summaries, { id: 'au9', tableId: 't20', tableName: 'Work Orders', name: 'Mark done', trigger: 'added' as const, enabled: true, offReason: null, failedInARow: 0 }];

  test.each([
    ['a new automation whose name is then taken by it', true],
    ['a new automation whose name is taken by another', false],
  ])('%s', async (_what, same) => {
    mockApi({ ...base, 'POST /api/tables/t20/automations': lostAnswer });
    renderApp(<App />, '/apps/app1/automations/new');
    const user = userEvent.setup();
    await user.selectOptions(await screen.findByLabelText('Table'), 'Work Orders');
    await user.type(screen.getByLabelText('Automation name'), 'Mark done');
    await user.click(screen.getByRole('button', { name: 'Add action' }));
    await user.click(within(group('Action 1')).getByRole('button', { name: 'Add field' }));
    const line = within(within(group('Action 1')).getByRole('group', { name: 'Field 1' }));
    await user.selectOptions(line.getByLabelText('Field'), 'Title');
    await user.type(line.getByLabelText('Value'), 'Finished');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    const stored = same ? markDone : { ...markDone, enabled: false };
    mockApi({ ...base, 'POST /api/tables/t20/automations': taken, 'GET /api/apps/app1/automations': { body: withMarkDone },
      'GET /api/automations/au9': { body: view(stored) } });
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    await vi.waitFor(() => expect(sent('POST')).toHaveLength(2));
    if (same) {
      const heading = await screen.findByRole('heading', { level: 2, name: 'Automations' });
      await vi.waitFor(() => expect(heading).toHaveFocus());
      await vi.waitFor(() => expect(announced()).toContain(SAVED_FIRST_TIME));
      expect(screen.getByRole('group', { name: 'Mark done, place 4 of 4' })).toBeInTheDocument();
    } else {
      const name = screen.getByLabelText('Automation name');
      await vi.waitFor(() => expect(name).toHaveAccessibleDescription(automationNameTaken('Mark done')));
      expect(screen.getByRole('heading', { level: 1, name: 'New automation' })).toBeInTheDocument();
    }
    expect(sent('POST')).toHaveLength(2);
  });

  test.each([
    ['a saved automation whose version then moved by that save', true],
    ['a saved automation whose version moved by another save', false],
  ])('%s', async (_what, same) => {
    mockApi({ ...base, 'PATCH /api/automations/au2': lostAnswer });
    renderApp(<App />, '/automations/au2/edit');
    const user = userEvent.setup();
    await user.click(await screen.findByLabelText('On'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    const stored = same ? { ...closeDone, enabled: false, version: 5 } : { ...closeDone, name: 'Close done', version: 5 };
    mockApi({ ...base, 'PATCH /api/automations/au2': changed, 'GET /api/automations/au2': { body: view(stored) } });
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(2));
    if (same) {
      const heading = await screen.findByRole('heading', { level: 2, name: 'Automations' });
      await vi.waitFor(() => expect(heading).toHaveFocus());
      await vi.waitFor(() => expect(announced()).toContain(SAVED_FIRST_TIME));
    } else {
      await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(AUTOMATION_MESSAGES.changed));
      expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Save over their changes' })).toBeInTheDocument();
      expect(screen.getByLabelText('On')).not.toBeChecked();
    }
    expect(sent('PATCH')).toHaveLength(2);
  });

  /** A value as Postgres `jsonb` gives it back: each object's keys shorter first, then by their bytes. */
  const jsonbOrder = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(jsonbOrder);
    if (typeof value !== 'object' || value === null) return value;
    const bytes = (k: string) => Buffer.from(k, 'utf8');
    const keys = Object.keys(value).sort((a, b) => a.length - b.length || Buffer.compare(bytes(a), bytes(b)));
    return Object.fromEntries(keys.map((k) => [k, jsonbOrder((value as Record<string, unknown>)[k])]));
  };
  /** What the server stores of a sent body: the body in `jsonb`'s order, its actions given ids. */
  const storedOf = (base: AutomationView['automation'], body: Record<string, unknown>, version: number) => {
    const { version: _sentVersion, ...rest } = body;
    const actions = (rest.actions as Record<string, unknown>[]).map((a, i) => ({ id: `ac${i + 1}`, ...a }));
    return jsonbOrder({ ...base, ...rest, actions, version }) as AutomationView['automation'];
  };
  /** A schedule for each record, whose keys `jsonb` reorders as it does a condition's and a field setting's. */
  async function designScheduled(user: ReturnType<typeof userEvent.setup>) {
    await user.selectOptions(within(group('Trigger')).getByLabelText('Runs when'), 'On a schedule');
  }
  /** Status is Done. */
  async function addCondition(user: ReturnType<typeof userEvent.setup>) {
    await user.click(within(group('Conditions')).getByRole('button', { name: 'Add condition' }));
    const condition = within(group('Condition 1'));
    await user.selectOptions(condition.getByLabelText('Field'), 'Status');
    await user.selectOptions(condition.getByLabelText('Choice'), 'Done');
  }

  test('a new automation whose stored design comes back in the order the database keeps its keys', async () => {
    mockApi({ ...base, 'POST /api/tables/t20/automations': lostAnswer });
    renderApp(<App />, '/apps/app1/automations/new');
    const user = userEvent.setup();
    await user.selectOptions(await screen.findByLabelText('Table'), 'Work Orders');
    await user.type(screen.getByLabelText('Automation name'), 'Mark done');
    await designScheduled(user);
    await addCondition(user);
    await user.click(screen.getByRole('button', { name: 'Add action' }));
    await user.click(within(group('Action 1')).getByRole('button', { name: 'Add field' }));
    const line = within(within(group('Action 1')).getByRole('group', { name: 'Field 1' }));
    await user.selectOptions(line.getByLabelText('Field'), 'Title');
    await user.type(line.getByLabelText('Value'), 'Finished');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    const stored = storedOf(markDone, sent('POST')[0], 1);
    expect(JSON.stringify(stored)).not.toBe(JSON.stringify({ ...markDone, ...sent('POST')[0] }));
    mockApi({ ...base, 'POST /api/tables/t20/automations': taken, 'GET /api/apps/app1/automations': { body: withMarkDone },
      'GET /api/automations/au9': { body: view(stored) } });
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    const heading = await screen.findByRole('heading', { level: 2, name: 'Automations' });
    await vi.waitFor(() => expect(heading).toHaveFocus());
    await vi.waitFor(() => expect(announced()).toContain(SAVED_FIRST_TIME));
    expect(sent('POST')).toHaveLength(2);
  });

  test('a saved automation whose stored design comes back in the order the database keeps its keys', async () => {
    mockApi({ ...base, 'PATCH /api/automations/au2': lostAnswer });
    renderApp(<App />, '/automations/au2/edit');
    const user = userEvent.setup();
    // Its condition and its field settings are stored already; the trigger becomes a schedule.
    await screen.findByLabelText('On');
    await designScheduled(user);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    const stored = storedOf(closeDone, sent('PATCH')[0], 5);
    mockApi({ ...base, 'PATCH /api/automations/au2': changed, 'GET /api/automations/au2': { body: view(stored) } });
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    const heading = await screen.findByRole('heading', { level: 2, name: 'Automations' });
    await vi.waitFor(() => expect(heading).toHaveFocus());
    await vi.waitFor(() => expect(announced()).toContain(SAVED_FIRST_TIME));
    expect(sent('PATCH')).toHaveLength(2);
  });
});

test('an automation opened again shows what is stored now, not what was read the first time', async () => {
  mockApi(base);
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  expect(await screen.findByLabelText('Automation name')).toHaveValue('Close finished work orders');
  await user.click(screen.getByRole('link', { name: 'Back to the app' }));
  await screen.findByRole('heading', { level: 2, name: 'Automations' });
  // Saved elsewhere meanwhile: renamed, turned off, a later version.
  const now = { ...closeDone, name: 'Close done', enabled: false, version: 9 };
  mockApi({ ...base, 'GET /api/automations/au2': { body: view(now) }, 'PATCH /api/automations/au2': { body: { ...now, version: 10 } } });
  await user.click(screen.getByRole('link', { name: 'Edit Close finished work orders' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Edit Close done' })).toBeInTheDocument();
  expect(screen.getByLabelText('Automation name')).toHaveValue('Close done');
  expect(screen.getByLabelText('On')).not.toBeChecked();
  await user.type(screen.getByLabelText('Automation name'), '!');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  expect(sent('PATCH')[0]).toMatchObject({ name: 'Close done!', enabled: false, version: 9 });
});

test('saved over another person\'s changes, left and opened again after a third save, it shows what is stored now', async () => {
  const conflict = { status: 409, body: { error: { code: 'conflict', message: AUTOMATION_MESSAGES.changed } } };
  mockApi({ ...base, 'PATCH /api/automations/au2': conflict });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  await user.click(await screen.findByLabelText('On'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  const theirs = { ...closeDone, version: 9, name: 'Theirs' };
  mockApi({ ...base, 'GET /api/automations/au2': { body: view(theirs) }, 'PATCH /api/automations/au2': { body: { ...closeDone, enabled: false, version: 10 } } });
  await user.click(within(alert).getByRole('button', { name: 'Save over their changes' }));
  await screen.findByRole('heading', { level: 2, name: 'Automations' });
  // Saved elsewhere since: renamed, turned on, a later version. Its read is held, so nothing kept from before can be drawn meanwhile.
  const now = { ...closeDone, name: 'Close done', enabled: true, version: 11 };
  const gate = mockApiHolding({ ...base, 'GET /api/automations/au2': { body: view(now) }, 'PATCH /api/automations/au2': { body: { ...now, version: 12 } } },
    'GET /api/automations/au2');
  await user.click(screen.getByRole('link', { name: 'Edit Close finished work orders' }));
  expect(await screen.findByText('Loading automation...')).toBeInTheDocument();
  expect(screen.queryByLabelText('Automation name')).not.toBeInTheDocument();
  gate.release();
  const name = await screen.findByLabelText('Automation name');
  expect(name).toHaveValue('Close done');
  expect(screen.getByLabelText('On')).toBeChecked();
  await user.type(name, '!');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(3));
  expect(sent('PATCH')[2]).toMatchObject({ name: 'Close done!', enabled: true, version: 11 });
});

test('Save over their changes is unavailable while the design does not fit, so a press never leaves the page held', async () => {
  const conflict = { status: 409, body: { error: { code: 'conflict', message: AUTOMATION_MESSAGES.changed } } };
  mockApi({ ...base, 'PATCH /api/automations/au2': conflict });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  await user.click(await screen.findByLabelText('On'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  // A typed value not yet typed: the page's own mark, which the check of the design as now saved would not make.
  await user.click(within(group('Action 1')).getByRole('button', { name: 'Add field' }));
  await user.selectOptions(within(within(group('Action 1')).getByRole('group', { name: 'Field 2' })).getByLabelText('Field'), 'Title');
  const over = within(alert).getByRole('button', { name: 'Save over their changes' });
  expect(over).toBeDisabled();
  await user.click(over);
  expect(announced()).not.toContain(SAVING_AUTOMATION);
  expect(screen.getByLabelText('Automation name')).not.toHaveAttribute('readonly');
  expect(sent('PATCH')).toHaveLength(1);
  // Filled in, it is offered again and goes through.
  await user.type(within(within(group('Action 1')).getByRole('group', { name: 'Field 2' })).getByLabelText('Value'), 'Closed');
  expect(over).toBeEnabled();
});

test('a new automation whose table is changed keeps none of the old table\'s watched fields', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/new');
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByLabelText('Table'), 'Work Orders');
  const trigger = group('Trigger');
  await user.selectOptions(within(trigger).getByLabelText('Runs when'), 'A record is changed');
  const watched = () => within(trigger).getByRole('group', { name: 'Only when one of these changes' });
  await user.click(within(watched()).getByLabelText('Title'));
  await user.click(within(watched()).getByLabelText('Status'));
  await user.selectOptions(screen.getByLabelText('Table'), 'Loads');
  expect(within(watched()).getAllByRole('checkbox').filter((box) => (box as HTMLInputElement).checked)).toHaveLength(0);
  expect(trigger).not.toHaveTextContent('A field no longer in this table');
  expect(within(trigger).getByText(ANY_CHANGE)).toBeInTheDocument();
});

test("the new-automation page names the account's time zone, as the apps list gives it", async () => {
  mockApi({ ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'owner', timeZone: 'America/Chicago' }] } });
  renderApp(<App />, '/apps/app1/automations/new');
  const user = userEvent.setup();
  await user.selectOptions(within(await screen.findByRole('group', { name: 'Trigger' })).getByLabelText('Runs when'), 'On a schedule');
  expect(within(group('Trigger')).getByLabelText('Time of day')).toHaveAccessibleDescription(zoneHint('America/Chicago'));
  expect(zoneHint('America/Chicago')).toBe("Times are in the account's time zone, America/Chicago.");
});

test('an apps list that does not name the zone leaves the new-automation page saying only that times are in it', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/new');
  const user = userEvent.setup();
  await user.selectOptions(within(await screen.findByRole('group', { name: 'Trigger' })).getByLabelText('Runs when'), 'On a schedule');
  expect(within(group('Trigger')).getByLabelText('Time of day')).toHaveAccessibleDescription(ZONE_HINT);
});
