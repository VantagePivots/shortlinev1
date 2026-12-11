import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AUTOMATION_MESSAGES, requiredMissing } from '@tabulary/shared/automations';
import { FIELD_GONE_NAME, FILTER_MESSAGES } from '@tabulary/shared/filter';
import { App } from '../App';
import { machine } from '../tables/fixtures';
import { FIX_PARTS } from '../reports/ReportDesigner';
import { mockApi, mockApiHolding, owner, renderApp } from '../test-utils';
import { SAVING_AUTOMATION } from './AutomationDesigner';
import { CHOOSE_FIELD, FIELDS_WAIT, NO_MORE_FIELDS, REQUIRED_HINT, TABLE_GONE_HINT, TABLE_GONE_NAME } from './ActionsPart';
import { addNet, closeDone, farmTables, summaries, view } from './fixtures';

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/apps/app1/tables': { body: farmTables },
  'GET /api/apps/app1/forms': { body: [] }, 'GET /api/apps/app1/reports': { body: [] },
  'GET /api/apps/app1/automations': { body: summaries }, 'GET /api/automations/au2': { body: view(closeDone) },
  'GET /api/tables/t21/records': { body: { items: [machine('1', 'JD 8245R')], nextCursor: null } },
};
const group = (name: string) => screen.getByRole('group', { name });
const inAction = (n: number) => within(group(`Action ${n}`));
const posted = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => [String(c[0]), JSON.parse(String(c[1]?.body))]);
const options = (select: HTMLElement) => within(select).getAllByRole('option').map((o) => o.textContent);
const input = ({ id: _id, appId: _app, tableId: _table, version: _version, offReason: _off, ...rest }: typeof addNet) => rest;
const blankIds = <T extends { actions: { id: string }[] }>(a: T): T => ({ ...a, actions: a.actions.map((action) => ({ ...action, id: '' })) });
const patched = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'PATCH').map((c) => JSON.parse(String(c[1]?.body)));
const announced = () => screen.getAllByRole('status').map((el) => el.textContent).join(' | ');

test('the farm manager builds Add net to inventory from nothing and saves it', async () => {
  mockApi({ ...base, 'POST /api/tables/t12/automations': { status: 201, body: addNet } });
  renderApp(<App />, '/apps/app1/automations/new');
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByLabelText('Table'), 'Loads');
  await user.type(screen.getByLabelText('Automation name'), 'Add net to inventory');
  await user.click(screen.getByRole('button', { name: 'Add action' }));
  const one = inAction(1);
  // Truck links to a table that is not one of the app's, so it is not offered.
  expect(options(one.getByLabelText('Record'))).toEqual(['This record', 'The record in Farm unit']);
  expect(one.getByText(AUTOMATION_MESSAGES.valuesNeeded)).toBeInTheDocument();
  await user.selectOptions(one.getByLabelText('Record'), 'The record in Farm unit');
  await user.click(one.getByRole('button', { name: 'Add field' }));
  const line = within(one.getByRole('group', { name: 'Field 1' }));
  await vi.waitFor(() => expect(line.getByLabelText('Field')).toHaveFocus());
  // The fields of Farm Units, the table the link points to; none is chosen yet.
  expect(options(line.getByLabelText('Field'))).toEqual(['', 'Name', 'Inventory']);
  await user.selectOptions(line.getByLabelText('Field'), 'Inventory');
  expect(options(line.getByLabelText('Set to'))).toEqual(['A typed value', 'A field of this record', 'Increased by', 'Decreased by', 'Empty']);
  await user.selectOptions(line.getByLabelText('Set to'), 'Increased by');
  // Only the load's fields that hold numbers, its formula among them; none is chosen yet.
  expect(options(line.getByLabelText('By field'))).toEqual(['', 'Gross', 'Tare', 'Net weight']);
  await user.selectOptions(line.getByLabelText('By field'), 'Net weight');
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save).toBeEnabled();
  await user.click(save);
  await vi.waitFor(() => expect(posted()).toHaveLength(1));
  expect(posted()[0]).toEqual(['/api/tables/t12/automations', blankIds(input(addNet))]);
});

