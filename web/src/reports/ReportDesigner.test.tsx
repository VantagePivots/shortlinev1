// web/src/reports/ReportDesigner.test.tsx
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReportDef, ReportView, SummaryResult, TableDef } from '@shortline/shared';
import { FIELD_GONE_NAME } from '@shortline/shared/filter';
import { REPORT_MESSAGES } from '@shortline/shared/reports';
import { App } from '../App';
import { machine } from '../tables/fixtures';
import { mockApi, owner, renderApp } from '../test-utils';
import { appTables, loadsResult, loadsThisMonth, loadsView, openByMachine, openPage1, openView, workOrders } from './fixtures';
import { FIX_PARTS, NO_REPORT_FIELDS, PREVIEW_STALE, previewShowsText } from './ReportDesigner';

const base = {
  'GET /api/me': { body: owner }, 'GET /api/tables/t20': { body: workOrders }, 'GET /api/apps/app1/tables': { body: appTables },
  'GET /api/tables/t21/records': { body: { items: [machine('1', 'JD 8245R')], nextCursor: null } },
  'GET /api/reports/rp1': { body: openView }, 'GET /api/reports/rp1/run': { body: openPage1 },
};
const group = (name: string) => screen.getByRole('group', { name });
const sent = (method: string, path?: string) => fetchMock.mock.calls
  .filter((c) => c[1]?.method === method && (path === undefined || String(c[0]).startsWith(path))).map((c) => JSON.parse(String(c[1]?.body)));
const { id: _id, tableId: _t, version: _v, ...openInput } = openByMachine;
/** What the page's polite status lines say now. */
const announced = () => screen.getAllByRole('status').map((el) => el.textContent).join(' | ');

test('the foreman builds Open work orders by machine and saves it; the report page opens', async () => {
  mockApi({ ...base, 'POST /api/tables/t20/reports': { status: 201, body: openByMachine } });
  renderApp(<App />, '/tables/t20/reports/new');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { level: 1, name: 'New report' })).toBeInTheDocument();
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save).toBeDisabled();
  expect(screen.getByText('Give the report a name.')).toBeInTheDocument();
  await user.type(screen.getByLabelText('Report name'), 'Open work orders by machine');
  expect(screen.getByLabelText('Kind')).toHaveValue('list');
  await user.click(screen.getByRole('button', { name: 'Add condition' }));
  const c1 = group('Condition 1');
  await user.selectOptions(within(c1).getByLabelText('Field'), 'Status');
  await user.selectOptions(within(c1).getByLabelText('Condition'), 'is not');
  await user.selectOptions(within(c1).getByLabelText('Choice'), 'Done');
  for (const name of ['Equipment', 'Status', 'Done', 'Photos']) await user.click(within(group(name)).getByLabelText('Show'));
  await user.click(screen.getByRole('button', { name: 'Add sort' }));
  await user.selectOptions(within(group('Sort 1')).getByLabelText('Sort by'), 'Due');
  await user.selectOptions(within(group('Grouping')).getByLabelText('Group by'), 'Equipment');
  await user.click(within(group('Totals of Cost')).getByLabelText('Sum'));
  expect(save).toBeEnabled();
  await user.click(save);
  await vi.waitFor(() => expect(sent('POST')).toHaveLength(1));
  expect(sent('POST')[0]).toEqual(openInput);
  expect(await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' })).toBeInTheDocument();
});

