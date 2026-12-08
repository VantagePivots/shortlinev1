// web/src/reports/ReportDesigner.test.tsx
import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import type { ListResult, ReportDef, ReportView, SummaryResult, TableDef } from '@shortline/shared';
import { field } from '../tables/fixtures';
import { FIELD_GONE_NAME } from '@shortline/shared/filter';
import { REPORT_MESSAGES } from '@shortline/shared/reports';
import { App } from '../App';
import { machine } from '../tables/fixtures';
import { mockApi, mockApiGated, mockApiHolding, owner, renderApp } from '../test-utils';
import { reportKey } from './api';
import { appTables, loadsByUnit, loadsByUnitResult, loadsByUnitView, loadsResult, loadsThisMonth, loadsView, openByMachine, openPage1, openView, workOrders } from './fixtures';
import { FIX_PARTS, NO_ORDER_FIELDS, NO_REPORT_FIELDS, PREVIEW_STALE, REPORT_DELETED, SAVING_REPORT, TABLE_DELETED, previewShowsText } from './ReportDesigner';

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
  // The report page takes focus on its heading once the report has run, so the save's end is heard and the keyboard
  // starts from the report.
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Open work orders by machine' })).toHaveFocus());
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
// Focus in the designer's own lists, held controls, messages from the server, a session that ends,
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

test('while a save is out a tick box pressed or given Space keeps showing what the report holds, keeps focus and changes nothing', async () => {
  const gates = gatedPatches(base, [{ body: { ...openByMachine, version: 4 } }]);
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Report name'), '!');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(gates).toHaveLength(1));
  for (const box of [within(group('Title')).getByLabelText('Show'), within(group('Totals of Cost')).getByLabelText('Sum'), within(group('Totals of Cost')).getByLabelText('Average')]) {
    const was = (box as HTMLInputElement).checked;
    box.focus();
    await user.click(box);
    await user.keyboard(' ');
    expect([(box as HTMLInputElement).checked, document.activeElement, box.getAttribute('aria-disabled')]).toEqual([was, box, 'true']);
  }
  gates[0]!();
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  expect(sent('PATCH')[0]).toMatchObject({ columns: ['f_title', 'f_due', 'f_cost'], totals: [{ fieldId: 'f_cost', fn: 'sum' }] });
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
  // The dialog gives focus back to Save, which was held (never disabled) while the save was out.
  expect(screen.getByRole('button', { name: 'Save' })).toHaveFocus();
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
  expect(within(group('Fields shown')).getByText(REPORT_MESSAGES.columnGone)).toBeInTheDocument();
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

// ---------------------------------------------------------------------------------------------------------------
// Focus while a save is out, a report deleted while it is changed, and the guards.

const BUSY = { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } };
const CHANGED = { status: 409, body: { error: { code: 'conflict', message: REPORT_MESSAGES.changed } } };
const GONE = { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } };
type Answer = { status?: number; body: unknown };

/** Serves `routes`; each PATCH takes the next of `answers` and is held until the test releases it. */
function gatedPatches(routes: Record<string, Answer>, answers: Answer[]) {
  const gates: (() => void)[] = [];
  fetchMock.mockResponse(async (req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'PATCH') {
      const answer = answers.shift() ?? { body: {} };
      await new Promise<void>((resolve) => { gates.push(resolve); });
      return { status: answer.status ?? 200, body: JSON.stringify(answer.body) };
    }
    const hit = routes[`${req.method} ${path}`];
    return hit ? { status: hit.status ?? 200, body: JSON.stringify(hit.body) } : { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: 'unmocked' } }) };
  });
  return gates;
}