test('the foreman builds Close finished work orders: Closed on set to today, and a record added to Service History from the work order', async () => {
  mockApi({ ...base, 'POST /api/tables/t20/automations': { status: 201, body: closeDone } });
  renderApp(<App />, '/apps/app1/automations/new');
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByLabelText('Table'), 'Work Orders');
  await user.type(screen.getByLabelText('Automation name'), 'Close finished work orders');
  await user.selectOptions(within(group('Trigger')).getByLabelText('Runs when'), 'A record comes to meet the conditions');
  await user.click(screen.getByRole('button', { name: 'Add condition' }));
  const c1 = within(group('Condition 1'));
  await user.selectOptions(c1.getByLabelText('Field'), 'Status');
  await user.selectOptions(c1.getByLabelText('Choice'), 'Done');

  await user.click(screen.getByRole('button', { name: 'Add action' }));
  await user.click(inAction(1).getByRole('button', { name: 'Add field' }));
  const closed = within(inAction(1).getByRole('group', { name: 'Field 1' }));
  await user.selectOptions(closed.getByLabelText('Field'), 'Closed on');
  expect(options(closed.getByLabelText('Set to'))).toEqual(['A typed value', 'A field of this record', 'Today', 'Empty']);
  await user.selectOptions(closed.getByLabelText('Set to'), 'Today');

  await user.click(screen.getByRole('button', { name: 'Add action' }));
  await user.selectOptions(inAction(2).getByLabelText('Does'), 'Add a record');
  expect(inAction(2).getByText(AUTOMATION_MESSAGES.addTable)).toBeInTheDocument();
  expect(inAction(2).getByRole('button', { name: 'Add field' })).toBeDisabled();
  await user.selectOptions(inAction(2).getByLabelText('Table'), 'Service History');
  expect(REQUIRED_HINT(['Machine'])).toBe('This table requires: Machine.');
  expect(inAction(2).getByText('This table requires: Machine.')).toBeInTheDocument();
  await user.click(inAction(2).getByRole('button', { name: 'Add field' }));
  const hMachine = within(inAction(2).getByRole('group', { name: 'Field 1' }));
  await user.selectOptions(hMachine.getByLabelText('Field'), 'Machine');
  // A new record has nothing to increase, and a link takes only a link to the same table.
  await user.selectOptions(hMachine.getByLabelText('Set to'), 'A field of this record');
  expect(options(hMachine.getByLabelText('From field'))).toEqual(['', 'Equipment']);
  await user.selectOptions(hMachine.getByLabelText('From field'), 'Equipment');
  // Cost is not set yet: the table's required field is, so only Cost is left to choose.
  await user.click(inAction(2).getByRole('button', { name: 'Add field' }));
  const hCost = within(inAction(2).getByRole('group', { name: 'Field 2' }));
  expect(options(hCost.getByLabelText('Field'))).toEqual(['', 'Cost', 'Day']);
  await user.selectOptions(hCost.getByLabelText('Field'), 'Cost');
  // A new record's fields start empty, so emptying one is not offered.
  expect(options(hCost.getByLabelText('Set to'))).toEqual(['A typed value', 'A field of this record']);
  await user.selectOptions(hCost.getByLabelText('Set to'), 'A field of this record');
  expect(options(hCost.getByLabelText('From field'))).toEqual(['', 'Cost']);
  await user.selectOptions(hCost.getByLabelText('From field'), 'Cost');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(posted()).toHaveLength(1));
  expect(posted()[0]).toEqual(['/api/tables/t20/automations', blankIds(input(closeDone))]);
});

