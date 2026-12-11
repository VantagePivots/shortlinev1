import { screen, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { AddFieldDialog } from './AddFieldDialog';
import { RecordGrid } from './RecordGrid';
import { mockApi, mockApiHolding, owner, renderApp, typeText } from '../test-utils';
import type { TableDef } from '@tabulary/shared';
import { equipment, field, jobs, machines, orders, visits, workOrder, workOrders } from './fixtures';

const saved = { id: 'f9', tableId: 't1', name: 'Colour', type: 'choice', required: false, position: 2, options: ['Red', 'Green'] };

function open(onClose = vi.fn()) {
  renderApp(<AddFieldDialog tableId="t1" appId="app1" onClose={onClose} />);
  return onClose;
}

function postedBody(): unknown {
  const call = fetchMock.mock.calls.find((c) => c[1]?.method === 'POST');
  return JSON.parse(String(call?.[1]?.body));
}

test('choice list needs at least one option before Save enables', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  open();
  const user = userEvent.setup();
  expect(screen.getByRole('dialog', { name: 'Add field' })).toBeInTheDocument();
  expect(screen.queryByLabelText('Choices (one per line)')).not.toBeInTheDocument();

  await user.type(screen.getByLabelText('Field name'), 'Colour');
  await user.selectOptions(screen.getByLabelText('Kind'), 'Choice list');
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save).toBeDisabled();

  await user.type(screen.getByLabelText('Choices (one per line)'), '  \n');
  expect(save).toBeDisabled();
  await user.type(screen.getByLabelText('Choices (one per line)'), 'Red');
  expect(save).toBeEnabled();
});

test('the kinds are the eight named ones and Required is hidden for a checkbox', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  open();
  const user = userEvent.setup();
  const kind = screen.getByLabelText('Kind');
  expect(Array.from((kind as HTMLSelectElement).options).map((o) => o.text)).toEqual(['Text', 'Number', 'Date', 'Checkbox', 'Choice list', 'Person', 'Attachment', 'Automatic number']);
  expect(screen.getByLabelText('Required')).toBeInTheDocument();
  await user.selectOptions(kind, 'Checkbox');
  expect(screen.queryByLabelText('Required')).not.toBeInTheDocument();
});

test('the kind Person makes a person field with no settings', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'POST /api/tables/t1/fields': { status: 201, body: { ...saved, name: 'Assigned To', type: 'user', options: null } } });
  const onClose = open();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Assigned To');
  await user.selectOptions(screen.getByLabelText('Kind'), 'Person');
  expect(screen.getAllByRole('combobox')).toEqual([screen.getByLabelText('Kind')]);
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(postedBody()).toEqual({ name: 'Assigned To', type: 'user', required: false });
});

test('while the save is out Save is held and keeps focus, a second press sends nothing, and Required shows what will be sent', async () => {
  const gate = mockApiHolding({ 'GET /api/me': { body: owner }, 'POST /api/tables/t1/fields': { status: 201, body: saved } }, 'POST /api/tables/t1/fields');
  const onClose = open();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Colour');
  await user.click(screen.getByLabelText('Required'));
  const save = screen.getByRole('button', { name: 'Save' });
  await user.click(save);
  expect([save.getAttribute('aria-disabled'), document.activeElement]).toEqual(['true', save]);
  expect(save).not.toBeDisabled();
  await user.click(save);
  await user.keyboard('{Enter}');
  const required = screen.getByLabelText('Required');
  expect(required).toHaveAttribute('aria-disabled', 'true');
  await user.click(required);
  expect(required).toBeChecked();
  gate.release();
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST')).toHaveLength(1);
  expect(postedBody()).toEqual({ name: 'Colour', type: 'text', required: true });
});

test('saving a choice field sends the trimmed options and closes', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'POST /api/tables/t1/fields': { status: 201, body: saved } });
  const onClose = open();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Colour');
  await user.selectOptions(screen.getByLabelText('Kind'), 'Choice list');
  await user.type(screen.getByLabelText('Choices (one per line)'), ' Red {Enter}Green{Enter}{Enter}');
  await user.click(screen.getByLabelText('Required'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(postedBody()).toEqual({ name: 'Colour', type: 'choice', required: true, options: ['Red', 'Green'] });
});