test('while a save is out the button pressed keeps focus and is held, the bar says a save is running, and a press sends nothing: Save, Try again, Save over their changes', async () => {
  const gates = gatedPatches({ ...base, 'GET /api/reports/rp1': { body: openView } }, [BUSY, CHANGED, { body: { ...openByMachine, version: 4 } }]);
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Report name'), '!');
  const save = screen.getByRole('button', { name: 'Save' });
  await user.click(save);
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  expect(save).toHaveFocus();
  expect(save).toHaveAttribute('aria-disabled', 'true');
  expect(save).not.toBeDisabled();
  expect(announced()).toContain(SAVING_REPORT);
  await user.click(save);
  await user.keyboard('{Enter}');
  fireEvent.submit(document.querySelector('.report-design form')!);
  expect(sent('PATCH')).toHaveLength(1);
  gates[0]!();
  const busy = await screen.findByRole('alert');
  await vi.waitFor(() => expect(busy).toHaveFocus());
  const tryAgain = within(busy).getByRole('button', { name: 'Try again' });
  await user.click(tryAgain);
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(2));
  // The alert stays, with its button held and focused, until the answer replaces it.
  expect(tryAgain).toBeInTheDocument();
  expect(tryAgain).toHaveFocus();
  expect(tryAgain).toHaveAttribute('aria-disabled', 'true');
  await user.click(tryAgain);
  expect(sent('PATCH')).toHaveLength(2);
  gates[1]!();
  await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(REPORT_MESSAGES.changed));
  const changed = screen.getByRole('alert');
  expect(changed).not.toBe(busy);
  await vi.waitFor(() => expect(changed).toHaveFocus());
  const over = within(changed).getByRole('button', { name: 'Save over their changes' });
  await user.click(over);
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(3));
  expect(over).toHaveFocus();
  expect(over).toHaveAttribute('aria-disabled', 'true');
  expect(document.activeElement).not.toBe(document.body);
  await user.click(over);
  expect(sent('PATCH')).toHaveLength(3);
  gates[2]!();
  expect(await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' })).toBeInTheDocument();
});

test('a failure with the same words as the last is a fresh alert, and takes focus again', async () => {
  const gates = gatedPatches(base, [BUSY, BUSY]);
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Report name'), '!');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(gates).toHaveLength(1));
  gates[0]!();
  const first = await screen.findByRole('alert');
  await user.click(within(first).getByRole('button', { name: 'Try again' }));
  await vi.waitFor(() => expect(gates).toHaveLength(2));
  gates[1]!();
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  const second = screen.getByRole('alert');
  expect(second).toHaveTextContent('Not saved. Someone else is changing this app. Try again.');
  await vi.waitFor(() => expect(second).toHaveFocus());
});

describe('a session that ends on a button inside the alert: once signed in, focus is on the new alert, not the page body', () => {
  // The page under the sign-in dialog is inert, as browsers enforce: nothing inside an inert part can take focus.
  const realFocus = HTMLElement.prototype.focus;
  beforeEach(() => {
    HTMLElement.prototype.focus = function focus(this: HTMLElement, options?: FocusOptions) {
      if (this.closest('[inert]')) return;
      realFocus.call(this, options);
    };
  });
  afterEach(() => {
    HTMLElement.prototype.focus = realFocus;
  });

  test.each([['Try again', BUSY], ['Save over their changes', CHANGED]] as const)('%s', async (button, first) => {
    mockApi({ ...base, 'PATCH /api/reports/rp1': first });
    renderApp(<App />, '/reports/rp1/edit');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Report name'), '!');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    await vi.waitFor(() => expect(alert).toHaveFocus());
    mockApi({ ...base, 'POST /api/auth/login': { body: {} },
      'PATCH /api/reports/rp1': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } });
    await user.click(within(alert).getByRole('button', { name: button }));
    const dialog = await screen.findByRole('dialog', { name: 'Your session ended' });
    await user.type(within(dialog).getByLabelText('Password'), 'correct horse 1');
    await user.click(within(dialog).getByRole('button', { name: 'Sign in' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const now = screen.getByRole('alert');
    expect(now).toHaveTextContent('Not saved. Your session ended. Sign in, then try again.');
    await vi.waitFor(() => expect(now).toHaveFocus());
  });
});

test('two submits in one tick send one save', async () => {
  const gates = gatedPatches(base, [{ body: { ...openByMachine, version: 4 } }]);
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Report name'), '!');
  const form = document.querySelector('.report-design form')!;
  fireEvent.submit(form);
  fireEvent.submit(form);
  await vi.waitFor(() => expect(gates).toHaveLength(1));
  expect(sent('PATCH')).toHaveLength(1);
  gates[0]!();
  expect(await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' })).toBeInTheDocument();
  expect(sent('PATCH')).toHaveLength(1);
});

test('a preview pressed twice while it runs sends one request', async () => {
  const gate = { release: () => {} };
  fetchMock.mockResponse(async (req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'POST' && path === '/api/tables/t20/reports/preview') {
      await new Promise<void>((resolve) => { gate.release = resolve; });
      return { body: JSON.stringify(openPage1) };
    }
    const hit = (base as Record<string, { body: unknown }>)[`${req.method} ${path}`];
    return hit ? { body: JSON.stringify(hit.body) } : { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: 'unmocked' } }) };
  });
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Edit Open work orders by machine' });
  const preview = screen.getByRole('region', { name: 'Preview' });
  const press = within(preview).getByRole('button', { name: 'Preview' });
  // Both presses before the page draws again, so the second meets the button as it was.
  act(() => {
    press.click();
    press.click();
  });
  await vi.waitFor(() => expect(sent('POST', '/api/tables/t20/reports/preview')).toHaveLength(1));
  await user.click(press);
  expect(sent('POST', '/api/tables/t20/reports/preview')).toHaveLength(1);
  gate.release();
  expect(await within(preview).findByRole('table')).toBeInTheDocument();
  expect(sent('POST', '/api/tables/t20/reports/preview')).toHaveLength(1);
});