test('a typed value is entered with the field\'s own editor and kept exactly: a number as its text, a choice, yes or no, a day, a linked record', async () => {
  mockApi({ ...base, 'PATCH /api/automations/au2': { body: { ...closeDone, version: 5 } } });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const one = () => inAction(1);
  await screen.findByRole('group', { name: 'Action 1' });
  const typed = async (m: number, fieldName: string) => {
    await user.click(one().getByRole('button', { name: 'Add field' }));
    const line = within(one().getByRole('group', { name: `Field ${m}` }));
    await user.selectOptions(line.getByLabelText('Field'), fieldName);
    expect(line.getByLabelText('Set to')).toHaveDisplayValue('A typed value');
    return line;
  };
  await user.type((await typed(2, 'Cost')).getByLabelText('Value'), '1250.500');
  await user.selectOptions((await typed(3, 'Status')).getByLabelText('Value'), 'Waiting');
  await user.selectOptions((await typed(4, 'Done')).getByLabelText('Value'), 'Yes');
  await user.type((await typed(5, 'Title')).getByLabelText('Value'), 'Closed by the shop');
  const link = await typed(6, 'Equipment');
  await user.type(link.getByRole('searchbox', { name: 'Search for Value' }), 'jd');
  await user.click(await link.findByRole('button', { name: 'JD 8245R' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const sent = await vi.waitFor(() => {
    const patch = fetchMock.mock.calls.find((c) => c[1]?.method === 'PATCH');
    expect(patch).toBeDefined();
    return JSON.parse(String(patch![1]?.body));
  });
  expect(sent.actions[0].values).toEqual([
    { fieldId: 'f_closed', source: { from: 'today' } }, { fieldId: 'f_cost', source: { from: 'fixed', value: '1250.500' } },
    { fieldId: 'f_status', source: { from: 'fixed', value: 'Waiting' } }, { fieldId: 'f_done', source: { from: 'fixed', value: true } },
    { fieldId: 'f_title', source: { from: 'fixed', value: 'Closed by the shop' } }, { fieldId: 'f_machine', source: { from: 'fixed', value: { id: '1', label: 'JD 8245R' } } }]);
});

test('a setting that does not fit says so under the control it is about; removing a field puts focus on the next', async () => {
  const wrong = { ...closeDone, actions: [{ ...closeDone.actions[0]!, values: [{ fieldId: 'f_cost', source: { from: 'today' as const } }, { fieldId: 'f_closed', source: { from: 'field' as const, fieldId: 'f_cost' } }] },
    { ...closeDone.actions[1]!, values: [{ fieldId: 'f_hcost', source: { from: 'field' as const, fieldId: 'f_cost' } }] }] };
  mockApi({ ...base, 'GET /api/automations/au2': { body: view(wrong) } });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const first = within(await screen.findByRole('group', { name: 'Action 1' }));
  expect(within(first.getByRole('group', { name: 'Field 1' })).getByLabelText('Set to')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.today);
  expect(within(first.getByRole('group', { name: 'Field 2' })).getByLabelText('From field')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.sourceKind);
  expect(inAction(2).getByText(requiredMissing(['Machine']))).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  await user.click(first.getByRole('button', { name: 'Remove field 1' }));
  await vi.waitFor(() => expect(within(inAction(1).getByRole('group', { name: 'Field 1' })).getByLabelText('Field')).toHaveFocus());
  expect(within(inAction(1).getByRole('group', { name: 'Field 1' })).getByLabelText('Field')).toHaveDisplayValue('Closed on');
  await user.click(inAction(1).getByRole('button', { name: 'Remove field 1' }));
  await vi.waitFor(() => expect(inAction(1).getByRole('button', { name: 'Add field' })).toHaveFocus());
});

test('a new automation is saved: while it is out every control of its actions is held and the status says so; then the app page opens on Automations', async () => {
  const gate = mockApiHolding({ ...base, 'POST /api/tables/t20/automations': { status: 201, body: { ...closeDone, id: 'au9', name: 'Mark done' } } },
    'POST /api/tables/t20/automations');
  renderApp(<App />, '/apps/app1/automations/new');
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByLabelText('Table'), 'Work Orders');
  await user.type(screen.getByLabelText('Automation name'), 'Mark done');
  await user.click(screen.getByRole('button', { name: 'Add action' }));
  await user.click(inAction(1).getByRole('button', { name: 'Add field' }));
  const line = within(inAction(1).getByRole('group', { name: 'Field 1' }));
  await user.selectOptions(line.getByLabelText('Field'), 'Title');
  await user.type(line.getByLabelText('Value'), 'Finished');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(posted()).toHaveLength(1));
  expect(posted()[0]).toEqual(['/api/tables/t20/automations', { name: 'Mark done', enabled: true, trigger: { kind: 'added' }, filter: { match: 'all', conditions: [] },
    actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: 'f_title', source: { from: 'fixed', value: 'Finished' } }] }] }]);
  expect(announced()).toContain(SAVING_AUTOMATION);
  for (const control of [inAction(1).getByLabelText('Record'), line.getByLabelText('Field'), line.getByLabelText('Set to'),
    inAction(1).getByRole('button', { name: 'Add field' }), line.getByRole('button', { name: 'Remove field 1' })]) {
    expect(control).toHaveAttribute('aria-disabled', 'true');
  }
  expect(line.getByLabelText('Value')).toHaveAttribute('readonly');
  await user.selectOptions(line.getByLabelText('Set to'), 'A field of this record');
  await user.click(inAction(1).getByRole('button', { name: 'Add field' }));
  expect(line.getByLabelText('Set to')).toHaveDisplayValue('A typed value');
  expect(inAction(1).queryByRole('group', { name: 'Field 2' })).toBeNull();
  await act(async () => { gate.release(); });
  // The app page opens with focus on the Automations heading.
  const heading = await screen.findByRole('heading', { level: 2, name: 'Automations' });
  await vi.waitFor(() => expect(heading).toHaveFocus());
  expect(screen.getByRole('heading', { level: 1, name: 'Build' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(posted()).toHaveLength(1);
});

test('a line of an action that adds a record keeps the settings of each table it has been given; nothing of another table is sent', async () => {
  mockApi({ ...base, 'PATCH /api/automations/au2': { body: { ...closeDone, version: 5 } } });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const two = within(await screen.findByRole('group', { name: 'Action 2' }));
  await user.selectOptions(two.getByLabelText('Table'), 'Equipment');
  expect(two.queryByRole('group', { name: 'Field 1' })).toBeNull();
  expect(two.getByText(AUTOMATION_MESSAGES.valuesNeeded)).toBeInTheDocument();
  await user.click(two.getByRole('button', { name: 'Add field' }));
  await user.selectOptions(within(two.getByRole('group', { name: 'Field 1' })).getByLabelText('Field'), 'Name');
  await user.type(within(two.getByRole('group', { name: 'Field 1' })).getByLabelText('Value'), 'Spare');
  await user.selectOptions(two.getByLabelText('Table'), 'Service History');
  expect(within(two.getByRole('group', { name: 'Field 1' })).getByLabelText('Field')).toHaveDisplayValue('Machine');
  expect(within(two.getByRole('group', { name: 'Field 2' })).getByLabelText('From field')).toHaveDisplayValue('Cost');
  await user.selectOptions(two.getByLabelText('Table'), 'Equipment');
  expect(within(two.getByRole('group', { name: 'Field 1' })).getByLabelText('Value')).toHaveValue('Spare');
  await user.selectOptions(two.getByLabelText('Table'), 'Service History');

  // A value typed for one field, or one way, is still there on coming back to it.
  const one = inAction(1);
  await user.click(one.getByRole('button', { name: 'Add field' }));
  const line = within(one.getByRole('group', { name: 'Field 2' }));
  await user.selectOptions(line.getByLabelText('Field'), 'Cost');
  await user.type(line.getByLabelText('Value'), '12');
  await user.selectOptions(line.getByLabelText('Field'), 'Title');
  expect(line.getByLabelText('Value')).toHaveValue('');
  await user.selectOptions(line.getByLabelText('Field'), 'Cost');
  expect(line.getByLabelText('Value')).toHaveValue('12');
  await user.selectOptions(line.getByLabelText('Set to'), 'Increased by');
  expect(line.getByLabelText('By field')).toHaveDisplayValue('');
  await user.selectOptions(line.getByLabelText('By field'), 'Cost');
  await user.selectOptions(line.getByLabelText('Set to'), 'A typed value');
  expect(line.getByLabelText('Value')).toHaveValue('12');
  await user.click(one.getByRole('button', { name: 'Remove field 2' }));

  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(patched()).toHaveLength(1));
  const { id: _i, appId: _a, tableId: _t, version: _v, offReason: _o, ...closeInput } = closeDone;
  expect(patched()[0]).toEqual({ ...closeInput, version: 4 });
});