test('a taken field name shows the message under the name box and keeps the dialog open', async () => {
  mockApi({
    'GET /api/me': { body: owner },
    'POST /api/tables/t1/fields': { status: 409, body: { error: { code: 'conflict', message: 'A field named "Year" already exists' } } },
  });
  const onClose = open();
  const user = userEvent.setup();
  const name = screen.getByLabelText('Field name');
  await user.type(name, 'Year');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText('A field named "Year" already exists');
  expect(name).toHaveAccessibleDescription('A field named "Year" already exists');
  expect(onClose).not.toHaveBeenCalled();
});

test('Cancel closes without saving', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  const onClose = open();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Cancel' }));
  expect(onClose).toHaveBeenCalled();
  expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'POST')).toBe(false);
});

const options = (label: string) => within(screen.getByLabelText(label)).getAllByRole('option').map((o) => o.textContent);
const body = () => JSON.parse(String(fetchMock.mock.calls.find((c) => c[1]?.method === 'POST')?.[1]?.body));

function openOn(tableId: string, tables: unknown = [equipment, workOrders]) {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: tables },
    [`POST /api/tables/${tableId}/fields`]: { status: 201, body: {} } });
  renderApp(<AddFieldDialog tableId={tableId} appId="app1" onClose={() => undefined} />);
}

test('a link lists every table in this app, offers Required, and sends the table id', async () => {
  openOn('t2');
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Backup machine');
  await screen.findByRole('option', { name: 'Link to another table' });
  await user.selectOptions(screen.getByLabelText('Kind'), 'Link to another table');
  expect(await screen.findByLabelText('Table to link to')).toBeInTheDocument();
  expect(options('Table to link to')).toEqual(['', 'Equipment', 'Work Orders']);
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  await user.selectOptions(screen.getByLabelText('Table to link to'), 'Equipment');
  await user.click(screen.getByLabelText('Required'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(body()).toEqual({ name: 'Backup machine', type: 'link', required: true, config: { kind: 'link', targetTableId: 't1' } }));
});

test("a lookup picks one of this table's links and a plain field of its target; Rollup is not offered", async () => {
  openOn('t2');
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Serial');
  await screen.findByRole('option', { name: 'Lookup' });
  expect(options('Kind')).not.toContain('Rollup');
  await user.selectOptions(screen.getByLabelText('Kind'), 'Lookup');
  expect(options('Link field')).toEqual(['', 'Equipment']);
  await user.selectOptions(screen.getByLabelText('Link field'), 'Equipment');
  expect(options('Field to show')).toEqual(['', 'Name', 'Serial number', 'Year']);
  expect(screen.queryByLabelText('Required')).not.toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText('Field to show'), 'Serial number');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(body()).toEqual({ name: 'Serial', type: 'lookup', config: { kind: 'lookup', linkFieldId: 'f_link', targetFieldId: 'f_serial' } }));
});

test('a rollup picks the linking table, its link, a function and the field to total', async () => {
  openOn('t1');
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Work orders');
  await screen.findByRole('option', { name: 'Rollup' });
  expect(options('Kind')).not.toContain('Lookup');
  await user.selectOptions(screen.getByLabelText('Kind'), 'Rollup');
  expect(options('Table that links here')).toEqual(['', 'Work Orders']);
  await user.selectOptions(screen.getByLabelText('Table that links here'), 'Work Orders');
  expect(options('Link field')).toEqual(['', 'Equipment']);
  await user.selectOptions(screen.getByLabelText('Link field'), 'Equipment');
  expect(options('Function')).toEqual(['', 'Count', 'Sum', 'Average', 'Smallest', 'Largest']);
  await user.selectOptions(screen.getByLabelText('Function'), 'Sum');
  expect(options('Field to total')).toEqual(['', 'Cost']);
  await user.selectOptions(screen.getByLabelText('Function'), 'Largest');
  expect(options('Field to total')).toEqual(['', 'Cost', 'Opened']);
  await user.selectOptions(screen.getByLabelText('Function'), 'Count');
  expect(screen.queryByLabelText('Field to total')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(body()).toEqual({ name: 'Work orders', type: 'rollup',
    config: { kind: 'rollup', childTableId: 't2', linkFieldId: 'f_link', fn: 'count', targetFieldId: null } }));
});