test('the farm manager builds a summary: switching the kind keeps the filter; two groupings and two values', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t12': { body: loadsView.table }, 'GET /api/apps/app1/tables': { body: appTables },
    'POST /api/tables/t12/reports': { status: 201, body: loadsThisMonth }, 'GET /api/reports/rp2': { body: loadsView }, 'GET /api/reports/rp2/run': { body: loadsResult } });
  renderApp(<App />, '/tables/t12/reports/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Report name'), 'Loads this month by farm unit');
  await user.click(screen.getByRole('button', { name: 'Add condition' }));
  await user.selectOptions(within(group('Condition 1')).getByLabelText('Field'), 'Date');
  await user.selectOptions(within(group('Condition 1')).getByLabelText('Date or period'), 'this month');
  await user.selectOptions(screen.getByLabelText('Kind'), 'Summary');
  expect(within(group('Condition 1')).getByLabelText('Date or period')).toHaveValue('thisMonth');
  expect(screen.queryByRole('group', { name: 'Fields shown' })).not.toBeInTheDocument();
  expect(screen.getByText('Fix the parts marked above.')).toBeInTheDocument();
  expect(screen.getByText('Group by one or two fields')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Add grouping' }));
  await user.selectOptions(within(group('Grouping 1')).getByLabelText('Group by'), 'Farm unit');
  await user.click(screen.getByRole('button', { name: 'Add grouping' }));
  expect(screen.getByRole('button', { name: 'Add grouping' })).toBeDisabled();
  await user.selectOptions(within(group('Grouping 2')).getByLabelText('Group by'), 'Date');
  expect(within(group('Grouping 2')).getByLabelText('Group dates by')).toHaveValue('day');
  expect(screen.getByText('The count of records is always shown.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Add value' }));
  await user.selectOptions(within(group('Value 1')).getByLabelText('Of'), 'Net weight');
  await user.click(screen.getByRole('button', { name: 'Add value' }));
  await user.selectOptions(within(group('Value 2')).getByLabelText('Value'), 'Average');
  await user.selectOptions(within(group('Value 2')).getByLabelText('Of'), 'Net weight');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('POST')).toHaveLength(1));
  const { id: _i, tableId: _tt, version: _vv, ...input } = loadsThisMonth;
  expect(sent('POST')[0]).toEqual(input);
});