test('a choice that is no longer offered is listed by its name and marked; a schedule with no record offers only what needs none', async () => {
  const truck = { ...addNet, actions: [{ ...addNet.actions[0]!, linkFieldId: 'f_truck' }] };
  mockApi({ ...base, 'GET /api/automations/au1': { body: view(truck) } });
  const first = renderApp(<App />, '/automations/au1/edit');
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  expect(one.getByLabelText('Record')).toHaveDisplayValue('The record in Truck');
  expect(one.getByLabelText('Record')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.linkField);
  expect(one.getByRole('button', { name: 'Add field' })).toBeDisabled();
  expect(one.getByText(FIELDS_WAIT.update)).toBeInTheDocument();
  first.unmount();

  mockApi(base);
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const trigger = within(await screen.findByRole('group', { name: 'Trigger' }));
  await user.selectOptions(trigger.getByLabelText('Runs when'), 'On a schedule');
  await user.selectOptions(trigger.getByLabelText('Run for'), 'Once, with no record');
  expect(options(within(inAction(1).getByRole('group', { name: 'Field 1' })).getByLabelText('Set to'))).toEqual(['A typed value', 'Today', 'Empty']);
  expect(inAction(1).getByText(AUTOMATION_MESSAGES.noRecord)).toBeInTheDocument();
  const machineLine = within(inAction(2).getByRole('group', { name: 'Field 1' }));
  // The stored way is still shown, so it is seen and can be changed.
  expect(machineLine.getByLabelText('Set to')).toHaveDisplayValue('A field of this record');
  expect(machineLine.getByLabelText('From field')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.noRecord);
});

test('a refused save about a setting puts focus on the control the message is about', async () => {
  const refused = { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: {
    'actions.0.values.1': 'That number is too large for this field', 'actions.1.tableId': AUTOMATION_MESSAGES.addTable } } } };
  mockApi({ ...base, 'PATCH /api/automations/au2': refused });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  await user.click(one.getByRole('button', { name: 'Add field' }));
  const line = within(one.getByRole('group', { name: 'Field 2' }));
  await user.selectOptions(line.getByLabelText('Field'), 'Cost');
  await user.type(line.getByLabelText('Value'), '99999999999');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(line.getByLabelText('Value')).toHaveFocus());
  expect(line.getByLabelText('Value')).toHaveAccessibleDescription('That number is too large for this field');
  expect(inAction(2).getByLabelText('Table')).toHaveAccessibleDescription(`${AUTOMATION_MESSAGES.addTable} ${REQUIRED_HINT(['Machine'])}`);
  // Said where it is, not again as a line of the action.
  expect(one.queryByText(/^Action 1, field 2/)).toBeNull();
});

const { id: _ci, appId: _ca, tableId: _ct, version: _cv, offReason: _co, ...closeInput } = closeDone;
const JD = { id: '1', label: 'JD 8245R' };
/** Close finished work orders with a typed link (and, given, a tick box) set as well on the work order. */
const withLink = (label: string | null, more: { fieldId: string; source: { from: 'fixed'; value: boolean } }[] = []) => ({ ...closeDone, actions: [
  { ...closeDone.actions[0]!, values: [{ fieldId: 'f_closed', source: { from: 'today' as const } },
    { fieldId: 'f_machine', source: { from: 'fixed' as const, value: { id: '1', label } } }, ...more] }, closeDone.actions[1]!] });