test('changing an earlier select clears the later ones and Save waits for them again', async () => {
  openOn('t1');
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Total cost');
  await screen.findByRole('option', { name: 'Rollup' });
  await user.selectOptions(screen.getByLabelText('Kind'), 'Rollup');
  await user.selectOptions(screen.getByLabelText('Table that links here'), 'Work Orders');
  await user.selectOptions(screen.getByLabelText('Link field'), 'Equipment');
  await user.selectOptions(screen.getByLabelText('Function'), 'Sum');
  await user.selectOptions(screen.getByLabelText('Field to total'), 'Cost');
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save).toBeEnabled();
  await user.selectOptions(screen.getByLabelText('Function'), 'Average');
  expect(screen.getByLabelText('Field to total')).toHaveValue('');
  expect(save).toBeDisabled();
  await user.selectOptions(screen.getByLabelText('Field to total'), 'Cost');
  expect(save).toBeEnabled();
  await user.selectOptions(screen.getByLabelText('Table that links here'), '');
  expect(screen.queryByLabelText('Link field')).not.toBeInTheDocument();
  expect(save).toBeDisabled();
});

test('the new kinds are not offered while the tables load or when they fail to load', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { status: 500, body: { error: { code: 'internal', message: 'Boom' } } } });
  renderApp(<AddFieldDialog tableId="t1" appId="app1" onClose={() => undefined} />);
  expect(options('Kind')).toEqual(['Text', 'Number', 'Date', 'Checkbox', 'Choice list', 'Person', 'Attachment', 'Automatic number']);
  await screen.findByText("Other tables couldn't be loaded, so links, lookups, rollups and formulas aren't offered.");
  expect(options('Kind')).toEqual(['Text', 'Number', 'Date', 'Checkbox', 'Choice list', 'Person', 'Attachment', 'Automatic number']);
});

test('a refused link shows the server message and keeps the dialog open', async () => {
  mockApi({
    'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [equipment, workOrders] },
    'POST /api/tables/t2/fields': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { targetTableId: 'That table is not in this app' } } } },
  });
  const onClose = vi.fn();
  renderApp(<AddFieldDialog tableId="t2" appId="app1" onClose={onClose} />);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Backup');
  await screen.findByRole('option', { name: 'Link to another table' });
  await user.selectOptions(screen.getByLabelText('Kind'), 'Link to another table');
  await user.selectOptions(screen.getByLabelText('Table to link to'), 'Equipment');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('That table is not in this app')).toBeInTheDocument();
  expect(onClose).not.toHaveBeenCalled();
});

test('adding a lookup to a table that has records asks for its records again', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [equipment, workOrders] },
    'GET /api/tables/t2/records': { body: { items: [workOrder(1, { id: '7', label: 'JD 8245R' })], nextCursor: null } },
    'POST /api/tables/t2/fields': { status: 201, body: {} } });
  const recordLists = () => fetchMock.mock.calls.filter((c) => String(c[0]).startsWith('/api/tables/t2/records')).length;
  renderApp(<><RecordGrid table={workOrders} /><AddFieldDialog tableId="t2" appId="app1" onClose={() => undefined} /></>);
  const user = userEvent.setup();
  await screen.findByLabelText('Title for record 1');
  expect(recordLists()).toBe(1);
  await user.type(screen.getByLabelText('Field name'), 'Serial');
  await screen.findByRole('option', { name: 'Lookup' });
  await user.selectOptions(screen.getByLabelText('Kind'), 'Lookup');
  await user.selectOptions(screen.getByLabelText('Link field'), 'Equipment');
  await user.selectOptions(screen.getByLabelText('Field to show'), 'Serial number');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(recordLists()).toBe(2));
});