test('Preview shows the result as the design stands, says when a part needs fixing, and a failed preview loses nothing', async () => {
  mockApi({ ...base, 'POST /api/tables/t20/reports/preview': { body: openPage1 } });
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { level: 1, name: 'Edit Open work orders by machine' })).toBeInTheDocument();
  const preview = screen.getByRole('region', { name: 'Preview' });
  expect(preview).toHaveTextContent('Press Preview to see the report as it stands.');
  await user.click(within(preview).getByRole('button', { name: 'Preview' }));
  expect(await within(preview).findByRole('table')).toBeInTheDocument();
  const { name: _n, ...body } = openInput;
  expect(sent('POST', '/api/tables/t20/reports/preview')).toEqual([body]);
  await user.selectOptions(within(group('Condition 1')).getByLabelText('Choice'), '');
  await user.click(within(preview).getByRole('button', { name: 'Preview' }));
  expect(within(preview).getByRole('alert')).toHaveTextContent('Fix the parts marked above');
  expect(sent('POST', '/api/tables/t20/reports/preview')).toHaveLength(1);
  await user.selectOptions(within(group('Condition 1')).getByLabelText('Choice'), 'Waiting');
  mockApi({ ...base, 'POST /api/tables/t20/reports/preview': { status: 503, body: { error: { code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' } } } });
  await user.click(within(preview).getByRole('button', { name: 'Preview' }));
  expect(await within(preview).findByRole('alert')).toHaveTextContent('This report took too long to run. Narrow its filter and try again.');
  expect(within(group('Condition 1')).getByLabelText('Choice')).toHaveValue('Waiting');
  expect(screen.getByLabelText('Report name')).toHaveValue('Open work orders by machine');
});

test('a second save from the same version is told; everything typed stays, and Save over their changes saves it with the newer version', async () => {
  mockApi({ ...base, 'PATCH /api/reports/rp1': { status: 409, body: { error: { code: 'conflict', message: 'Someone else saved this report while you were changing it.' } } } });
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Report name');
  await user.clear(name);
  await user.type(name, 'Overdue work orders');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Someone else saved this report while you were changing it.');
  await vi.waitFor(() => expect(alert).toHaveFocus());
  expect(name).toHaveValue('Overdue work orders');
  mockApi({ ...base, 'GET /api/reports/rp1': { body: { ...openView, report: { ...openByMachine, version: 5 } } },
    'PATCH /api/reports/rp1': { body: { ...openByMachine, name: 'Overdue work orders', version: 6 } } });
  await user.click(within(alert).getByRole('button', { name: 'Save over their changes' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(2));
  expect(sent('PATCH').map((b) => [b.name, b.version])).toEqual([['Overdue work orders', 3], ['Overdue work orders', 5]]);
});

test('a save that fails is kept as typed and can be tried again; a taken name goes under the name box; held while the save is out', async () => {
  const gate = { release: () => {}, answer: { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } as { status: number; body: unknown } };
  fetchMock.mockResponse(async (req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'PATCH' && path === '/api/reports/rp1') {
      await new Promise<void>((resolve) => { gate.release = resolve; });
      return { status: gate.answer.status, body: JSON.stringify(gate.answer.body) };
    }
    const hit = (base as Record<string, { body: unknown }>)[`${req.method} ${path}`];
    return hit ? { body: JSON.stringify(hit.body) } : { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: 'unmocked' } }) };
  });
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Report name');
  await user.type(name, ' (shop)');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(name).toHaveAttribute('readonly'));
  await user.type(name, 'x');
  expect(within(group('Condition 1')).getByLabelText('Field')).toHaveAttribute('aria-disabled', 'true');
  await user.click(screen.getByRole('button', { name: 'Remove condition 1' }));
  expect(screen.getByRole('group', { name: 'Condition 1' })).toBeInTheDocument();
  gate.release();
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Not saved. Someone else is changing this app. Try again.');
  expect(name).toHaveValue('Open work orders by machine (shop)');
  expect(name).not.toHaveAttribute('readonly');
  gate.answer = { status: 409, body: { error: { code: 'conflict', message: 'A report named "Open work orders by machine (shop)" already exists' } } };
  await user.click(within(alert).getByRole('button', { name: 'Try again' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(2));
  gate.release();
  await vi.waitFor(() => expect(name).toHaveAccessibleDescription('A report named "Open work orders by machine (shop)" already exists'));
  await vi.waitFor(() => expect(name).toHaveFocus());
});

test('leaving with changes asks first', async () => {
  mockApi(base);
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Report name'), '!');
  await user.click(screen.getByRole('link', { name: 'Back to Work Orders' }));
  expect(screen.getByRole('alertdialog', { name: 'Leave this page? The changes to this report will be lost.' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Stay' }));
  expect(screen.getByLabelText('Report name')).toHaveValue('Open work orders by machine!');
});

// ---------------------------------------------------------------------------------------------------------------
// Beyond the brief: focus in the designer's own lists, held controls, messages from the server, a session that ends,
// a table with no fields, the preview's own status line, and a stored report that no longer fits its table.

test('sorts: Add puts focus on the new sort, stops at 3 and says so; Remove leaves focus on a neighbour in the same group', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t20/reports/new');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'New report' });
  const add = screen.getByRole('button', { name: 'Add sort' });
  for (const n of [1, 2, 3]) {
    await user.click(add);
    await vi.waitFor(() => expect(within(group(`Sort ${n}`)).getByLabelText('Sort by')).toHaveFocus());
  }
  expect(add).toBeDisabled();
  expect(within(group('Sorting')).getByText('Sort by up to 3 fields')).toBeInTheDocument();
  await user.selectOptions(within(group('Sort 2')).getByLabelText('Sort by'), 'Due');
  await user.selectOptions(within(group('Sort 3')).getByLabelText('Sort by'), 'Cost');
  await user.selectOptions(within(group('Sort 3')).getByLabelText('Order'), 'Descending');
  await user.click(screen.getByRole('button', { name: 'Remove sort 2' }));
  // The sort after it takes its place, with what was chosen on it, and focus.
  await vi.waitFor(() => expect(within(group('Sort 2')).getByLabelText('Sort by')).toHaveFocus());
  expect(within(group('Sort 2')).getByLabelText('Sort by')).toHaveValue('f_cost');
  expect(within(group('Sort 2')).getByLabelText('Order')).toHaveValue('desc');
  await user.click(screen.getByRole('button', { name: 'Remove sort 2' }));
  await vi.waitFor(() => expect(within(group('Sort 1')).getByLabelText('Sort by')).toHaveFocus());
  await user.click(screen.getByRole('button', { name: 'Remove sort 1' }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Add sort' })).toHaveFocus());
  expect(screen.queryByRole('group', { name: 'Sort 1' })).not.toBeInTheDocument();
});

test('values: Add puts focus on the new value, stops at 5 and says so; Remove leaves focus on a neighbour', async () => {
  mockApi({ ...base, 'GET /api/tables/t12': { body: loadsView.table } });
  renderApp(<App />, '/tables/t12/reports/new');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'New report' });
  await user.selectOptions(screen.getByLabelText('Kind'), 'Summary');
  const add = screen.getByRole('button', { name: 'Add value' });
  for (const n of [1, 2, 3, 4, 5]) {
    await user.click(add);
    await vi.waitFor(() => expect(within(group(`Value ${n}`)).getByLabelText('Value')).toHaveFocus());
  }
  expect(add).toBeDisabled();
  expect(within(group('Values')).getByText('Add up to 5 values')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Remove value 5' }));
  await vi.waitFor(() => expect(within(group('Value 4')).getByLabelText('Value')).toHaveFocus());
  await user.click(screen.getByRole('button', { name: 'Remove value 1' }));
  await vi.waitFor(() => expect(within(group('Value 1')).getByLabelText('Value')).toHaveFocus());
  for (const n of [3, 2, 1]) await user.click(screen.getByRole('button', { name: `Remove value ${n}` }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Add value' })).toHaveFocus());
});

test('groupings: Add puts focus on the new grouping; Remove leaves focus on a neighbour; the list grouping goes with None', async () => {
  mockApi({ ...base, 'GET /api/tables/t12': { body: loadsView.table } });
  renderApp(<App />, '/tables/t12/reports/new');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'New report' });
  // The list's grouping: None first; a date field asks how to group its dates, from day.
  const listGroup = within(group('Grouping')).getByLabelText('Group by');
  expect(listGroup).toHaveValue('');
  expect(within(group('Grouping')).queryByLabelText('Order')).not.toBeInTheDocument();
  await user.selectOptions(listGroup, 'Date');
  expect(within(group('Grouping')).getByLabelText('Group dates by')).toHaveValue('day');
  await user.selectOptions(within(group('Grouping')).getByLabelText('Group dates by'), 'Month');
  await user.selectOptions(listGroup, 'None');
  expect(within(group('Grouping')).queryByLabelText('Group dates by')).not.toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText('Kind'), 'Summary');
  for (const n of [1, 2]) {
    await user.click(screen.getByRole('button', { name: 'Add grouping' }));
    await vi.waitFor(() => expect(within(group(`Grouping ${n}`)).getByLabelText('Group by')).toHaveFocus());
  }
  await user.selectOptions(within(group('Grouping 2')).getByLabelText('Group by'), 'Farm unit');
  await user.click(screen.getByRole('button', { name: 'Remove grouping 1' }));
  await vi.waitFor(() => expect(within(group('Grouping 1')).getByLabelText('Group by')).toHaveFocus());
  expect(within(group('Grouping 1')).getByLabelText('Group by')).toHaveValue('f_unit');
  expect(screen.getByRole('button', { name: 'Add grouping' })).toBeEnabled();
  await user.click(screen.getByRole('button', { name: 'Remove grouping 1' }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Add grouping' })).toHaveFocus());
  expect(screen.getByText('Group by one or two fields')).toBeInTheDocument();
});

test('fields shown: a fieldset holding the ordered list; Move down keeps focus on the moved field and says where it is', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t20/reports/new');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'New report' });
  const shown = group('Fields shown');
  expect(shown.tagName).toBe('FIELDSET');
  const names = () => [...shown.querySelectorAll('ol > li legend')].map((l) => l.textContent);
  expect(names()).toEqual(['Title', 'Equipment', 'Status', 'Due', 'Cost', 'Done', 'Photos']);
  expect(within(group('Title')).getByRole('button', { name: 'Move up' })).toBeDisabled();
  await user.click(within(group('Title')).getByRole('button', { name: 'Move down' }));
  expect(names()).toEqual(['Equipment', 'Title', 'Status', 'Due', 'Cost', 'Done', 'Photos']);
  await vi.waitFor(() => expect(within(group('Title')).getByRole('button', { name: 'Move down' })).toHaveFocus());
  expect(announced()).toContain('Title moved to position 2 of 7');
  // At the end Move down is off, and focus goes to Move up on the same field.
  for (let i = 0; i < 5; i += 1) await user.click(within(group('Title')).getByRole('button', { name: 'Move down' }));
  expect(within(group('Title')).getByRole('button', { name: 'Move down' })).toBeDisabled();
  await vi.waitFor(() => expect(within(group('Title')).getByRole('button', { name: 'Move up' })).toHaveFocus());
  expect(announced()).toContain('Title moved to position 7 of 7');
});

test('a total of a field taken off the list is not sent, and comes back when the field is shown again', async () => {
  mockApi({ ...base, 'PATCH /api/reports/rp1': { body: { ...openByMachine, version: 4 } } });
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Edit Open work orders by machine' });
  expect(within(group('Totals of Cost')).getByLabelText('Sum')).toBeChecked();
  await user.click(within(group('Cost')).getByLabelText('Show'));
  expect(screen.queryByRole('group', { name: 'Totals of Cost' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  expect(sent('PATCH')[0]).toMatchObject({ columns: ['f_title', 'f_due'], totals: [] });
});

test('while a save is out Preview is held too: a press sends nothing', async () => {
  const gate = { release: () => {} };
  fetchMock.mockResponse(async (req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'PATCH') {
      await new Promise<void>((resolve) => { gate.release = resolve; });
      return { body: JSON.stringify({ ...openByMachine, version: 4 }) };
    }
    const hit = (base as Record<string, { body: unknown }>)[`${req.method} ${path}`];
    return hit ? { body: JSON.stringify(hit.body) } : { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: 'unmocked' } }) };
  });
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Report name'), '!');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  const press = within(screen.getByRole('region', { name: 'Preview' })).getByRole('button', { name: 'Preview' });
  expect(press).toHaveAttribute('aria-disabled', 'true');
  await user.click(press);
  await user.click(screen.getByRole('button', { name: 'Add sort' }));
  expect(screen.queryByRole('group', { name: 'Sort 2' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(sent('POST')).toHaveLength(0);
  expect(sent('PATCH')).toHaveLength(1);
  gate.release();
  expect(await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' })).toBeInTheDocument();
});

test('a message from the server about a part goes under that part, is tied to it, is said in the live region, and takes focus there', async () => {
  const message = "Records can't be sorted by this field";
  mockApi({ ...base, 'PATCH /api/reports/rp1': { status: 422,
    body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { 'sort.0': message } } } } });
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Report name'), '!');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(group('Sort 1')).toHaveAccessibleDescription(message));
  expect(within(group('Sort 1')).getByText(message)).toBeInTheDocument();
  expect(announced()).toContain(`Sort 1: ${message}`);
  await vi.waitFor(() => expect(within(group('Sort 1')).getByLabelText('Sort by')).toHaveFocus());
  // A change to the design takes the server's word away; what was typed stays.
  await user.selectOptions(within(group('Sort 1')).getByLabelText('Order'), 'Descending');
  expect(screen.queryByText(message)).not.toBeInTheDocument();
  expect(screen.getByLabelText('Report name')).toHaveValue('Open work orders by machine!');
});

test('a save met by a session that ended opens the sign-in dialog; once signed in everything typed is there and Save goes through', async () => {
  mockApi({ ...base, 'PATCH /api/reports/rp1': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } });
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Report name');
  await user.clear(name);
  await user.type(name, 'Shop orders');
  await user.click(screen.getByRole('button', { name: 'Add sort' }));
  await user.selectOptions(within(group('Sort 2')).getByLabelText('Sort by'), 'Cost');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const dialog = await screen.findByRole('dialog', { name: 'Your session ended' });
  mockApi({ ...base, 'POST /api/auth/login': { body: {} }, 'PATCH /api/reports/rp1': { body: { ...openByMachine, name: 'Shop orders', version: 4 } } });
  await user.type(within(dialog).getByLabelText('Password'), 'correct horse 1');
  await user.click(within(dialog).getByRole('button', { name: 'Sign in' }));
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.getByRole('alert')).toHaveTextContent('Not saved. Your session ended. Sign in, then try again.');
  expect(screen.getByLabelText('Report name')).toHaveValue('Shop orders');
  expect(within(group('Sort 2')).getByLabelText('Sort by')).toHaveValue('f_cost');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  // The report page opens (it reads the report as the mock serves it).
  expect(await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' })).toBeInTheDocument();
  const patches = sent('PATCH');
  expect(patches).toHaveLength(2);
  expect(patches[1]).toEqual(patches[0]);
  expect(patches[1]).toMatchObject({ name: 'Shop orders', version: 3, sort: [{ fieldId: 'f_due', dir: 'asc' }, { fieldId: 'f_cost', dir: 'asc' }] });
});

test('a table with no fields says so in place of the parts, and Save and Preview say why they do nothing', async () => {
  const empty: TableDef = { id: 't30', appId: 'app1', name: 'Empty', labelFieldId: null, fields: [] };
  mockApi({ ...base, 'GET /api/tables/t30': { body: empty }, 'GET /api/apps/app1/tables': { body: [...appTables, empty] } });
  renderApp(<App />, '/tables/t30/reports/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Report name'), 'Nothing');
  expect(screen.getByText(NO_REPORT_FIELDS, { selector: '.hint' })).toBeInTheDocument();
  expect(screen.queryByRole('group', { name: 'Fields shown' })).not.toBeInTheDocument();
  expect(screen.queryByRole('group', { name: 'Filter' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  expect(announced()).toContain(NO_REPORT_FIELDS);
  const preview = screen.getByRole('region', { name: 'Preview' });
  await user.click(within(preview).getByRole('button', { name: 'Preview' }));
  expect(within(preview).getByRole('alert')).toHaveTextContent(NO_REPORT_FIELDS);
  expect(sent('POST')).toHaveLength(0);
});

describe('the preview has its own status line, there before a preview runs', () => {
  const summary = loadsThisMonth as Extract<ReportDef, { kind: 'summary' }>;
  const summaryOf = (groups: number): ReportView => ({ ...loadsView, report: { ...summary, id: 'rp3', groups: summary.groups.slice(0, groups) } });
  const cut = (groups: number): SummaryResult => ({ ...loadsResult, truncated: true,
    groups: loadsResult.groups.map((g) => ({ ...g, groups: groups === 2 ? g.groups : null })) });
  test.each([1, 2])('a summary cut off at the group limit says so, with %i grouping(s)', async (groups) => {
    mockApi({ ...base, 'GET /api/reports/rp3': { body: summaryOf(groups) }, 'POST /api/tables/t12/reports/preview': { body: cut(groups) } });
    renderApp(<App />, '/reports/rp3/edit');
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Edit Loads this month by farm unit' });
    const preview = screen.getByRole('region', { name: 'Preview' });
    const status = within(preview).getByRole('status');
    expect(status).toHaveTextContent('');
    await user.click(within(preview).getByRole('button', { name: 'Preview' }));
    await within(preview).findByRole('table');
    expect(status).toHaveTextContent(REPORT_MESSAGES.truncated);
  });

  test('a list with more records than the preview shows says how many it shows of how many', async () => {
    mockApi({ ...base, 'POST /api/tables/t20/reports/preview': { body: openPage1 } });
    renderApp(<App />, '/reports/rp1/edit');
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Edit Open work orders by machine' });
    const preview = screen.getByRole('region', { name: 'Preview' });
    await user.click(within(preview).getByRole('button', { name: 'Preview' }));
    await within(preview).findByRole('table');
    expect(within(preview).getByRole('status')).toHaveTextContent(previewShowsText(openPage1));
    expect(previewShowsText(openPage1)).toBe('The preview shows the first 100 of 104 records.');
  });

  test('a preview stays drawn as the design that was run, and says when the design has changed since', async () => {
    mockApi({ ...base, 'GET /api/reports/rp2': { body: loadsView }, 'POST /api/tables/t12/reports/preview': { body: loadsResult } });
    renderApp(<App />, '/reports/rp2/edit');
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Edit Loads this month by farm unit' });
    const preview = screen.getByRole('region', { name: 'Preview' });
    await user.click(within(preview).getByRole('button', { name: 'Preview' }));
    const table = await within(preview).findByRole('table');
    expect(within(table).getByRole('columnheader', { name: 'Farm unit, then Date' })).toBeInTheDocument();
    expect(within(preview).getByRole('status')).not.toHaveTextContent(PREVIEW_STALE);
    await user.click(screen.getByRole('button', { name: 'Remove grouping 2' }));
    await user.click(screen.getByRole('button', { name: 'Remove value 2' }));
    expect(within(preview).getByRole('status')).toHaveTextContent(PREVIEW_STALE);
    expect(within(table).getByRole('columnheader', { name: 'Farm unit, then Date' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Average of Net weight' })).toBeInTheDocument();
    await user.click(within(preview).getByRole('button', { name: 'Preview' }));
    await vi.waitFor(() => expect(within(preview).getByRole('status')).not.toHaveTextContent(PREVIEW_STALE));
    expect(within(within(preview).getByRole('table')).getByRole('columnheader', { name: 'Farm unit' })).toBeInTheDocument();
  });
});

test('a report whose fields were deleted since it was saved opens with its parts marked, and can be fixed and saved', async () => {
  const unfit: ReportDef = { ...(openByMachine as Extract<ReportDef, { kind: 'list' }>), columns: ['f_title', 'f_gone', 'f_cost'], sort: [{ fieldId: 'f_old', dir: 'asc' }],
    groupBy: { fieldId: 'f_gone2', bucket: null, dir: 'asc' }, totals: [{ fieldId: 'f_cost', fn: 'sum' }, { fieldId: 'f_gone', fn: 'avg' }] };
  mockApi({ ...base, 'GET /api/reports/rp1': { body: { ...openView, report: unfit } }, 'PATCH /api/reports/rp1': { body: { ...openByMachine, version: 4 } } });
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Edit Open work orders by machine' });
  expect(screen.getByText(`${FIX_PARTS}.`)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  expect(within(group('Fields shown')).getByText(REPORT_MESSAGES.columns)).toBeInTheDocument();
  expect(within(group(FIELD_GONE_NAME)).getByLabelText('Show')).toBeChecked();
  expect(group('Sort 1')).toHaveAccessibleDescription(REPORT_MESSAGES.sortField);
  expect(within(group('Sort 1')).getByLabelText('Sort by')).toHaveDisplayValue(FIELD_GONE_NAME);
  expect(within(group('Grouping')).getByText(REPORT_MESSAGES.groupField)).toBeInTheDocument();
  await user.click(within(group(FIELD_GONE_NAME)).getByLabelText('Show'));
  await user.selectOptions(within(group('Sort 1')).getByLabelText('Sort by'), 'Due');
  await user.selectOptions(within(group('Grouping')).getByLabelText('Group by'), 'Equipment');
  expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  expect(sent('PATCH')[0]).toMatchObject({ columns: ['f_title', 'f_cost'], sort: [{ fieldId: 'f_due', dir: 'asc' }],
    groupBy: { fieldId: 'f_machine', bucket: null, dir: 'asc' }, totals: [{ fieldId: 'f_cost', fn: 'sum' }] });
});

test('a report that does not exist is not found', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  renderApp(<App />, '/reports/nope/edit');
  expect(await screen.findByText("This report doesn't exist or you don't have access to it.")).toBeInTheDocument();
});