const refusedAt = (fields: Record<string, string>) => ({ status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields } } });

test('a refusal at a typed link is said by the control that has focus: Change, then the search box', async () => {
  mockApi({ ...base, 'GET /api/automations/au2': { body: view(withLink('JD 8245R')) },
    'PATCH /api/automations/au2': refusedAt({ 'actions.0.values.1': FILTER_MESSAGES.recordGone }) });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const line = within(within(await screen.findByRole('group', { name: 'Action 1' })).getByRole('group', { name: 'Field 2' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const change = line.getByRole('button', { name: 'Change' });
  await vi.waitFor(() => expect(change).toHaveFocus());
  expect(change).toHaveAccessibleDescription(FILTER_MESSAGES.recordGone);
  expect(line.getAllByText(FILTER_MESSAGES.recordGone)).toHaveLength(1);
  await user.click(change);
  const search = line.getByRole('searchbox', { name: 'Search for Value' });
  await vi.waitFor(() => expect(search).toHaveFocus());
  expect(search).toHaveAccessibleDescription(FILTER_MESSAGES.recordGone);
  // Said by the control that has focus, and not again by the picker around it.
  expect(line.getByRole('group', { name: 'Value' })).not.toHaveAttribute('aria-describedby');
});

test('a typed link to a record that no longer exists is marked at its Value and Save waits until another is chosen', async () => {
  mockApi({ ...base, 'GET /api/automations/au2': { body: view(withLink(null)) }, 'PATCH /api/automations/au2': { body: { ...closeDone, version: 5 } } });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const line = within(within(await screen.findByRole('group', { name: 'Action 1' })).getByRole('group', { name: 'Field 2' }));
  const search = line.getByRole('searchbox', { name: 'Search for Value' });
  expect(search).toHaveAccessibleDescription(FILTER_MESSAGES.recordGone);
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save).toBeDisabled();
  expect(announced()).toContain(`${FIX_PARTS}.`);
  await user.type(search, 'jd');
  await user.click(await line.findByRole('button', { name: 'JD 8245R' }));
  expect(line.queryByText(FILTER_MESSAGES.recordGone)).toBeNull();
  expect(save).toBeEnabled();
  await user.click(save);
  await vi.waitFor(() => expect(patched()).toHaveLength(1));
  const { id: _i, appId: _a, tableId: _t, version: _v, offReason: _o, ...chosen } = withLink('JD 8245R');
  expect(patched()[0]).toEqual({ ...chosen, version: 4 });
});

test('a typed link to a record that no longer exists can be cleared, without choosing another; the field is emptied by choosing Empty', async () => {
  mockApi({ ...base, 'GET /api/automations/au2': { body: view(withLink(null)) }, 'PATCH /api/automations/au2': { body: { ...closeDone, version: 5 } } });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const line = within(within(await screen.findByRole('group', { name: 'Action 1' })).getByRole('group', { name: 'Field 2' }));
  const clear = line.getByRole('button', { name: 'Clear' });
  expect(clear).toHaveAccessibleDescription(FILTER_MESSAGES.recordGone);
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  await user.click(clear);
  expect(line.queryByText(FILTER_MESSAGES.recordGone)).toBeNull();
  expect(line.queryByRole('button', { name: 'Clear' })).toBeNull();
  await vi.waitFor(() => expect(line.getByRole('searchbox', { name: 'Search for Value' })).toHaveFocus());
  // Cleared, it is a typed value not yet given, never an instruction to empty the field.
  expect(line.getByRole('searchbox', { name: 'Search for Value' })).toHaveAccessibleDescription(AUTOMATION_MESSAGES.fixed);
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  await user.selectOptions(line.getByLabelText('Set to'), 'Empty');
  expect(line.queryByText(AUTOMATION_MESSAGES.fixed)).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(patched()).toHaveLength(1));
  expect(patched()[0].actions[0].values[1]).toEqual({ fieldId: 'f_machine', source: { from: 'fixed', value: null } });
});

test('while a save is out a typed link and a yes or no take no change', async () => {
  const gate = mockApiHolding({ ...base, 'GET /api/automations/au2': { body: view(withLink('JD 8245R', [{ fieldId: 'f_done', source: { from: 'fixed', value: true } }])) },
    'PATCH /api/automations/au2': { body: { ...closeDone, version: 5 } } }, 'PATCH /api/automations/au2');
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  const link = within(one.getByRole('group', { name: 'Field 2' }));
  const done = within(one.getByRole('group', { name: 'Field 3' })).getByLabelText('Value');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(patched()).toHaveLength(1));
  expect(link.getByRole('button', { name: 'Change' })).toHaveAttribute('aria-disabled', 'true');
  expect(done).toHaveAttribute('aria-disabled', 'true');
  await user.click(link.getByRole('button', { name: 'Clear' }));
  await user.selectOptions(done, 'No');
  expect(link.getByRole('link', { name: 'JD 8245R' })).toBeInTheDocument();
  expect(done).toHaveDisplayValue('Yes');
  await act(async () => { gate.release(); });
  await screen.findByRole('heading', { level: 2, name: 'Automations' });
});