test('the tables hint stays away when a refresh of tables already loaded fails', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { status: 500, body: { error: { code: 'internal', message: 'Boom' } } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['tables', 'app1'], [equipment, workOrders]);
  renderApp(<AddFieldDialog tableId="t2" appId="app1" onClose={() => undefined} />, '/', client);
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]) === '/api/apps/app1/tables')).toBe(true));
  await vi.waitFor(() => expect(client.getQueryState(['tables', 'app1'])?.status).toBe('error'));
  expect(screen.queryByText("Other tables couldn't be loaded, so links, lookups, rollups and formulas aren't offered.")).not.toBeInTheDocument();
  expect(options('Kind')).toContain('Lookup');
});

function openOrders() {
  renderApp(<AddFieldDialog tableId="t5" appId="app1" onClose={() => undefined} />);
}

test('Formula: Save waits for a formula with no problems, and sends the text', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [orders, machines] },
    'POST /api/tables/t5/fields': { status: 201, body: {} } });
  openOrders();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Total cost');
  await screen.findByRole('option', { name: 'Formula' });
  expect(options('Kind')).toEqual(['Text', 'Number', 'Date', 'Checkbox', 'Choice list', 'Person', 'Attachment', 'Automatic number', 'Link to another table', 'Lookup', 'Formula']);
  await user.selectOptions(screen.getByLabelText('Kind'), 'Formula');
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save).toBeDisabled();
  expect(screen.queryByLabelText('Required')).not.toBeInTheDocument();
  const box = screen.getByLabelText('Formula');
  await typeText(user, box, '[Hours] * 2 +');
  expect(box).toHaveAccessibleDescription('The formula ends too soon (at character 14)');
  expect(save).toBeDisabled();
  await user.type(box, ' 1');
  expect(box).toHaveAccessibleDescription('Result: number');
  await user.click(save);
  await vi.waitFor(() => expect(body()).toEqual({ name: 'Total cost', type: 'formula', config: { expression: '[Hours] * 2 + 1' } }));
});

test('a server message about the formula shows under the box until the text changes', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [orders, machines] },
    'POST /api/tables/t5/fields': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
      fields: { expression: 'There is no field named "Hours" (at character 1)' } } } } });
  openOrders();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Total cost');
  await user.selectOptions(await screen.findByLabelText('Kind'), 'Formula');
  const box = screen.getByLabelText('Formula');
  await typeText(user, box, '[Hours]');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(box).toHaveAccessibleDescription('There is no field named "Hours" (at character 1)'));
  expect(screen.getByRole('dialog', { name: 'Add field' })).toBeInTheDocument();
  await user.type(box, ' ');
  expect(box).toHaveAccessibleDescription('Result: number');
});

test('lookup and rollup pickers offer simple formulas of the right kind', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [orders, machines] } });
  openOrders();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Due');
  await user.selectOptions(await screen.findByLabelText('Kind'), 'Lookup');
  await user.selectOptions(screen.getByLabelText('Link field'), 'Machine');
  expect(options('Field to show')).toEqual(['', 'Name', 'Last service', 'Service due', 'Overdue']);
});

test('a rollup totals simple number formulas but not formulas that use a lookup', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [orders, machines] } });
  renderApp(<AddFieldDialog tableId="t6" appId="app1" onClose={() => undefined} />);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Spent');
  await user.selectOptions(await screen.findByLabelText('Kind'), 'Rollup');
  await user.selectOptions(screen.getByLabelText('Table that links here'), 'Work Orders');
  await user.selectOptions(screen.getByLabelText('Link field'), 'Machine');
  await user.selectOptions(screen.getByLabelText('Function'), 'Sum');
  expect(options('Field to total')).toEqual(['', 'Hours', 'Rate', 'Parts cost', 'Total']);
  await user.selectOptions(screen.getByLabelText('Function'), 'Largest');
  expect(options('Field to total')).toEqual(['', 'Hours', 'Rate', 'Parts cost', 'Total']);
});