test('a change sent to a control while a save is out changes nothing', async () => {
  const gates = gatedPatches(base, [BUSY]);
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Report name');
  await user.type(name, '!');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(gates).toHaveLength(1));
  // Straight to the controls' own change handlers, past what the browser would hold back.
  fireEvent.change(name, { target: { value: 'Changed while held' } });
  fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'summary' } });
  fireEvent.change(within(group('Sort 1')).getByLabelText('Order'), { target: { value: 'desc' } });
  fireEvent.click(within(group('Title')).getByLabelText('Show'));
  gates[0]!();
  await screen.findByRole('alert');
  expect(name).toHaveValue('Open work orders by machine!');
  expect(screen.getByLabelText('Kind')).toHaveValue('list');
  expect(within(group('Sort 1')).getByLabelText('Order')).toHaveValue('asc');
  expect(within(group('Title')).getByLabelText('Show')).toBeChecked();
});

describe('a report deleted while it is being changed', () => {
  const asNew = { ...openByMachine, id: 'rp9', name: 'Open work orders by machine!', version: 1 };
  const newRoutes = { 'POST /api/tables/t20/reports': { status: 201, body: asNew }, 'GET /api/reports/rp9': { body: { ...openView, report: asNew } },
    'GET /api/reports/rp9/run': { body: openPage1 } };

  test('Save answered not found says so, keeps everything, and offers Save as a new report, which opens the new report', async () => {
    mockApi({ ...base, ...newRoutes, 'PATCH /api/reports/rp1': GONE });
    renderApp(<App />, '/reports/rp1/edit');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Report name'), '!');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(REPORT_DELETED);
    await vi.waitFor(() => expect(alert).toHaveFocus());
    expect(within(alert).queryByRole('button', { name: 'Save over their changes' })).not.toBeInTheDocument();
    expect(within(alert).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Report name')).toHaveValue('Open work orders by machine!');
    await user.click(within(alert).getByRole('button', { name: 'Save as a new report' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine!' })).toBeInTheDocument();
    expect(sent('PATCH')).toHaveLength(1);
    const { name: _n, ...rest } = openInput;
    expect(sent('POST')).toEqual([{ name: 'Open work orders by machine!', ...rest }]);
  });

  test('after a conflict, Save over their changes meeting a deleted report offers Save as a new report once, with no loop', async () => {
    mockApi({ ...base, ...newRoutes, 'PATCH /api/reports/rp1': CHANGED });
    renderApp(<App />, '/reports/rp1/edit');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Report name'), '!');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const changed = await screen.findByRole('alert');
    mockApi({ ...base, ...newRoutes, 'GET /api/reports/rp1': GONE, 'PATCH /api/reports/rp1': CHANGED });
    await user.click(within(changed).getByRole('button', { name: 'Save over their changes' }));
    await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(REPORT_DELETED));
    const alert = screen.getByRole('alert');
    expect(within(alert).queryByRole('button', { name: 'Save over their changes' })).not.toBeInTheDocument();
    expect(within(alert).getAllByRole('button')).toHaveLength(1);
    await user.click(within(alert).getByRole('button', { name: 'Save as a new report' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine!' })).toBeInTheDocument();
    expect(sent('PATCH')).toHaveLength(1);
    expect(sent('POST')).toHaveLength(1);
  });
});

describe('a field deleted elsewhere while the designer is open', () => {
  const PATCH_OK = { body: { ...openByMachine, name: 'Open work orders by machine!', version: 5 } };

  test('a new report: Save answered about the fields shown reads the table again, names the field gone, and saves once it is not shown', async () => {
    mockApi({ ...base, 'POST /api/tables/t20/reports': { status: 201, body: openByMachine } });
    renderApp(<App />, '/tables/t20/reports/new');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Report name'), 'Open work orders by machine');
    await user.click(within(group('Photos')).getByLabelText('Show'));
    // Someone deletes Done from the table; the server refuses the list that still shows it.
    const noDone: TableDef = { ...workOrders, fields: workOrders.fields.filter((f) => f.id !== 'f_done') };
    mockApi({ ...base, 'GET /api/tables/t20': { body: noDone }, 'GET /api/apps/app1/tables': { body: appTables.map((t) => (t.id === 't20' ? noDone : t)) },
      'POST /api/tables/t20/reports': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { columns: REPORT_MESSAGES.columnGone } } } } });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(within(group('Fields shown')).getByRole('group', { name: FIELD_GONE_NAME })).toBeInTheDocument());
    expect(screen.queryByRole('group', { name: 'Done' })).not.toBeInTheDocument();
    expect(group('Fields shown')).toHaveAccessibleDescription(REPORT_MESSAGES.columnGone);
    expect(announced()).toContain(`Fields shown: ${REPORT_MESSAGES.columnGone}`);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByLabelText('Report name')).toHaveValue('Open work orders by machine');
    expect(within(group('Photos')).getByLabelText('Show')).not.toBeChecked();
    mockApi({ ...base, 'GET /api/tables/t20': { body: noDone }, 'POST /api/tables/t20/reports': { status: 201, body: openByMachine } });
    await user.click(within(group(FIELD_GONE_NAME)).getByLabelText('Show'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(sent('POST')).toHaveLength(2));
    expect(sent('POST')[1].columns).toEqual(['f_title', 'f_machine', 'f_status', 'f_due', 'f_cost']);
    expect(await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' })).toBeInTheDocument();
  });

  test('a stored report: the conflict reads the report and table again, Save over their changes checks against the table as it is now, and the fixed report saves', async () => {
    mockApi(base);
    renderApp(<App />, '/reports/rp1/edit');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Report name'), '!');
    // Title is deleted from the table, which takes it off this list and moves the report's version.
    const noTitle: TableDef = { ...workOrders, fields: workOrders.fields.filter((f) => f.id !== 'f_title') };
    const moved = { ...openView, report: { ...openByMachine, version: 4, columns: ['f_due', 'f_cost'] }, table: noTitle };
    mockApi({ ...base, 'GET /api/reports/rp1': { body: moved }, 'GET /api/apps/app1/tables': { body: appTables.map((t) => (t.id === 't20' ? noTitle : t)) },
      'PATCH /api/reports/rp1': CHANGED });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const changed = await screen.findByRole('alert');
    expect(changed).toHaveTextContent(REPORT_MESSAGES.changed);
    await vi.waitFor(() => expect(within(group('Fields shown')).getByRole('group', { name: FIELD_GONE_NAME })).toBeInTheDocument());
    expect(screen.getByText(`${FIX_PARTS}.`)).toBeInTheDocument();
    await user.click(within(changed).getByRole('button', { name: 'Save over their changes' }));
    // Checked against the table as it is now: nothing is sent, and the part is marked and takes focus.
    await vi.waitFor(() => expect(group('Fields shown')).toHaveAccessibleDescription(REPORT_MESSAGES.columnGone));
    await vi.waitFor(() => expect(group('Fields shown')).toContainElement(document.activeElement as HTMLElement));
    expect(sent('PATCH')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Save over their changes' })).not.toBeInTheDocument();
    expect(announced()).toContain(`Fields shown: ${REPORT_MESSAGES.columnGone}`);
    expect(screen.getByLabelText('Report name')).toHaveValue('Open work orders by machine!');
    mockApi({ ...base, 'GET /api/reports/rp1': { body: moved }, 'PATCH /api/reports/rp1': PATCH_OK });
    await user.click(within(group(FIELD_GONE_NAME)).getByLabelText('Show'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(2));
    expect(sent('PATCH')[1]).toMatchObject({ name: 'Open work orders by machine!', version: 4, columns: ['f_due', 'f_cost'] });
  });
});

test('removing the only sort when no field can order records leaves focus on the Sorting part', async () => {
  const photos: TableDef = { id: 't40', appId: 'app1', name: 'Photos', labelFieldId: null, fields: [field('f_ph', 't40', 'Photos', 'attachment', null, 0)] };
  const stored: ReportDef = { id: 'rp4', tableId: 't40', version: 1, name: 'Photos', kind: 'list', filter: { match: 'all', conditions: [] },
    columns: ['f_ph'], sort: [{ fieldId: 'f_old', dir: 'asc' }], groupBy: null, totals: [] };
  mockApi({ ...base, 'GET /api/reports/rp4': { body: { report: stored, table: photos, timeZone: 'UTC' } } });
  renderApp(<App />, '/reports/rp4/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Edit Photos' });
  expect(screen.getByRole('button', { name: 'Add sort' })).toBeDisabled();
  expect(within(group('Sorting')).getByText(NO_ORDER_FIELDS)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Remove sort 1' }));
  await vi.waitFor(() => expect(group('Sorting')).toHaveFocus());
});

test('fields no longer in the table are named apart while shown, and leave the list once not shown', async () => {
  const stored: ReportDef = { ...(openByMachine as Extract<ReportDef, { kind: 'list' }>), columns: ['f_title', 'f_gone1', 'f_gone2'], totals: [] };
  mockApi({ ...base, 'GET /api/reports/rp1': { body: { ...openView, report: stored } } });
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Edit Open work orders by machine' });
  const names = () => [...group('Fields shown').querySelectorAll('ol > li legend')].map((l) => l.textContent);
  expect(names().slice(0, 3)).toEqual(['Title', `${FIELD_GONE_NAME} (1)`, `${FIELD_GONE_NAME} (2)`]);
  await user.click(within(group(`${FIELD_GONE_NAME} (1)`)).getByLabelText('Show'));
  // The other keeps its number while the page is open.
  expect(names().slice(0, 2)).toEqual(['Title', `${FIELD_GONE_NAME} (2)`]);
  await vi.waitFor(() => expect(within(group(`${FIELD_GONE_NAME} (2)`)).getByLabelText('Show')).toHaveFocus());
  await user.click(within(group(`${FIELD_GONE_NAME} (2)`)).getByLabelText('Show'));
  expect(names().some((n) => n?.startsWith(FIELD_GONE_NAME))).toBe(false);
  await vi.waitFor(() => expect(within(group('Equipment')).getByLabelText('Show')).toHaveFocus());
  expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
});

test('a field no longer in the table keeps its number as it moves, and the announcement names it so', async () => {
  const stored: ReportDef = { ...(openByMachine as Extract<ReportDef, { kind: 'list' }>), columns: ['f_title', 'f_gone1', 'f_gone2'], totals: [] };
  mockApi({ ...base, 'GET /api/reports/rp1': { body: { ...openView, report: stored } } });
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Edit Open work orders by machine' });
  await user.click(within(group(`${FIELD_GONE_NAME} (2)`)).getByRole('button', { name: 'Move up' }));
  const names = [...group('Fields shown').querySelectorAll('ol > li legend')].map((l) => l.textContent);
  expect(names.slice(0, 3)).toEqual(['Title', `${FIELD_GONE_NAME} (2)`, `${FIELD_GONE_NAME} (1)`]);
  expect(announced()).toContain(`${FIELD_GONE_NAME} (2) moved to position 2 of`);
  await vi.waitFor(() => expect(within(group(`${FIELD_GONE_NAME} (2)`)).getByRole('button', { name: 'Move up' })).toHaveFocus());
});

test('saving as a new report when the table is gone too says so, offers no save, keeps what was typed and leads back to the apps', async () => {
  mockApi({ ...base, 'PATCH /api/reports/rp1': GONE, 'POST /api/tables/t20/reports': GONE });
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Report name'), '!');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const deleted = await screen.findByRole('alert');
  await user.click(within(deleted).getByRole('button', { name: 'Save as a new report' }));
  await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(TABLE_DELETED));
  const alert = screen.getByRole('alert');
  await vi.waitFor(() => expect(alert).toHaveFocus());
  expect(within(alert).queryAllByRole('button')).toHaveLength(0);
  expect(within(alert).getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/');
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save).toBeDisabled();
  expect(announced()).toContain(TABLE_DELETED);
  fireEvent.submit(document.querySelector('.report-design form')!);
  await user.type(screen.getByLabelText('Report name'), '?');
  expect(save).toBeDisabled();
  expect(screen.getByLabelText('Report name')).toHaveValue('Open work orders by machine!?');
  expect(sent('POST')).toHaveLength(1);
  expect(sent('PATCH')).toHaveLength(1);
});

describe('a summary shown as a chart', () => {
  const loadsBase = { 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: appTables }, 'GET /api/reports/rp2': { body: loadsView },
    'GET /api/reports/rp2/run': { body: loadsResult }, 'GET /api/reports/rp3': { body: loadsByUnitView }, 'GET /api/reports/rp3/run': { body: loadsByUnitResult } };
  const chartPart = () => group('Chart');
  const showAs = () => within(chartPart()).getByLabelText('Show as');
  const chartShows = () => within(chartPart()).getByLabelText('Chart shows');

  test('Show as and Chart shows: a chart that does not fit the summary is marked under Chart, and the chart that fits is sent with the report', async () => {
    mockApi({ ...loadsBase, 'PATCH /api/reports/rp2': { body: loadsThisMonth } });
    renderApp(<App />, '/reports/rp2/edit');
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Edit Loads this month by farm unit' });
    expect(Array.from((showAs() as HTMLSelectElement).options).map((o) => o.text)).toEqual(['Table only', 'Bar chart', 'Line chart', 'Pie chart']);
    expect(showAs()).toHaveValue('');
    expect(within(chartPart()).queryByLabelText('Chart shows')).not.toBeInTheDocument();
    await user.selectOptions(showAs(), 'Bar chart');
    expect(Array.from((chartShows() as HTMLSelectElement).options).map((o) => o.text)).toEqual(['Count of records', 'Sum of Net weight', 'Average of Net weight']);
    expect(chartShows()).toHaveValue('count');
    // A stack of averages adds up to nothing: said under Chart, tied to Show as, and Save says a part needs fixing.
    await user.selectOptions(chartShows(), 'Average of Net weight');
    expect(within(chartPart()).getByText('With two groupings a bar chart can show the count or a sum')).toBeInTheDocument();
    expect(showAs()).toHaveAccessibleDescription('With two groupings a bar chart can show the count or a sum');
    expect(showAs()).toBeInvalid();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(announced()).toContain('Fix the parts marked above.');
    await user.selectOptions(chartShows(), 'Sum of Net weight');
    expect(showAs()).toBeValid();
    await user.selectOptions(showAs(), 'Pie chart');
    expect(within(chartPart()).getByText('A pie chart needs a summary with one grouping')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove grouping 2' }));
    expect(within(chartPart()).queryByText('A pie chart needs a summary with one grouping')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
    expect(sent('PATCH')[0]).toMatchObject({ kind: 'summary', groups: [{ fieldId: 'f_unit', bucket: null, dir: 'asc' }], chart: { type: 'pie', value: 1 } });
  });

  test('a stored chart opens as saved, the preview draws it above the table, and Table only takes it off what is sent', async () => {
    mockApi({ ...loadsBase, 'POST /api/tables/t12/reports/preview': { body: loadsByUnitResult }, 'PATCH /api/reports/rp3': { body: loadsByUnit } });
    renderApp(<App />, '/reports/rp3/edit');
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Edit Loads this month by farm unit' });
    expect(showAs()).toHaveValue('bar');
    expect((chartShows() as HTMLSelectElement).selectedOptions[0]!.text).toBe('Sum of Net weight');
    const preview = screen.getByRole('region', { name: 'Preview' });
    await user.click(within(preview).getByRole('button', { name: 'Preview' }));
    const chart = await within(preview).findByRole('img', { name: 'Loads, bar chart' });
    expect(chart).toHaveAccessibleDescription('Sum of Net weight by Farm unit. 2 groups. Largest: North 40, 150000.3.');
    expect(chart.compareDocumentPosition(within(preview).getByRole('table')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sent('POST', '/api/tables/t12/reports/preview')[0]).toMatchObject({ chart: { type: 'bar', value: 1 } });
    // Another kind of chart is a change to the design: the preview stays as it was run and says so.
    await user.selectOptions(showAs(), 'Line chart');
    expect(announced()).toContain(PREVIEW_STALE);
    expect(within(preview).getByRole('img', { name: 'Loads, bar chart' })).toBeInTheDocument();
    await user.selectOptions(showAs(), 'Table only');
    expect(within(chartPart()).queryByLabelText('Chart shows')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
    expect(Object.hasOwn(sent('PATCH')[0], 'chart')).toBe(false);
  });

  test('the chart keeps the value it shows while a line before it is removed; when its own line is removed the part asks what the chart shows', async () => {
    mockApi({ ...loadsBase, 'PATCH /api/reports/rp2': { body: loadsThisMonth } });
    renderApp(<App />, '/reports/rp2/edit');
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Edit Loads this month by farm unit' });
    await user.selectOptions(showAs(), 'Line chart');
    await user.selectOptions(chartShows(), 'Average of Net weight');
    await user.click(screen.getByRole('button', { name: 'Remove value 1' }));
    expect((chartShows() as HTMLSelectElement).selectedOptions[0]!.text).toBe('Average of Net weight');
    await user.click(screen.getByRole('button', { name: 'Remove value 1' }));
    expect(within(chartPart()).getByText('Choose what the chart shows')).toBeInTheDocument();
    expect(chartShows()).toHaveAccessibleDescription('Choose what the chart shows');
    expect((chartShows() as HTMLSelectElement).selectedOptions[0]!.text).toBe('');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    // A value added now is not the one the chart showed.
    await user.click(screen.getByRole('button', { name: 'Add value' }));
    expect(within(chartPart()).getByText('Choose what the chart shows')).toBeInTheDocument();
    await user.selectOptions(chartShows(), 'Sum of Gross');
    expect(within(chartPart()).queryByText('Choose what the chart shows')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
    expect(sent('PATCH')[0]).toMatchObject({ values: [{ fieldId: 'f_gross', fn: 'sum' }], chart: { type: 'line', value: 1 } });
  });

  test('switching the kind to List keeps the chart choice and does not send it; Summary brings it back', async () => {
    const noLoads: ListResult = { kind: 'list', columns: ['f_net'], records: [], total: 0, page: 1, pages: 1, pageSize: 100, groups: null, totals: [] };
    mockApi({ ...loadsBase, 'POST /api/tables/t12/reports/preview': { body: loadsByUnitResult } });
    renderApp(<App />, '/reports/rp3/edit');
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Edit Loads this month by farm unit' });
    // One preview draws a summary with its chart, then a list, then the summary again, in the same place.
    const preview = screen.getByRole('region', { name: 'Preview' });
    await user.click(within(preview).getByRole('button', { name: 'Preview' }));
    expect(await within(preview).findByRole('img', { name: 'Loads, bar chart' })).toBeInTheDocument();
    mockApi({ ...loadsBase, 'POST /api/tables/t12/reports/preview': { body: noLoads } });
    await user.selectOptions(screen.getByLabelText('Kind'), 'List');
    expect(screen.queryByRole('group', { name: 'Chart' })).not.toBeInTheDocument();
    await user.click(within(preview).getByRole('button', { name: 'Preview' }));
    expect(await within(preview).findByText(REPORT_MESSAGES.noRecords)).toBeInTheDocument();
    expect(within(preview).queryByRole('img')).not.toBeInTheDocument();
    expect(sent('POST', '/api/tables/t12/reports/preview')).toHaveLength(2);
    expect(Object.hasOwn(sent('POST', '/api/tables/t12/reports/preview')[1], 'chart')).toBe(false);
    await user.selectOptions(screen.getByLabelText('Kind'), 'Summary');
    expect(showAs()).toHaveValue('bar');
    expect((chartShows() as HTMLSelectElement).selectedOptions[0]!.text).toBe('Sum of Net weight');
    mockApi({ ...loadsBase, 'POST /api/tables/t12/reports/preview': { body: loadsByUnitResult } });
    await user.click(within(preview).getByRole('button', { name: 'Preview' }));
    expect(await within(preview).findByRole('img', { name: 'Loads, bar chart' })).toBeInTheDocument();
  });

  test('a message from the server about the chart goes under Chart, is said beside Save and takes focus on Show as; while a save is out both lists are held', async () => {
    const refusal = { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { chart: 'A pie chart can show the count or a sum' } } } };
    const gate = mockApiHolding({ ...loadsBase, 'PATCH /api/reports/rp3': refusal }, 'PATCH /api/reports/rp3');
    renderApp(<App />, '/reports/rp3/edit');
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Edit Loads this month by farm unit' });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(showAs()).toHaveAttribute('aria-disabled', 'true'));
    expect(chartShows()).toHaveAttribute('aria-disabled', 'true');
    await user.selectOptions(showAs(), 'Pie chart');
    expect(showAs()).toHaveValue('bar');
    await act(async () => { gate.release(); });
    expect(await within(chartPart()).findByText('A pie chart can show the count or a sum')).toBeInTheDocument();
    expect(announced()).toContain('Chart: A pie chart can show the count or a sum.');
    await vi.waitFor(() => expect(showAs()).toHaveFocus());
    expect(showAs()).not.toHaveAttribute('aria-disabled');
  });
});

test('a designer page drawn for someone who may not design says the page does not exist, and no save can be sent', async () => {
  const crew = { design: false, add: true, change: true, delete: true, export: true, readOnly: [] };
  mockApi({ ...base, 'GET /api/tables/t20': { body: { ...workOrders, access: crew } } });
  const first = renderApp(<App />, '/tables/t20/reports/new');
  expect(await screen.findByText("This page doesn't exist or you don't have access to it.")).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/');
  expect([screen.queryByRole('button', { name: 'Save' }), screen.queryByLabelText('Report name')]).toEqual([null, null]);
  first.unmount();
  fetchMock.mockClear();

  mockApi({ ...base, 'GET /api/reports/rp1': { body: { ...openView, table: { ...workOrders, access: crew } } } });
  renderApp(<App />, '/reports/rp1/edit');
  expect(await screen.findByText("This page doesn't exist or you don't have access to it.")).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  // Nothing a designer would need is read for it either: no app tables, no preview.
  expect(fetchMock.mock.calls.map((c) => [c[1]?.method ?? 'GET', String(c[0])]).filter(([, u]) => u !== '/api/me')).toEqual([['GET', '/api/reports/rp1']]);
});

describe('Try again after the first read failed', () => {
  const failing = { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } };

  test('Try again is held and keeps focus while it reads; a failure again is a new alert, and the designer then drawn puts focus on its heading once', async () => {
    const READ = 'GET /api/reports/rp1';
    const gate = mockApiGated(base, [READ]);
    const read = gate(READ);
    read.after = failing;
    read.release();
    renderApp(<App />, '/reports/rp1/edit');
    const user = userEvent.setup();
    const first = await screen.findByRole('alert');
    const retry = screen.getByRole('button', { name: 'Try again' });
    await user.click(retry);
    expect([retry.getAttribute('aria-disabled'), document.activeElement, screen.getByRole('alert')]).toEqual(['true', retry, first]);
    read.release();
    await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
    expect([retry.getAttribute('aria-disabled'), document.activeElement]).toEqual([null, retry]);
    read.after = null;
    await user.click(retry);
    expect([retry.getAttribute('aria-disabled'), document.activeElement]).toEqual(['true', retry]);
    read.release();
    const heading = await screen.findByRole('heading', { level: 1, name: 'Edit Open work orders by machine' });
    await vi.waitFor(() => expect(heading).toHaveFocus());
  });

  test('a retry that finds the report gone, or the reader no longer a designer, puts focus on the page that says so', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1': failing });
    const first = renderApp(<App />, '/reports/rp1/edit');
    const user = userEvent.setup();
    await screen.findByRole('alert');
    mockApi({ ...base, 'GET /api/reports/rp1': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText("This report doesn't exist or you don't have access to it.")).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Not found' })).toHaveFocus());
    first.unmount();
    mockApi({ ...base, 'GET /api/reports/rp1': failing });
    renderApp(<App />, '/reports/rp1/edit');
    await screen.findByRole('alert');
    mockApi({ ...base, 'GET /api/reports/rp1': { body: { ...openView, table: { ...openView.table, access: { design: false, add: false, change: false, delete: false, export: true, readOnly: [] } } } } });
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText("This page doesn't exist or you don't have access to it.")).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Not found' })).toHaveFocus());
  });
});

describe('a report opened again in its designer', () => {
  /** What an earlier visit read: since then the report was renamed and saved elsewhere (version 3 now). */
  const earlier: ReportView = { ...openView, report: { ...openByMachine, name: 'Open orders (before)', version: 2, columns: ['f_title'] } };
  const withEarlierRead = () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(reportKey('rp1'), earlier);
    return client;
  };

  test('shows what is stored now, never the design an earlier visit read, and saves under the version now stored', async () => {
    const gate = mockApiHolding({ ...base, 'PATCH /api/reports/rp1': { body: { ...openByMachine, version: 4 } } }, 'GET /api/reports/rp1');
    renderApp(<App />, '/reports/rp1/edit', withEarlierRead());
    expect(await screen.findByText('Loading report...')).toBeInTheDocument();
    expect(screen.queryByLabelText('Report name')).not.toBeInTheDocument();
    gate.release();
    const name = await screen.findByLabelText('Report name');
    expect(name).toHaveValue('Open work orders by machine');
    const user = userEvent.setup();
    await user.type(name, ' (shop)');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
    expect(sent('PATCH')[0]).toMatchObject({ name: 'Open work orders by machine (shop)', version: 3, columns: openByMachine.columns });
  });

  test('when the new read fails, its failure and Try again are shown, never the earlier design', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1': { status: 503, body: { error: { code: 'busy', message: 'Shortline is busy. Try again in a moment.' } } } });
    renderApp(<App />, '/reports/rp1/edit', withEarlierRead());
    expect(await screen.findByRole('alert')).toHaveTextContent('Shortline is busy. Try again in a moment.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Report name')).not.toBeInTheDocument();
  });
});