test('a change action keeps the settings of each record it has been given; Remove of the last line goes to the one before', async () => {
  mockApi({ ...base, 'PATCH /api/automations/au2': { body: { ...closeDone, version: 5 } } });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  await user.selectOptions(one.getByLabelText('Record'), 'The record in Equipment');
  expect(one.queryByRole('group', { name: 'Field 1' })).toBeNull();
  await user.click(one.getByRole('button', { name: 'Add field' }));
  await user.selectOptions(within(one.getByRole('group', { name: 'Field 1' })).getByLabelText('Field'), 'Name');
  // Equipment has one field to set, and it has its line now.
  expect(one.getByRole('button', { name: 'Add field' })).toBeDisabled();
  expect(one.getByText(NO_MORE_FIELDS)).toBeInTheDocument();
  await user.type(within(one.getByRole('group', { name: 'Field 1' })).getByLabelText('Value'), 'Spare');
  await user.selectOptions(one.getByLabelText('Record'), 'This record');
  expect(within(one.getByRole('group', { name: 'Field 1' })).getByLabelText('Field')).toHaveDisplayValue('Closed on');
  await user.click(one.getByRole('button', { name: 'Add field' }));
  await user.click(one.getByRole('button', { name: 'Remove field 2' }));
  await vi.waitFor(() => expect(within(one.getByRole('group', { name: 'Field 1' })).getByLabelText('Field')).toHaveFocus());
  await user.selectOptions(one.getByLabelText('Record'), 'The record in Equipment');
  expect(within(one.getByRole('group', { name: 'Field 1' })).getByLabelText('Value')).toHaveValue('Spare');
  await user.selectOptions(one.getByLabelText('Record'), 'This record');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(patched()).toHaveLength(1));
  expect(patched()[0]).toEqual({ ...closeInput, version: 4 });
});

test('a field that cannot be set is marked under Field, and a table no longer in the app is listed as such', async () => {
  const stale = { ...closeDone, actions: [{ ...closeDone.actions[0]!, values: [{ fieldId: 'f_photos', source: { from: 'fixed' as const, value: null } }] },
    { ...closeDone.actions[1]!, tableId: 't99' }] };
  mockApi({ ...base, 'GET /api/automations/au2': { body: view(stale) } });
  renderApp(<App />, '/automations/au2/edit');
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  const field = within(one.getByRole('group', { name: 'Field 1' })).getByLabelText('Field');
  expect(field).toHaveDisplayValue('Photos');
  expect(field).toHaveAccessibleDescription(AUTOMATION_MESSAGES.valueField);
  // A field that cannot be given a value: how it is set is held, and another field changes the line.
  expect(within(one.getByRole('group', { name: 'Field 1' })).getByLabelText('Set to')).toHaveAttribute('aria-disabled', 'true');
  expect(inAction(2).getByLabelText('Table')).toHaveDisplayValue(TABLE_GONE_NAME);
  expect(inAction(2).getByLabelText('Table')).toHaveAccessibleDescription(`${AUTOMATION_MESSAGES.addTable} ${TABLE_GONE_HINT}`);
});

const goneTableLines = [{ fieldId: 'f_hmachine', source: { from: 'field' as const, fieldId: 'f_machine' } },
  { fieldId: 'f_hcost', source: { from: 'fixed' as const, value: '120.50' } }];
const lineTexts = (line: HTMLElement) => [...line.querySelectorAll('select, input')].map((el) =>
  (el instanceof HTMLSelectElement ? el.selectedOptions[0]?.textContent : (el as HTMLInputElement).value));