test('a simple date formula is offered to Smallest and Largest, not to Sum or Average', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [orders, machines, visits] } });
  renderApp(<AddFieldDialog tableId="t6" appId="app1" onClose={() => undefined} />);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Last visit');
  await user.selectOptions(await screen.findByLabelText('Kind'), 'Rollup');
  await user.selectOptions(screen.getByLabelText('Table that links here'), 'Visits');
  await user.selectOptions(screen.getByLabelText('Link field'), 'Machine');
  expect(options('Function')).toEqual(['', 'Count', 'Smallest', 'Largest']);
  await user.selectOptions(screen.getByLabelText('Function'), 'Smallest');
  expect(options('Field to total')).toEqual(['', 'Visited', 'Next visit']);
  await user.selectOptions(screen.getByLabelText('Function'), 'Largest');
  expect(options('Field to total')).toEqual(['', 'Visited', 'Next visit']);
});

test('an attachment field is added by its name alone, and may be required', async () => {
  const made = { id: 'f9', tableId: 't1', name: 'Photos', type: 'attachment', required: true, position: 2, options: null, config: null };
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [equipment] }, 'POST /api/tables/t1/fields': { status: 201, body: made } });
  const onClose = open();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Photos');
  await user.selectOptions(screen.getByLabelText('Kind'), 'Attachment');
  expect(screen.queryByLabelText('Choices (one per line)')).not.toBeInTheDocument();
  await user.click(screen.getByLabelText('Required'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(postedBody()).toEqual({ name: 'Photos', type: 'attachment', required: true });
});

/** Jobs with a link to Equipment and a number beside its Photos, and a table of notes that links to a job. */
const jobsLinked: TableDef = { ...jobs, fields: [...jobs.fields, field('f_jmachine', 't8', 'Machine', 'link', { kind: 'link', targetTableId: 't1' }, 2),
  field('f_jhours', 't8', 'Hours', 'number', null, 3)] };
const jobNotes: TableDef = { id: 't9', appId: 'app1', name: 'Job notes', labelFieldId: null, fields: [field('f_njob', 't9', 'Job', 'link', { kind: 'link', targetTableId: 't8' }, 0)] };
const withJobs = { 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [equipment, jobsLinked, jobNotes] } };

test('a formula is not offered an attachment field to insert, and one typed in is refused by name', async () => {
  mockApi(withJobs);
  renderApp(<AddFieldDialog tableId="t8" appId="app1" onClose={() => undefined} />);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Has photos');
  await user.selectOptions(await screen.findByLabelText('Kind'), 'Formula');
  expect(within(screen.getByRole('group', { name: 'Fields' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['Title', 'Hours']);
  const box = screen.getByLabelText('Formula');
  await typeText(user, box, '[Photos] & ""');
  expect(box).toHaveAccessibleDescription('"Photos" holds files, so a formula can\'t use it (at character 1)');
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
});

test('a lookup is not offered an attachment field to show', async () => {
  mockApi(withJobs);
  renderApp(<AddFieldDialog tableId="t9" appId="app1" onClose={() => undefined} />);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Job title');
  await user.selectOptions(await screen.findByLabelText('Kind'), 'Lookup');
  await user.selectOptions(screen.getByLabelText('Link field'), 'Job');
  expect(options('Field to show')).toEqual(['', 'Title', 'Hours']);
});

test('a rollup is not offered an attachment field to total', async () => {
  mockApi(withJobs);
  open();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Job hours');
  await user.selectOptions(await screen.findByLabelText('Kind'), 'Rollup');
  await user.selectOptions(screen.getByLabelText('Table that links here'), 'Jobs');
  await user.selectOptions(screen.getByLabelText('Link field'), 'Machine');
  for (const fn of ['Sum', 'Average', 'Smallest', 'Largest']) {
    await user.selectOptions(screen.getByLabelText('Function'), fn);
    expect([fn, options('Field to total')]).toEqual([fn, ['', 'Hours']]);
  }
});