test('a table no longer in the app is said once, at Table; its fields to set are shown as they were stored, and held', async () => {
  const stale = { ...closeDone, actions: [closeDone.actions[0]!, { ...closeDone.actions[1]!, tableId: 't99', values: goneTableLines }] };
  mockApi({ ...base, 'GET /api/automations/au2': { body: view(stale) } });
  renderApp(<App />, '/automations/au2/edit');
  const two = await screen.findByRole('group', { name: 'Action 2' });
  const table = within(two).getByLabelText('Table');
  expect(table).toHaveDisplayValue(TABLE_GONE_NAME);
  expect(within(two).getAllByText(AUTOMATION_MESSAGES.addTable)).toHaveLength(1);
  // Said once, under Table, for every line: their fields cannot be named.
  expect(TABLE_GONE_HINT).toBe("This table is no longer in the app, so its fields can't be shown. Choose another table or remove this action.");
  expect(within(two).getAllByText(TABLE_GONE_HINT)).toHaveLength(1);
  expect(table).toHaveAccessibleDescription(`${AUTOMATION_MESSAGES.addTable} ${TABLE_GONE_HINT}`);
  expect(two).not.toHaveTextContent(FIELD_GONE_NAME);
  const first = within(two).getByRole('group', { name: 'Field 1' });
  const second = within(two).getByRole('group', { name: 'Field 2' });
  // Each line's field is not known, so it is not named; its stored id is never shown; what it is set to is shown as
  // stored and held, the typed value in a box that takes no change.
  expect(lineTexts(first)).toEqual(['', 'A field of this record', 'Equipment']);
  expect(lineTexts(second)).toEqual(['', 'A typed value', '120.50']);
  expect(within(second).getByLabelText('Value')).toHaveAttribute('readonly');
  for (const line of [first, second]) expect(within(line).getByLabelText('Set to')).toHaveAttribute('aria-disabled', 'true');
  const user = userEvent.setup();
  await user.selectOptions(within(second).getByLabelText('Set to'), 'A field of this record');
  expect(lineTexts(second)).toEqual(['', 'A typed value', '120.50']);
  expect(two).not.toHaveTextContent(/f_h/);
  // No line is marked as if a field had gone from a table that is still there.
  for (const line of [first, second]) {
    for (const control of line.querySelectorAll('select, input')) expect(control).not.toHaveAttribute('aria-invalid');
    expect(line.querySelector('.field-error')).toBeNull();
  }
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  expect(announced()).toContain(`${FIX_PARTS}.`);
});

test('a table found gone by the server: focus at Table, which then says it is gone, and nothing changed was sent', async () => {
  const stored = { ...closeDone, actions: [closeDone.actions[0]!, { ...closeDone.actions[1]!, values: goneTableLines }] };
  mockApi({ ...base, 'GET /api/automations/au2': { body: view(stored) },
    'PATCH /api/automations/au2': refusedAt({ 'actions.1.tableId': AUTOMATION_MESSAGES.addTable }) });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const two = within(await screen.findByRole('group', { name: 'Action 2' }));
  expect(two.getByLabelText('Table')).toHaveDisplayValue('Service History');
  // The app's tables, read again after the refusal, no longer hold Service History.
  mockApi({ ...base, 'GET /api/automations/au2': { body: view(stored) }, 'GET /api/apps/app1/tables': { body: farmTables.filter((t) => t.id !== 't30') },
    'PATCH /api/automations/au2': refusedAt({ 'actions.1.tableId': AUTOMATION_MESSAGES.addTable }) });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(two.getByLabelText('Table')).toHaveFocus());
  await vi.waitFor(() => expect(two.getByLabelText('Table')).toHaveDisplayValue(TABLE_GONE_NAME));
  expect(two.getByLabelText('Table')).toHaveFocus();
  expect(two.getByLabelText('Table')).toHaveAccessibleDescription(`${AUTOMATION_MESSAGES.addTable} ${TABLE_GONE_HINT}`);
  expect(lineTexts(two.getByRole('group', { name: 'Field 2' }))).toEqual(['', 'A typed value', '120.50']);
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  const { id: _i, appId: _a, tableId: _t, version: _v, offReason: _o, ...sent } = stored;
  expect(patched()).toEqual([{ ...sent, version: 4 }]);
});

test('a refusal about the record to change or the fields to set puts focus there', async () => {
  mockApi({ ...base, 'PATCH /api/automations/au2': refusedAt({ 'actions.0.linkFieldId': AUTOMATION_MESSAGES.linkField }) });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(one.getByLabelText('Record')).toHaveFocus());
  expect(one.getByLabelText('Record')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.linkField);
  mockApi({ ...base, 'PATCH /api/automations/au2': refusedAt({ 'actions.1.values': requiredMissing(['Machine']) }) });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const fields = inAction(2).getByRole('group', { name: 'Fields to set' });
  await vi.waitFor(() => expect(fields).toHaveFocus());
  expect(fields).toHaveAccessibleDescription(requiredMissing(['Machine']));
});

test('messages from the server about two actions put focus on the first in the page, whatever their order in the answer', async () => {
  // Action 2's message comes first in the answer; Action 1 is first on the page.
  mockApi({ ...base, 'PATCH /api/automations/au2': refusedAt({ 'actions.1.values': requiredMissing(['Machine']), 'actions.0.linkFieldId': AUTOMATION_MESSAGES.linkField }) });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(one.getByLabelText('Record')).toHaveFocus());
  expect(inAction(2).getByRole('group', { name: 'Fields to set' })).toHaveAccessibleDescription(requiredMissing(['Machine']));
  // In one action, the part first in the page: its Table, before a field set in it.
  mockApi({ ...base, 'PATCH /api/automations/au2': refusedAt({ 'actions.1.values.1': 'The cost is refused', 'actions.1.tableId': AUTOMATION_MESSAGES.addTable }) });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(inAction(2).getByLabelText('Table')).toHaveFocus());
});

test('from Increased by to Decreased by, the field it is by stays', async () => {
  mockApi({ ...base, 'GET /api/automations/au1': { body: view(addNet) } });
  renderApp(<App />, '/automations/au1/edit');
  const user = userEvent.setup();
  const line = within(within(await screen.findByRole('group', { name: 'Action 1' })).getByRole('group', { name: 'Field 1' }));
  expect(line.getByLabelText('By field')).toHaveDisplayValue('Net weight');
  await user.selectOptions(line.getByLabelText('Set to'), 'Decreased by');
  expect(line.getByLabelText('By field')).toHaveDisplayValue('Net weight');
});

test('a new line is no instruction until it is filled: nothing is chosen for the designer, and emptying a field is chosen in Set to', async () => {
  mockApi({ ...base, 'PATCH /api/automations/au2': { body: { ...closeDone, version: 5 } } });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save).toBeEnabled();
  await user.click(one.getByRole('button', { name: 'Add field' }));
  const line = within(one.getByRole('group', { name: 'Field 2' }));
  // No field is chosen for the designer: the line is marked, and Save is unavailable until it is filled.
  expect(line.getByLabelText('Field')).toHaveDisplayValue('');
  expect(line.getByLabelText('Field')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.valueField);
  expect(line.queryByLabelText('Value')).toBeNull();
  expect(save).toBeDisabled();
  await user.selectOptions(line.getByLabelText('Field'), 'Title');
  // A typed value with nothing typed is not a value: it never means "empty this field".
  expect(line.getByLabelText('Set to')).toHaveDisplayValue('A typed value');
  expect(line.getByLabelText('Value')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.fixed);
  expect(save).toBeDisabled();
  await user.type(line.getByLabelText('Value'), 'x');
  expect(save).toBeEnabled();
  await user.clear(line.getByLabelText('Value'));
  expect(line.getByLabelText('Value')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.fixed);
  expect(save).toBeDisabled();
  // Emptying the field is a choice of its own.
  expect(options(line.getByLabelText('Set to'))).toEqual(['A typed value', 'A field of this record', 'Empty']);
  await user.selectOptions(line.getByLabelText('Set to'), 'Empty');
  expect(line.queryByLabelText('Value')).toBeNull();
  expect(save).toBeEnabled();
  // Increased by and From field start with nothing chosen.
  await user.selectOptions(line.getByLabelText('Field'), 'Cost');
  await user.selectOptions(line.getByLabelText('Set to'), 'Increased by');
  expect(line.getByLabelText('By field')).toHaveDisplayValue('');
  // Nothing chosen is said in plain words, under the list it is about.
  expect(line.getByLabelText('By field')).toHaveAccessibleDescription(CHOOSE_FIELD);
  expect(line.getByLabelText('Set to')).not.toHaveAccessibleDescription(AUTOMATION_MESSAGES.step);
  expect(save).toBeDisabled();
  await user.selectOptions(line.getByLabelText('Set to'), 'A field of this record');
  expect(line.getByLabelText('From field')).toHaveDisplayValue('');
  expect(line.getByLabelText('From field')).toHaveAccessibleDescription(CHOOSE_FIELD);
  expect(save).toBeDisabled();
  await user.selectOptions(line.getByLabelText('Set to'), 'Empty');
  await user.click(save);
  await vi.waitFor(() => expect(patched()).toHaveLength(1));
  expect(patched()[0].actions[0].values[1]).toEqual({ fieldId: 'f_cost', source: { from: 'fixed', value: null } });
});

test('a design saved with a field emptied opens as it was saved: Set to says Empty, and it is sent back unchanged', async () => {
  const emptied = { ...closeDone, actions: [{ ...closeDone.actions[0]!, values: [...(closeDone.actions[0] as { values: unknown[] }).values,
    { fieldId: 'f_title', source: { from: 'fixed', value: null } }] }, closeDone.actions[1]!] } as typeof closeDone;
  mockApi({ ...base, 'GET /api/automations/au2': { body: view(emptied) }, 'PATCH /api/automations/au2': { body: { ...emptied, version: 5 } } });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const line = within(within(await screen.findByRole('group', { name: 'Action 1' })).getByRole('group', { name: 'Field 2' }));
  expect(line.getByLabelText('Field')).toHaveDisplayValue('Title');
  expect(line.getByLabelText('Set to')).toHaveDisplayValue('Empty');
  expect(line.queryByLabelText('Value')).toBeNull();
  await user.click(screen.getByLabelText('On'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(patched()).toHaveLength(1));
  const { id: _i, appId: _a, tableId: _t, version: _v, offReason: _o, ...stored } = emptied;
  expect(patched()[0]).toEqual({ ...stored, enabled: false, version: 4 });
});
