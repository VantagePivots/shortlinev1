import { act, fireEvent, screen, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import { useNavigate } from 'react-router-dom';
import { App } from '../App';
import { mockApi, mockApiHolding, owner, renderApp } from '../test-utils';
import { field, formula, job, jobs, linkTable, machine, machines, NAME_ID, order, orders, record, table, withPerson, workOrder, YEAR_ID } from './fixtures';
import { ApiFailure } from '../api/client';
import { fileValue, gateSends, picked, type Send } from '../files/fakeSends';
import { standing } from '../account/fixtures';
import { READ_ONLY_NOTE } from './RecordPage';

vi.mock('../files/transport', async (original) => ({ ...(await original<typeof import('../files/transport')>()), sendFile: vi.fn() }));

let sends: Send[];
beforeEach(() => { sends = gateSends(); });
import { recordKey } from './useRecords';
import { FORM_CHANGED, RECORD_FIELDS_CHANGED } from './saveFailure';
import { LEAVE_QUESTION } from '../forms/useLeaveGuard';
import type { TableDef } from '@shortline/shared';

const CONFLICT = 'Someone else changed this record. Reload to see their changes.';
const CONFLICT_SHOWN = 'This record was changed by someone else. Reload shows the saved record; what you typed or added will be replaced.';

function calls(method: string) {
  return fetchMock.mock.calls.filter((c) => c[1]?.method === method);
}

const base = {
  'GET /api/me': { body: owner },
  'GET /api/apps/app1/tables': { body: [table] },
  'GET /api/tables/t1': { body: table },
  'GET /api/tables/t1/records/r1': { body: record(1) },
  'GET /api/tables/t1/records': { body: { items: [record(1)], nextCursor: null } },
  'GET /api/tables/t1/forms': { body: [{ id: 'default', tableId: 't1', name: 'All fields' }] },
};

test('deleting a record asks first and only deletes on confirm', async () => {
  mockApi({ ...base, 'DELETE /api/tables/t1/records/r1': { status: 204 } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete' }));
  const dialog = screen.getByRole('alertdialog');
  expect(dialog).toHaveTextContent("Delete \"Tractor 1\"? This can't be undone.");
  expect(calls('DELETE')).toHaveLength(0);

  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(calls('DELETE')).toHaveLength(0);

  await user.click(screen.getByRole('button', { name: 'Delete' }));
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  await screen.findByRole('heading', { name: /Tractors/ });
  expect(calls('DELETE')).toHaveLength(1);
});

test('a new record shows every field in one column, saves, and goes back to the table', async () => {
  mockApi({ ...base, 'POST /api/tables/t1/records': { status: 201, body: record(7) } });
  renderApp(<App />, '/tables/t1/records/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Name'), 'Baler');
  await user.type(screen.getByLabelText('Year'), '2012');
  expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('heading', { name: /Tractors/ });
  expect(JSON.parse(String(calls('POST')[0]?.[1]?.body))).toEqual({ values: { [NAME_ID]: 'Baler', [YEAR_ID]: '2012' } });
});

test('a field error from the server shows under that field and keeps what was typed', async () => {
  mockApi({
    ...base,
    'PATCH /api/tables/t1/records/r1': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { [YEAR_ID]: 'Enter a number' } } } },
  });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  const year = await screen.findByLabelText('Year');
  await user.clear(year);
  await user.type(year, 'abc');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText('Enter a number');
  expect(year).toHaveValue('abc');
  expect(year).toHaveAccessibleDescription('Enter a number');
  expect(JSON.parse(String(calls('PATCH')[0]?.[1]?.body))).toEqual({ version: 1, values: { [YEAR_ID]: 'abc' } });
});

test('a conflict offers Reload, which brings back the current record', async () => {
  mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': { status: 409, body: { error: { code: 'conflict', message: CONFLICT } } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Name');
  await user.type(name, ' edited');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(CONFLICT_SHOWN);
  expect(calls('PATCH')).toHaveLength(1);

  mockApi({ ...base, 'GET /api/tables/t1/records/r1': { body: { ...record(1, { [NAME_ID]: 'Theirs', [YEAR_ID]: 2001 }), version: 2 } } });
  await user.click(screen.getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Theirs'));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('a record that is not there says so', async () => {
  mockApi({ ...base, 'GET /api/tables/t1/records/r1': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<App />, '/tables/t1/records/r1');
  expect(await screen.findByText("This record doesn't exist or you don't have access to it.")).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to Tractors' })).toHaveAttribute('href', '/tables/t1');
});

test('saving an existing record goes back to the table', async () => {
  mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': { body: { ...record(1, { [NAME_ID]: 'Tractor 1 edited', [YEAR_ID]: 2001 }), version: 2 } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Name'), ' edited');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('heading', { name: /Tractors/ });
  expect(calls('PATCH')).toHaveLength(1);
  expect(JSON.parse(String(calls('PATCH')[0]?.[1]?.body))).toEqual({ version: 1, values: { [NAME_ID]: 'Tractor 1 edited' } });
});

test('opening a record fetches it again instead of showing a cached copy', async () => {
  mockApi({ ...base, 'GET /api/tables/t1/records/r1': { body: { ...record(1, { [NAME_ID]: 'Fresh', [YEAR_ID]: 2001 }), version: 2 } },
    'PATCH /api/tables/t1/records/r1': { body: { ...record(1), version: 3 } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(recordKey('t1', 'r1'), record(1, { [NAME_ID]: 'Cached', [YEAR_ID]: 2001 }));
  renderApp(<App />, '/tables/t1/records/r1', client);
  expect(screen.queryByDisplayValue('Cached')).not.toBeInTheDocument();
  expect(await screen.findByDisplayValue('Fresh')).toBeInTheDocument();
  expect(screen.queryByDisplayValue('Cached')).not.toBeInTheDocument();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Name'), '!');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1));
  expect(JSON.parse(String(calls('PATCH')[0]?.[1]?.body)).version).toBe(2);
});

test('a failed fetch on open shows no form from a cached copy, and Try again loads the fresh record', async () => {
  mockApi({ ...base, 'GET /api/tables/t1/records/r1': { status: 500, body: { error: { code: 'internal', message: 'Server trouble' } } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(recordKey('t1', 'r1'), record(1, { [NAME_ID]: 'Cached', [YEAR_ID]: 2001 }));
  renderApp(<App />, '/tables/t1/records/r1', client);
  expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
  expect(screen.queryByLabelText('Name')).not.toBeInTheDocument();
  expect(screen.queryByDisplayValue('Cached')).not.toBeInTheDocument();
  mockApi({ ...base, 'GET /api/tables/t1/records/r1': { body: { ...record(1, { [NAME_ID]: 'Fresh', [YEAR_ID]: 2001 }), version: 2 } } });
  await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByDisplayValue('Fresh')).toBeInTheDocument();
});

test('moving from one record to another fetches the second even when it is cached', async () => {
  mockApi({ ...base, 'GET /api/tables/t1/records/r2': { body: { ...record(2, { [NAME_ID]: 'Fresh two', [YEAR_ID]: 2002 }), id: 'r2' } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(recordKey('t1', 'r2'), { ...record(2, { [NAME_ID]: 'Cached two', [YEAR_ID]: 2002 }), id: 'r2' });
  let go: (to: string) => void = () => {};
  function Nav() { const navigate = useNavigate(); go = navigate; return null; }
  renderApp(<><App /><Nav /></>, '/tables/t1/records/r1', client);
  expect(await screen.findByDisplayValue('Tractor 1')).toBeInTheDocument();
  act(() => { go('/tables/t1/records/r2'); });
  expect(await screen.findByDisplayValue('Fresh two')).toBeInTheDocument();
  expect(screen.queryByDisplayValue('Cached two')).not.toBeInTheDocument();
  expect(fetchMock.mock.calls.some((c) => String(c[0] instanceof Request ? c[0].url : c[0]).endsWith('/records/r2'))).toBe(true);
});

test('the record form shows lookups and rollups as text and never sends them', async () => {
  const linked = { id: '7', label: 'JD 8245R' };
  mockApi({
    'GET /api/me': { body: owner },
    'GET /api/tables/t2': { body: linkTable }, 'GET /api/tables/t2/forms': { body: [] },
    'GET /api/tables/t2/records/w1': { body: workOrder(1, linked) },
    'GET /api/tables/t2/records': { body: { items: [], nextCursor: null } },
    'PATCH /api/tables/t2/records/w1': { body: { ...workOrder(1, linked), version: 2 } },
  });
  renderApp(<App />, '/tables/t2/records/w1');
  const user = userEvent.setup();
  const title = await screen.findByLabelText('Title');
  const serial = screen.getByLabelText('Serial');
  expect(serial.tagName).toBe('OUTPUT');
  expect(serial).toHaveTextContent('S-1');
  expect(screen.getByLabelText('Parts')).toHaveTextContent('3');
  expect(within(screen.getByRole('group', { name: 'Equipment' })).getByRole('link', { name: 'JD 8245R' })).toHaveAttribute('href', '/tables/t1/records/7');
  await user.type(title, ' fixed');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('heading', { name: /Work Orders/ });
  expect(JSON.parse(String(calls('PATCH')[0]?.[1]?.body))).toEqual({ version: 1, values: { f_title: 'Job 1 fixed' } });
});

test('a new record picks its link by search and sends the id, with no calculated fields', async () => {
  mockApi({
    'GET /api/me': { body: owner },
    'GET /api/tables/t2': { body: linkTable }, 'GET /api/tables/t2/forms': { body: [] },
    'GET /api/tables/t2/records': { body: { items: [], nextCursor: null } },
    'GET /api/tables/t1/records': { body: { items: [machine('7', 'JD 8245R')], nextCursor: null } },
    'POST /api/tables/t2/records': { status: 201, body: workOrder(2, { id: '7', label: 'JD 8245R' }) },
  });
  renderApp(<App />, '/tables/t2/records/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Title'), 'Belt');
  await user.type(screen.getByRole('searchbox', { name: 'Search for Equipment' }), 'jd');
  await user.click(await screen.findByRole('button', { name: 'JD 8245R' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('heading', { name: /Work Orders/ });
  expect(JSON.parse(String(calls('POST')[0]?.[1]?.body))).toEqual({ values: { f_title: 'Belt', f_link: '7' } });
});

describe('a new record started from a parent', () => {
  const prefilled = { ...base, 'GET /api/tables/t2': { body: linkTable }, 'GET /api/tables/t2/forms': { body: [] }, 'GET /api/tables/t1/records/r1': { body: record(1) },
    'POST /api/tables/t2/records': { status: 201, body: workOrder(9, { id: 'r1', label: 'Tractor 1' }) } };

  test('a link that names no link field of the table is ignored', async () => {
    mockApi(prefilled);
    renderApp(<App />, '/tables/t2/records/new?link=f_title&to=r1');
    await screen.findByLabelText('Title');
    expect(within(screen.getByRole('group', { name: 'Equipment' })).queryByRole('link')).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).not.toContain('/api/tables/t1/records/r1');
  });

  test.each([['an unknown link field', 'link=f_nope&to=r1'], ['a to that is not a record id', 'link=f_link&to=..%2F..%2Fapi%2Fme'], ['a to the fetch cannot find', 'link=f_link&to=r404']])('%s leaves the form usable with the link blank', async (_name, query) => {
    mockApi(prefilled);
    renderApp(<App />, `/tables/t2/records/new?${query}`);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Title'), 'Belt');
    expect(within(screen.getByRole('group', { name: 'Equipment' })).queryByRole('link')).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('..'))).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('heading', { name: /Work Orders/ });
    expect(JSON.parse(String(calls('POST')[0]?.[1]?.body))).toEqual({ values: { f_title: 'Belt' } });
  });

  test('a link the reader\'s role makes read-only is not filled from the address: nothing is read, and Save goes to the table', async () => {
    const crew = { design: false, add: true, change: false, delete: false, export: true, readOnly: ['f_link'] };
    mockApi({ ...prefilled, 'GET /api/tables/t2': { body: { ...linkTable, access: crew } } });
    renderApp(<App />, '/tables/t2/records/new?link=f_link&to=r1');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Title'), 'Belt');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('heading', { name: /Work Orders/ });
    expect(JSON.parse(String(calls('POST')[0]?.[1]?.body))).toEqual({ values: { f_title: 'Belt' } });
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).not.toContain('/api/tables/t1/records/r1');
  });

  test('a prefilled link is sent on Save without being touched, and Save goes to the parent', async () => {
    mockApi({ ...prefilled, 'GET /api/apps/app1/tables': { body: [table, linkTable] } });
    renderApp(<App />, '/tables/t2/records/new?link=f_link&to=r1');
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Tractor 1' });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('heading', { name: 'Record' });
    expect(JSON.parse(String(calls('POST')[0]?.[1]?.body))).toEqual({ values: { f_link: 'r1' } });
    expect(await screen.findByLabelText('Name')).toHaveValue('Tractor 1');
  });
});

test('the record form shows formulas as text and never sends them', async () => {
  const saved = order(1, { f_name6: 'JD 8245R', f_last: '2020-01-01', f_due: '2020-06-29', f_overdue: true });
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t6': { body: machines }, 'GET /api/tables/t6/records/o1': { body: saved },
    'GET /api/tables/t6/records': { body: { items: [], nextCursor: null } }, 'GET /api/apps/app1/tables': { body: [orders, machines] },
    'GET /api/tables/t5/records': { body: { items: [], nextCursor: null } },
    'PATCH /api/tables/t6/records/o1': { body: { ...saved, version: 2 } } });
  renderApp(<App />, '/tables/t6/records/o1');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Name');
  const due = screen.getByLabelText('Service due');
  expect([due.tagName, due.textContent]).toEqual(['OUTPUT', '2020-06-29']);
  expect(screen.getByLabelText('Overdue')).toHaveTextContent('Yes');
  await user.type(name, ' 2');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1));
  expect(JSON.parse(String(calls('PATCH')[0]?.[1]?.body))).toEqual({ version: 1, values: { f_name6: 'JD 8245R 2' } });
});

test('a new record with a formula sends no formula value', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t6': { body: machines }, 'GET /api/apps/app1/tables': { body: [orders, machines] },
    'GET /api/tables/t6/records': { body: { items: [], nextCursor: null } },
    'POST /api/tables/t6/records': { status: 201, body: order(2, { f_name6: 'Kubota' }) } });
  renderApp(<App />, '/tables/t6/records/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Name'), 'Kubota');
  expect(screen.queryByLabelText('Service due')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(calls('POST')).toHaveLength(1));
  expect(JSON.parse(String(calls('POST')[0]?.[1]?.body))).toEqual({ values: { f_name6: 'Kubota' } });
});

const BUSY = 'Someone else is changing this app. Try again.';

test('a busy answer keeps the form editable, says Not saved, and Try again sends it again', async () => {
  mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': { status: 503, body: { error: { code: 'busy', message: BUSY } } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Name');
  await user.type(name, ' edited');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(`Not saved. ${BUSY}`);
  expect(name).toBeEnabled();
  expect(name).toHaveValue('Tractor 1 edited');
  expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
  mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': { body: { ...record(1, { [NAME_ID]: 'Tractor 1 edited', [YEAR_ID]: 2001 }), version: 2 } } });
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByRole('heading', { name: /Tractors/ });
  expect(calls('PATCH').map((c) => JSON.parse(String(c[1]?.body)))).toEqual([
    { version: 1, values: { [NAME_ID]: 'Tractor 1 edited' } }, { version: 1, values: { [NAME_ID]: 'Tractor 1 edited' } }]);
});

test('Save is held while the save is out, keeping focus, and a second press sends nothing', async () => {
  const gate = mockApiHolding({ ...base, 'PATCH /api/tables/t1/records/r1': { body: { ...record(1), version: 2 } } }, 'PATCH /api/tables/t1/records/r1');
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Name'), ' edited');
  const save = screen.getByRole('button', { name: 'Save' });
  await user.click(save);
  await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1));
  await vi.waitFor(() => expect(save).toHaveAttribute('aria-disabled', 'true'));
  expect(save).toBeEnabled();
  expect(save).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(calls('PATCH')).toHaveLength(1);
  gate.release();
  expect(await screen.findByRole('button', { name: 'Rename table Tractors' })).toBeInTheDocument();
});

test('a version conflict locks the form until Reload', async () => {
  mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': { status: 409, body: { error: { code: 'conflict', message: CONFLICT } } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Name');
  await user.type(name, ' edited');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText(CONFLICT_SHOWN);
  expect(name).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(screen.getByLabelText('Name')).toBeEnabled());
});

test('a save refused the same way twice offers Reload with the message', async () => {
  const FORBIDDEN = "You don't have access to this app";
  mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': { status: 403, body: { error: { code: 'forbidden', message: FORBIDDEN } } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Name'), ' edited');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(FORBIDDEN);
  expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('button', { name: 'Reload' })).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(FORBIDDEN);
});

test('a refusal is counted again from the start after a field is changed', async () => {
  const FORBIDDEN = "You don't have access to this app";
  mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': { status: 403, body: { error: { code: 'forbidden', message: FORBIDDEN } } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Name');
  await user.type(name, ' edited');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('alert');
  await user.type(name, '!');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(2));
  await screen.findByRole('alert');
  expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
});

test('a field message for a field the page shows sits under it; one for a field gone from the table offers the reload that keeps what was typed', async () => {
  mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { [YEAR_ID]: 'Enter a number', f_gone: 'Unknown field' } } } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  const year = await screen.findByLabelText('Year');
  await user.clear(year);
  await user.type(year, 'abc');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(RECORD_FIELDS_CHANGED);
  expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
  expect(year).toHaveAccessibleDescription('Enter a number');
  expect(year).toBeEnabled();
});

test('on a new record a save refused the same way twice offers Reload the form, which fetches the table again and keeps what was typed', async () => {
  const FORBIDDEN = "You don't have access to this app";
  mockApi({ ...base, 'POST /api/tables/t1/records': { status: 403, body: { error: { code: 'forbidden', message: FORBIDDEN } } } });
  renderApp(<App />, '/tables/t1/records/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Name'), 'Baler');
  await user.type(screen.getByLabelText('Year'), '2012');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(FORBIDDEN);
  expect(screen.queryByRole('button', { name: /Reload/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const reload = await screen.findByRole('button', { name: 'Reload the form' });
  const tableFetches = () => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/tables/t1') && c[1]?.method === 'GET').length;
  const before = tableFetches();
  await user.click(reload);
  await vi.waitFor(() => expect(tableFetches()).toBe(before + 1));
  await vi.waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  expect(screen.getByLabelText('Name')).toHaveValue('Baler');
  expect(screen.getByLabelText('Year')).toHaveValue('2012');
});

test('Reload after a refusal seen twice fetches the record and table again and keeps what was typed', async () => {
  const FORBIDDEN = "You don't have access to this app";
  mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': { status: 403, body: { error: { code: 'forbidden', message: FORBIDDEN } } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Name');
  await user.type(name, ' edited');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('alert');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const reload = await screen.findByRole('button', { name: 'Reload' });
  const gets = (path: string) => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith(path) && c[1]?.method === 'GET').length;
  const [tableBefore, recordBefore] = [gets('/api/tables/t1'), gets('/api/tables/t1/records/r1')];
  mockApi({ ...base, 'GET /api/tables/t1/records/r1': { body: { ...record(1, { [NAME_ID]: 'Tractor 1', [YEAR_ID]: 2005 }), version: 2 } },
    'PATCH /api/tables/t1/records/r1': { body: { ...record(1, { [NAME_ID]: 'Tractor 1 edited', [YEAR_ID]: 2005 }), version: 3 } } });
  await user.click(reload);
  await vi.waitFor(() => expect(screen.getByLabelText('Year')).toHaveValue('2005'));
  expect(gets('/api/tables/t1')).toBe(tableBefore + 1);
  expect(gets('/api/tables/t1/records/r1')).toBe(recordBefore + 1);
  expect(screen.getByLabelText('Name')).toHaveValue('Tractor 1 edited');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('heading', { name: /Tractors/ });
  expect(JSON.parse(String(calls('PATCH').at(-1)?.[1]?.body))).toEqual({ version: 2, values: { [NAME_ID]: 'Tractor 1 edited' } });
});

test('Reload after a refusal seen twice shows the not-found page when the record is gone', async () => {
  const FORBIDDEN = "You don't have access to this app";
  mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': { status: 403, body: { error: { code: 'forbidden', message: FORBIDDEN } } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Name'), ' edited');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('alert');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const reload = await screen.findByRole('button', { name: 'Reload' });
  mockApi({ ...base, 'GET /api/tables/t1/records/r1': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  await user.click(reload);
  expect(await screen.findByText("This record doesn't exist or you don't have access to it.")).toBeInTheDocument();
});

test('Reload after a version conflict replaces what was typed with the saved record', async () => {
  mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': { status: 409, body: { error: { code: 'conflict', message: CONFLICT } } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Name');
  await user.type(name, ' edited');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(CONFLICT_SHOWN);
  mockApi({ ...base, 'GET /api/tables/t1/records/r1': { body: { ...record(1, { [NAME_ID]: 'Theirs', [YEAR_ID]: 2001 }), version: 2 } } });
  await user.click(screen.getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Theirs'));
  expect(screen.getByLabelText('Name')).toBeEnabled();
});

test('on a new record a version conflict offers Reload the form, which keeps what was typed and frees the form', async () => {
  mockApi({ ...base, 'POST /api/tables/t1/records': { status: 409, body: { error: { code: 'conflict', message: CONFLICT } } } });
  renderApp(<App />, '/tables/t1/records/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Name'), 'Baler');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  const reload = await within(alert).findByRole('button', { name: 'Reload the form' });
  // A new entry has no saved record to conflict with: what changed is the table it was drawn from, offered as a changed form.
  expect(alert).toHaveTextContent(FORM_CHANGED);
  expect(screen.getByLabelText('Name')).toBeEnabled();
  await user.click(reload);
  await vi.waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  expect(screen.getByLabelText('Name')).toBeEnabled();
  expect(screen.getByLabelText('Name')).toHaveValue('Baler');
});

test('the new-record page is the default form: every field it can take, Save and add another opens a fresh entry', async () => {
  mockApi({ ...base, 'POST /api/tables/t1/records': { status: 201, body: record(7, { [NAME_ID]: 'Baler', [YEAR_ID]: 2012 }) } });
  renderApp(<App />, '/tables/t1/records/new');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { level: 1, name: 'All fields' })).toBeInTheDocument();
  expect(screen.getByText('Tractors', { selector: '.form-table' })).toBeInTheDocument();
  expect(screen.getByLabelText('Year')).toHaveAttribute('inputmode', 'decimal');
  await user.type(screen.getByLabelText('Name'), 'Baler');
  await user.type(screen.getByLabelText('Year'), '2012');
  await user.click(screen.getByRole('button', { name: 'Save and add another' }));
  expect(await screen.findByText('Saved Baler')).toBeInTheDocument();
  expect(screen.getByLabelText('Name')).toHaveValue('');
  await vi.waitFor(() => expect(screen.getByLabelText('Name')).toHaveFocus());
  expect(JSON.parse(String(calls('POST')[0]?.[1]?.body))).toEqual({ values: { [NAME_ID]: 'Baler', [YEAR_ID]: '2012' } });
});

test('the new-record page links back to the table', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t1/records/new');
  expect(await screen.findByRole('link', { name: 'Back to Tractors' })).toHaveAttribute('href', '/tables/t1');
});

describe('a table with nothing to fill in', () => {
  const onlyFormula: TableDef = { ...table, fields: [formula('f_one', 't1', 'One', { k: 'num', v: '1' }, 'number', '1', 0)] };
  test.each([
    ['no fields', { ...table, fields: [] }, 'This table has no fields yet. Add a field on the table page first.'],
    ['only calculated fields', onlyFormula, 'This table has no fields to fill in yet. Add a field on the table page first.'],
  ])('with %s says so and offers no Save', async (_name, def, text) => {
    mockApi({ ...base, 'GET /api/tables/t1': { body: def } });
    renderApp(<App />, '/tables/t1/records/new');
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to Tractors' })).toHaveAttribute('href', '/tables/t1');
    expect(screen.queryByRole('button', { name: /Save/ })).not.toBeInTheDocument();
    expect(calls('POST')).toHaveLength(0);
  });
});

test('a required choice left unpressed shows the store\'s message under its buttons and focuses the first', async () => {
  const status = { ...field('f_status', 't1', 'Status', 'choice', null, 2), required: true, options: ['Active', 'Sold'] };
  const def: TableDef = { ...table, fields: [...table.fields, status] };
  mockApi({ ...base, 'GET /api/tables/t1': { body: def }, 'POST /api/tables/t1/records': { status: 422,
    body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { f_status: 'This field is required' } } } } });
  renderApp(<App />, '/tables/t1/records/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Name'), 'Baler');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const group = screen.getByRole('group', { name: 'Status' });
  await vi.waitFor(() => expect(group).toHaveAccessibleDescription(/This field is required/));
  await vi.waitFor(() => expect(within(group).getByRole('button', { name: 'Active' })).toHaveFocus());
  expect(screen.getByLabelText('Name')).toHaveValue('Baler');
  expect(JSON.parse(String(calls('POST')[0]?.[1]?.body))).toEqual({ values: { [NAME_ID]: 'Baler' } });
});

test('a field deleted from the table while the page is open is a changed form: Reload the form keeps what was typed', async () => {
  const notes = field('f_notes', 't1', 'Notes', 'text', null, 2);
  // The record store's answer to a value for a field the table no longer has (server/src/records/validate.ts).
  const unknown = { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { f_notes: 'Unknown field' } } } };
  mockApi({ ...base, 'GET /api/tables/t1': { body: { ...table, fields: [...table.fields, notes] } }, 'POST /api/tables/t1/records': unknown });
  renderApp(<App />, '/tables/t1/records/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Name'), 'Baler');
  await user.type(screen.getByLabelText('Notes'), 'Worn belt');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(FORM_CHANGED);
  expect(screen.getByLabelText('Notes')).not.toHaveAccessibleDescription(/Unknown field/);
  mockApi({ ...base, 'POST /api/tables/t1/records': { status: 201, body: record(7, { [NAME_ID]: 'Baler', [YEAR_ID]: null }) } });
  await user.click(within(alert).getByRole('button', { name: 'Reload the form' }));
  await vi.waitFor(() => expect(screen.queryByLabelText('Notes')).not.toBeInTheDocument());
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Name')).toHaveValue('Baler');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('heading', { name: /Tractors/ });
  expect(JSON.parse(String(calls('POST').at(-1)?.[1]?.body))).toEqual({ values: { [NAME_ID]: 'Baler' } });
});

test('a new record started from a parent keeps its link through Save and add another, and Save goes to the parent', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/tables': { body: [table, linkTable] }, 'GET /api/tables/t2': { body: linkTable }, 'GET /api/tables/t2/forms': { body: [] },
    'GET /api/tables/t2/records': { body: { items: [], nextCursor: null } },
    'POST /api/tables/t2/records': { status: 201, body: workOrder(9, { id: 'r1', label: 'Tractor 1' }) } });
  renderApp(<App />, '/tables/t2/records/new?link=f_link&to=r1');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Title'), 'Belt');
  await user.click(screen.getByRole('button', { name: 'Save and add another' }));
  expect(await screen.findByText('Saved Job 9')).toBeInTheDocument();
  expect(screen.getByLabelText('Title')).toHaveValue('');
  expect(within(screen.getByRole('group', { name: 'Equipment' })).getByRole('link', { name: 'Tractor 1' })).toBeInTheDocument();
  await user.type(screen.getByLabelText('Title'), 'Chain');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('heading', { name: 'Record' });
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(calls('POST').map((c) => JSON.parse(String(c[1]?.body)))).toEqual([
    { values: { f_title: 'Belt', f_link: 'r1' } }, { values: { f_title: 'Chain', f_link: 'r1' } }]);
});

test('from the grid\'s New record, the back button asks first with typed values, and Save goes back to the table unasked', async () => {
  mockApi({ ...base, 'POST /api/tables/t1/records': { status: 201, body: record(7, { [NAME_ID]: 'Baler', [YEAR_ID]: null }) } });
  let go: (to: number) => void = () => {};
  function Nav() { const navigate = useNavigate(); go = navigate; return null; }
  renderApp(<><App /><Nav /></>, '/tables/t1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'New record' }));
  await user.type(await screen.findByLabelText('Name'), 'Baler');
  act(() => { go(-1); });
  const ask = await screen.findByRole('alertdialog', { name: LEAVE_QUESTION });
  await user.click(within(ask).getByRole('button', { name: 'Stay' }));
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Name')).toHaveValue('Baler');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('heading', { name: /Tractors/ });
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(calls('POST')).toHaveLength(1);
});

describe('the record page asks before leaving, holds during a save, and brings a failure to the person', () => {
  test('leaving with typed values asks first: Stay keeps them, Leave goes', async () => {
    mockApi(base);
    renderApp(<App />, '/tables/t1/records/r1');
    const user = userEvent.setup();
    const name = await screen.findByLabelText('Name');
    await user.type(name, ' edited');
    await user.click(screen.getByRole('link', { name: 'Back to Tractors' }));
    const ask = screen.getByRole('alertdialog', { name: LEAVE_QUESTION });
    await user.click(within(ask).getByRole('button', { name: 'Stay' }));
    expect(name).toHaveValue('Tractor 1 edited');
    await user.click(screen.getByRole('link', { name: 'Back to Tractors' }));
    await user.click(within(screen.getByRole('alertdialog', { name: LEAVE_QUESTION })).getByRole('button', { name: 'Leave' }));
    await screen.findByRole('heading', { name: /Tractors/ });
  });

  test('Delete goes to the table without asking, typed values and all', async () => {
    mockApi({ ...base, 'DELETE /api/tables/t1/records/r1': { status: 204 } });
    renderApp(<App />, '/tables/t1/records/r1');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Name'), ' edited');
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await screen.findByRole('heading', { name: /Tractors/ });
    expect(screen.queryByRole('alertdialog', { name: LEAVE_QUESTION })).not.toBeInTheDocument();
  });

  test('a save that went through goes to the table without asking', async () => {
    mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': { body: { ...record(1, { [NAME_ID]: 'Tractor 1 edited', [YEAR_ID]: 2001 }), version: 2 } } });
    renderApp(<App />, '/tables/t1/records/r1');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Name'), ' edited');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('heading', { name: /Tractors/ });
    expect(screen.queryByRole('alertdialog', { name: LEAVE_QUESTION })).not.toBeInTheDocument();
  });

  test('while a save is out the inputs keep what was sent and take no typing', async () => {
    const gate = { release: () => {} };
    fetchMock.mockResponse(async (req) => {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/api/me') return JSON.stringify(owner);
      if (url.pathname === '/api/tables/t1') return JSON.stringify(table);
      if (url.pathname === '/api/tables/t1/records/r1' && req.method === 'GET') return JSON.stringify(record(1));
      if (url.pathname === '/api/apps/app1/tables') return JSON.stringify([table]);
      if (req.method === 'PATCH') {
        await new Promise<void>((resolve) => { gate.release = resolve; });
        return { status: 503, body: JSON.stringify({ error: { code: 'busy', message: BUSY } }) };
      }
      return { status: 404, body: '{}' };
    });
    renderApp(<App />, '/tables/t1/records/r1');
    const user = userEvent.setup();
    const name = await screen.findByLabelText('Name');
    await user.type(name, ' edited');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'true'));
    expect(name).toHaveAttribute('readonly');
    await user.type(name, 'X');
    expect(name).toHaveValue('Tractor 1 edited');
    gate.release();
    expect(await screen.findByRole('alert')).toHaveTextContent(`Not saved. ${BUSY}`);
    expect(name).not.toHaveAttribute('readonly');
    expect(name).toHaveValue('Tractor 1 edited');
  });

  test('a busy answer\'s alert sits right above Save and Delete, and has focus', async () => {
    mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': { status: 503, body: { error: { code: 'busy', message: BUSY } } } });
    renderApp(<App />, '/tables/t1/records/r1');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Name'), ' edited');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    await vi.waitFor(() => expect(alert).toHaveFocus());
    expect(alert.nextElementSibling).toContainElement(screen.getByRole('button', { name: 'Save' }));
    expect(alert.compareDocumentPosition(screen.getByLabelText('Year')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  test('a field deleted under the page offers Reload, which keeps what was typed, and the next Save goes through', async () => {
    const notes = { id: 'f_notes', tableId: 't1', name: 'Notes', type: 'text' as const, required: false, position: 2, options: null, config: null };
    const withNotes = { ...table, fields: [...table.fields, notes] };
    mockApi({ ...base, 'GET /api/tables/t1': { body: withNotes }, 'PATCH /api/tables/t1/records/r1': { status: 422, body: { error: {
      code: 'invalid', message: 'Some fields need attention', fields: { f_notes: 'Unknown field' } } } } });
    renderApp(<App />, '/tables/t1/records/r1');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Name'), ' edited');
    await user.type(screen.getByLabelText('Notes'), 'Gone soon');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(RECORD_FIELDS_CHANGED);
    mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': { body: { ...record(1, { [NAME_ID]: 'Tractor 1 edited', [YEAR_ID]: 2001 }), version: 2 } } });
    await user.click(within(alert).getByRole('button', { name: 'Reload' }));
    await vi.waitFor(() => expect(screen.queryByLabelText('Notes')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Name')).toHaveValue('Tractor 1 edited');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('heading', { name: /Tractors/ });
    expect(JSON.parse(String(calls('PATCH').at(-1)?.[1]?.body))).toEqual({ version: 1, values: { [NAME_ID]: 'Tractor 1 edited' } });
  });

  test('a record id from the address stays one segment of the request path, and is not found', async () => {
    mockApi(base);
    renderApp(<App />, '/tables/t1/records/..%2F..%2Fme');
    expect(await screen.findByText("This record doesn't exist or you don't have access to it.")).toBeInTheDocument();
    const asked = fetchMock.mock.calls.map((c) => new URL(String(c[0]), 'http://localhost').pathname);
    expect(asked).toContain('/api/tables/t1/records/..%2F..%2Fme');
    expect(asked.filter((p) => p === '/api/me')).toHaveLength(1);
  });
});

test('after Reload removes a focused alert on the record page, focus goes to the page heading, not the top of the page', async () => {
  const conflict = { status: 409, body: { error: { code: 'conflict', message: CONFLICT } } };
  mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': conflict });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Name'), ' edited');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  await vi.waitFor(() => expect(alert).toHaveFocus());
  mockApi({ ...base, 'GET /api/tables/t1/records/r1': { body: { ...record(1, { [NAME_ID]: 'Theirs', [YEAR_ID]: 2001 }), version: 2 } } });
  await user.click(within(alert).getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Theirs'));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Record' })).toHaveFocus());
});

test('after a Reload that keeps what was typed removes a focused alert, focus goes to the page heading', async () => {
  mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { f_gone: 'Unknown field' } } } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Name'), ' edited');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  await vi.waitFor(() => expect(alert).toHaveFocus());
  await user.click(within(alert).getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Record' })).toHaveFocus());
  expect(screen.getByLabelText('Name')).toHaveValue('Tractor 1 edited');
});

const jobBase = {
  'GET /api/me': { body: owner },
  'GET /api/apps/app1/tables': { body: [jobs] },
  'GET /api/tables/t8': { body: jobs },
  'GET /api/tables/t8/records': { body: { items: [job(1, [fileValue(1)])], nextCursor: null } },
  'GET /api/tables/t8/forms': { body: [{ id: 'default', tableId: 't8', name: 'All fields' }] },
  'GET /api/tables/t8/records/j1': { body: job(1, [fileValue(1)]) },
};

test('a record page shows its files; two photos and a PDF are added, and Save sends every id once the uploads are done', async () => {
  mockApi({ ...jobBase, 'PATCH /api/tables/t8/records/j1': { body: { ...job(1, [fileValue(1), fileValue(2), fileValue(3), fileValue(4)]), version: 2 } } });
  renderApp(<App />, '/tables/t8/records/j1');
  const user = userEvent.setup();
  const photos = await screen.findByRole('group', { name: 'Photos' });
  expect(within(photos).getByRole('link', { name: 'Open photo1.jpg' })).toHaveAttribute('href', '/api/files/file1');
  await user.upload(screen.getByLabelText('Add files to Photos'), [picked('left.jpg'), picked('right.jpg'), picked('invoice.pdf', 'application/pdf')]);
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  expect(sends[0]!.path).toBe('/api/tables/t8/fields/f_photos/files');
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  expect(screen.getByText('Wait for the uploads to finish')).toBeInTheDocument();
  sends[0]!.finish(fileValue(2, { name: 'left.jpg' }));
  sends[1]!.finish(fileValue(3, { name: 'right.jpg' }));
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  sends[2]!.finish(fileValue(4, { name: 'invoice.pdf', contentType: 'application/pdf', hasThumb: false }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
  expect(within(photos).getByRole('link', { name: 'Open invoice.pdf' })).toHaveTextContent('PDF');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('heading', { name: /Jobs/ });
  expect(calls('PATCH').map((c) => JSON.parse(String(c[1]?.body)))).toEqual([{ version: 1, values: { f_photos: ['file1', 'file2', 'file3', 'file4'] } }]);
});

test('removing a file and saving sends the ids that are left; a file the server no longer has is said under the field and nothing added is lost', async () => {
  mockApi({ ...jobBase, 'GET /api/tables/t8/records/j1': { body: job(1, [fileValue(1), fileValue(2)]) },
    'PATCH /api/tables/t8/records/j1': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
      fields: { f_photos: 'That file is no longer available. Add it again.' } } } } });
  renderApp(<App />, '/tables/t8/records/j1');
  const user = userEvent.setup();
  const photos = await screen.findByRole('group', { name: 'Photos' });
  await user.click(within(photos).getByRole('button', { name: 'Remove photo1.jpg' }));
  await user.upload(screen.getByLabelText('Add files to Photos'), picked('late.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  sends[0]!.finish(fileValue(3, { name: 'late.jpg' }));
  await within(photos).findByRole('link', { name: 'Open late.jpg' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(photos).toHaveAccessibleDescription('That file is no longer available. Add it again.'));
  expect(calls('PATCH').map((c) => JSON.parse(String(c[1]?.body)))).toEqual([{ version: 1, values: { f_photos: ['file2', 'file3'] } }]);
  expect(within(photos).getAllByRole('link').map((a) => a.getAttribute('aria-label'))).toEqual(['Open photo2.jpg', 'Open late.jpg']);
  // Leaving now would lose the file that was added, so it is asked about.
  const closing = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(closing);
  expect(closing.defaultPrevented).toBe(true);
});

test('Enter in the record page\'s text box while a file uploads saves nothing; the status line, there and empty from the start, says why', async () => {
  mockApi({ ...jobBase, 'PATCH /api/tables/t8/records/j1': { body: { ...job(1, [fileValue(1), fileValue(2)]), version: 2 } } });
  renderApp(<App />, '/tables/t8/records/j1');
  const user = userEvent.setup();
  await screen.findByRole('group', { name: 'Photos' });
  const hold = document.querySelector('.uploads-hold')!;
  expect(hold).toHaveAttribute('role', 'status');
  expect(hold).toBeEmptyDOMElement();
  await user.upload(screen.getByLabelText('Add files to Photos'), picked('left.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  expect(hold).toHaveTextContent('Wait for the uploads to finish');
  await user.type(screen.getByLabelText('Title'), '{Enter}');
  expect(calls('PATCH')).toHaveLength(0);
  sends[0]!.finish(fileValue(2, { name: 'left.jpg' }));
  await vi.waitFor(() => expect(hold).toBeEmptyDOMElement());
  await user.type(screen.getByLabelText('Title'), '{Enter}');
  await screen.findByRole('heading', { name: /Jobs/ });
  expect(calls('PATCH').map((c) => JSON.parse(String(c[1]?.body)))).toEqual([{ version: 1, values: { f_photos: ['file1', 'file2'] } }]);
});

test('a record page whose table has no attachment field never shows the status line\'s text', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t1/records/r1');
  await screen.findByLabelText('Name');
  expect(document.querySelector('.uploads-hold')).toBeEmptyDOMElement();
});

/** Whether closing the tab now would be asked about. */
function leavingAsks(): boolean {
  const closing = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(closing);
  return closing.defaultPrevented;
}
const photoNames = () => within(screen.getByRole('group', { name: 'Photos' })).queryAllByRole('link').map((a) => a.getAttribute('aria-label'));

test('uploads finishing together on the record page all land, in the order they were picked', async () => {
  mockApi(jobBase);
  renderApp(<App />, '/tables/t8/records/j1');
  const user = userEvent.setup();
  await screen.findByRole('group', { name: 'Photos' });
  await user.upload(screen.getByLabelText('Add files to Photos'), [picked('a.jpg'), picked('b.jpg'), picked('c.jpg')]);
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  sends[1]!.finish(fileValue(3, { name: 'b.jpg' }));
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  act(() => {
    sends[2]!.finish(fileValue(4, { name: 'c.jpg' }));
    sends[0]!.finish(fileValue(2, { name: 'a.jpg' }));
  });
  await vi.waitFor(() => expect(photoNames()).toHaveLength(4));
  expect(photoNames()).toEqual(['Open photo1.jpg', 'Open a.jpg', 'Open b.jpg', 'Open c.jpg']);
});

test('on the record page, leaving asks while a file uploads and after it failed, with every value as saved', async () => {
  mockApi(jobBase);
  renderApp(<App />, '/tables/t8/records/j1');
  const user = userEvent.setup();
  await screen.findByRole('group', { name: 'Photos' });
  expect(leavingAsks()).toBe(false);
  await user.upload(screen.getByLabelText('Add files to Photos'), picked('left.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  await vi.waitFor(() => expect(leavingAsks()).toBe(true));
  sends[0]!.fail(new ApiFailure('busy', 'Too many uploads at once. Try again in a moment.', undefined, 503));
  await screen.findByText(/Not uploaded/);
  expect(leavingAsks()).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Remove left.jpg' }));
  await vi.waitFor(() => expect(leavingAsks()).toBe(false));
});

test('the record page\'s form submitted while a file uploads sends nothing', async () => {
  mockApi({ ...jobBase, 'PATCH /api/tables/t8/records/j1': { body: { ...job(1, [fileValue(1), fileValue(2)]), version: 2 } } });
  renderApp(<App />, '/tables/t8/records/j1');
  const user = userEvent.setup();
  await screen.findByRole('group', { name: 'Photos' });
  await user.upload(screen.getByLabelText('Add files to Photos'), picked('left.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  fireEvent.submit(document.querySelector('.record-form')!);
  expect(calls('PATCH')).toHaveLength(0);
  sends[0]!.finish(fileValue(2, { name: 'left.jpg' }));
  await within(screen.getByRole('group', { name: 'Photos' })).findByRole('link', { name: 'Open left.jpg' });
  fireEvent.submit(document.querySelector('.record-form')!);
  await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1));
  expect(JSON.parse(String(calls('PATCH')[0]![1]?.body))).toEqual({ version: 1, values: { f_photos: ['file1', 'file2'] } });
});

describe('a record under a role', () => {
  const CREW = { design: false, add: false, change: true, delete: false, export: true, readOnly: [YEAR_ID] };
  const crewBase = { ...base, 'GET /api/tables/t1': { body: { ...table, access: CREW } }, 'GET /api/apps/app1/tables': { body: [{ ...table, access: CREW }] } };

  test('a record under a role: a read-only field is shown and not typed in, and there is no Delete', async () => {
    mockApi(crewBase);
    renderApp(<App />, '/tables/t1/records/r1');
    expect(await screen.findByLabelText('Name')).toHaveValue('Tractor 1');
    const year = screen.getByLabelText('Year');
    expect([year.tagName, year.textContent]).toEqual(['OUTPUT', '2001']);
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  test('a change that would put the record out of its writer\'s sight is refused in the role\'s words, and what was typed stays', async () => {
    mockApi({ ...crewBase, 'GET /api/tables/t1/records/r1': { body: record(1) },
      'PATCH /api/tables/t1/records/r1': { status: 422, body: { error: { code: 'invalid', message: ROLE_MESSAGES.outOfSight } } } });
    renderApp(<App />, '/tables/t1/records/r1');
    const user = userEvent.setup();
    const name = await screen.findByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Someone else\'s');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(ROLE_MESSAGES.outOfSight);
    expect(screen.getByLabelText('Name')).toHaveValue('Someone else\'s');
  });

  test('a save sends only the fields the role may change', async () => {
    mockApi({ ...crewBase, 'PATCH /api/tables/t1/records/r1': { body: { ...record(1, { [NAME_ID]: 'Tractor one', [YEAR_ID]: 2001 }), version: 2 } } });
    renderApp(<App />, '/tables/t1/records/r1');
    const user = userEvent.setup();
    const name = await screen.findByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Tractor one');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1));
    expect(JSON.parse(String(calls('PATCH')[0]?.[1]?.body))).toEqual({ version: 1, values: { [NAME_ID]: 'Tractor one' } });
  });

  test('a role that may only view: every field is shown, nothing can be saved, and the page says why', async () => {
    mockApi({ ...crewBase, 'GET /api/tables/t1': { body: { ...table, access: { ...CREW, change: false, readOnly: [] } } } });
    renderApp(<App />, '/tables/t1/records/r1');
    expect(await screen.findByText('Your role can view this record but not change it.')).toBeInTheDocument();
    expect(screen.getByLabelText('Name').tagName).toBe('OUTPUT');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    // Nothing is left of the buttons' line.
    expect(document.querySelector('.record-form .actions')).toBeNull();
  });

  test('with the right to change but every field read-only, there is nothing to save and the page says so', async () => {
    mockApi({ ...crewBase, 'GET /api/tables/t1': { body: { ...table, access: { ...CREW, readOnly: [NAME_ID, YEAR_ID] } } } });
    renderApp(<App />, '/tables/t1/records/r1');
    expect(await screen.findByText('Your role can view this record but not change it.')).toBeInTheDocument();
    expect(screen.getByLabelText('Name').tagName).toBe('OUTPUT');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(document.querySelector('.record-form .actions')).toBeNull();
  });

  test('with the right to delete but not to change, Delete is there and Save is not', async () => {
    mockApi({ ...crewBase, 'GET /api/tables/t1': { body: { ...table, access: { ...CREW, change: false, delete: true } } } });
    renderApp(<App />, '/tables/t1/records/r1');
    expect(await screen.findByRole('button', { name: 'Delete' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  test('a save the role no longer allows says so and keeps what was typed; after the second refusal Reload reads the rights again', async () => {
    const refused = { status: 403, body: { error: { code: 'forbidden', message: "Your role can't change records in this table." } } };
    mockApi({ ...crewBase, 'PATCH /api/tables/t1/records/r1': refused });
    renderApp(<App />, '/tables/t1/records/r1');
    const user = userEvent.setup();
    const name = await screen.findByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Tractor one');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Your role can't change records in this table.");
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(name).toHaveValue('Tractor one');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('button', { name: 'Reload' });
    expect(screen.getByLabelText('Name')).toHaveValue('Tractor one');
    // The reload brings the table as the role now has it: view only, showing the record as it is saved.
    mockApi({ ...crewBase, 'GET /api/tables/t1': { body: { ...table, access: { ...CREW, change: false, readOnly: [] } } } });
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    expect(await screen.findByText('Your role can view this record but not change it.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.getByLabelText('Name')).toHaveTextContent('Tractor 1');
  });

  test('the page for a new record without the right to add says so and sends nothing', async () => {
    mockApi(crewBase);
    renderApp(<App />, '/tables/t1/records/new');
    expect(await screen.findByText("Your role can't add records to this table.")).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to Tractors' })).toHaveAttribute('href', '/tables/t1');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(fetchMock.mock.calls.map((c) => `${c[1]?.method ?? 'GET'} ${String(c[0])}`).filter((call) => call.includes(' /api/tables/'))).toEqual(['GET /api/tables/t1']);
  });

  test('a new record leaves out the fields the role makes read-only', async () => {
    mockApi({ ...crewBase, 'GET /api/tables/t1': { body: { ...table, access: { ...CREW, add: true } } },
      'POST /api/tables/t1/records': { status: 201, body: record(2, { [NAME_ID]: 'Baler' }) } });
    renderApp(<App />, '/tables/t1/records/new');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Name'), 'Baler');
    expect(screen.queryByLabelText('Year')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(calls('POST')).toHaveLength(1));
    expect(JSON.parse(String(calls('POST')[0]?.[1]?.body))).toEqual({ values: { [NAME_ID]: 'Baler' } });
  });

  test('a field made required after the role made it read-only is left out of a new record, and Save does not ask it', async () => {
    // The server still reads `required: true` for the field; the web never asks Required of a field in `access.readOnly`.
    const yearRequired = { ...table, fields: table.fields.map((f) => (f.id === YEAR_ID ? { ...f, required: true } : f)), access: { ...CREW, add: true } };
    mockApi({ ...crewBase, 'GET /api/tables/t1': { body: yearRequired },
      'POST /api/tables/t1/records': { status: 201, body: record(2, { [NAME_ID]: 'Baler' }) } });
    renderApp(<App />, '/tables/t1/records/new');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Name'), 'Baler');
    expect([screen.queryByLabelText('Year'), screen.queryByText('Required')]).toEqual([null, null]);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(calls('POST')).toHaveLength(1));
    expect(JSON.parse(String(calls('POST')[0]?.[1]?.body))).toEqual({ values: { [NAME_ID]: 'Baler' } });
  });

  test('a table with no fields tells a role holder so, without sending him to the table page', async () => {
    const empty = { ...table, fields: [], access: { ...CREW, add: true, readOnly: [] } };
    mockApi({ ...crewBase, 'GET /api/tables/t1': { body: empty } });
    const first = renderApp(<App />, '/tables/t1/records/new');
    expect(await screen.findByText('This table has no fields yet.')).toBeInTheDocument();
    first.unmount();
    mockApi({ ...crewBase, 'GET /api/tables/t1': { body: { ...table, access: { ...CREW, add: true, readOnly: [NAME_ID, YEAR_ID] } } } });
    const second = renderApp(<App />, '/tables/t1/records/new');
    expect(await screen.findByText('Your role lets you fill in nothing on this form.')).toBeInTheDocument();
    second.unmount();
    mockApi({ ...crewBase, 'GET /api/tables/t1': { body: empty } });
    renderApp(<App />, '/tables/t1/records/r1');
    expect(await screen.findByText('This table has no fields yet.')).toBeInTheDocument();
    expect(screen.queryByText(/Add a field/)).toBeNull();
  });

  test('a read-only attachment field still opens each of its files, and nothing can be added or removed', async () => {
    const access = { ...CREW, readOnly: ['f_photos'] };
    mockApi({ ...jobBase, 'GET /api/tables/t8': { body: { ...jobs, access } }, 'GET /api/apps/app1/tables': { body: [{ ...jobs, access }] },
      'GET /api/tables/t8/records/j1': { body: job(1, [fileValue(1), fileValue(2, { name: 'left.jpg' })]) } });
    renderApp(<App />, '/tables/t8/records/j1');
    const photos = await screen.findByRole('group', { name: 'Photos' });
    expect(within(photos).getByRole('link', { name: 'Open photo1.jpg' })).toHaveAttribute('href', '/api/files/file1');
    expect(within(photos).getByRole('link', { name: 'Open left.jpg' })).toHaveAttribute('href', '/api/files/file2');
    expect(within(photos).queryAllByRole('button')).toEqual([]);
    expect(screen.getByLabelText('Title')).toHaveValue('Job 1');
  });
});

test('a record with two person fields says once that the people could not be read', async () => {
  const twoPeople: TableDef = { ...withPerson, fields: [...withPerson.fields, field('f_checked', 't1', 'Checked By', 'user', null, 3)] };
  mockApi({ ...base, 'GET /api/tables/t1': { body: twoPeople },
    'GET /api/apps/app1/people': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<App />, '/tables/t1/records/r1');
  expect(await screen.findByRole('alert')).toHaveTextContent("The people of this app couldn't be read.");
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
  expect(screen.getByLabelText('Checked By')).toHaveAttribute('aria-disabled', 'true');
});

test('a new record picks a person from the people of its table\'s app and sends them by id', async () => {
  mockApi({ ...base, 'GET /api/tables/t1': { body: withPerson }, 'GET /api/apps/app1/tables': { body: [withPerson] },
    'GET /api/apps/app1/people': { body: [{ userId: 'u-dana', name: 'Dana Reyes' }, { userId: 'u-miguel', name: 'Miguel Ortiz' }] },
    'POST /api/tables/t1/records': { status: 201, body: record(7) } });
  renderApp(<App />, '/tables/t1/records/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Name'), 'Baler');
  const person = screen.getByLabelText('Assigned To');
  await vi.waitFor(() => expect([...person.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['No one', 'Dana Reyes', 'Miguel Ortiz']));
  await user.selectOptions(person, 'Miguel Ortiz');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('heading', { name: /Tractors/ });
  expect(JSON.parse(String(calls('POST')[0]?.[1]?.body))).toEqual({ values: { [NAME_ID]: 'Baler', f_assigned: 'u-miguel' } });
});

describe('a save after an automation changed the record', () => {
  const AUTOMATION_CHANGED = 'An automation changed this record after you opened it.';
  const workOrdersDone: TableDef = {
    id: 't1', appId: 'app1', name: 'Work Orders', labelFieldId: null,
    fields: [
      field('f_title', 't1', 'Title', 'text', null, 0),
      { ...field('f_status', 't1', 'Status', 'choice', null, 1), options: ['Open', 'Done'] },
      field('f_hours', 't1', 'Hours', 'number', null, 2),
      field('f_closed', 't1', 'Closed on', 'date', null, 3),
      field('f_notes', 't1', 'Notes', 'text', null, 4),
    ],
  };

  /**
   * One work order just marked Done. Once the record page has read it, the automation the save set off closes it (Closed on
   * and Notes) and raises its version; a save under an older version is refused with the automation's words.
   */
  function serveWorkOrder() {
    let stored = {
      id: 'r1', version: 2, label: 'Hydraulic leak', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
      values: { f_title: 'Hydraulic leak', f_status: 'Done', f_hours: null, f_closed: null, f_notes: null } as Record<string, unknown>,
    };
    let opened = false;
    fetchMock.mockResponse(async (req) => {
      const path = new URL(req.url, 'http://localhost').pathname;
      const key = `${req.method} ${path}`;
      if (key === 'GET /api/me') return JSON.stringify(owner);
      if (key === 'GET /api/tables/t1') return JSON.stringify(workOrdersDone);
      if (key === 'GET /api/apps/app1/tables') return JSON.stringify([workOrdersDone]);
      if (key === 'GET /api/tables/t1/forms') return JSON.stringify([{ id: 'default', tableId: 't1', name: 'All fields' }]);
      if (key === 'GET /api/tables/t1/records') return JSON.stringify({ items: [stored], nextCursor: null });
      if (key === 'GET /api/tables/t1/records/r1') {
        const now = JSON.stringify(stored);
        if (!opened) {
          opened = true;
          stored = { ...stored, version: 3, values: { ...stored.values, f_closed: '2026-12-08', f_notes: 'Closed by the office' } };
        }
        return now;
      }
      if (key === 'PATCH /api/tables/t1/records/r1') {
        const body = JSON.parse(await req.text()) as { version: number; values: Record<string, unknown> };
        if (body.version !== stored.version) return { status: 409, body: JSON.stringify({ error: { code: 'conflict', message: AUTOMATION_CHANGED } }) };
        stored = { ...stored, version: stored.version + 1, values: { ...stored.values, ...body.values } };
        return JSON.stringify(stored);
      }
      return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${key}` } }) };
    });
  }

  const reads = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'GET' && String(c[0]).endsWith('/api/tables/t1/records/r1'));

  test('hours typed on a work order an automation closed after it was opened: the save lands under the new version', async () => {
    serveWorkOrder();
    renderApp(<App />, '/tables/t1/records/r1');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Hours'), '3.5');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('heading', { name: /Work Orders/ });
    expect(calls('PATCH').map((c) => JSON.parse(String(c[1]?.body)) as unknown)).toEqual([
      { version: 2, values: { f_hours: '3.5' } },
      { version: 3, values: { f_hours: '3.5' } },
    ]);
    expect(reads()).toHaveLength(2);
  });

  test('when the automation changed the very field typed in, the server\'s words and Reload stand, and what was typed stays', async () => {
    serveWorkOrder();
    renderApp(<App />, '/tables/t1/records/r1');
    const user = userEvent.setup();
    const notes = await screen.findByLabelText('Notes');
    await user.type(notes, 'Seal replaced');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(`${AUTOMATION_CHANGED} Reload shows the saved record; what you typed or added will be replaced.`);
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(calls('PATCH')).toHaveLength(1);
    expect(notes).toHaveValue('Seal replaced');
  });
});

describe('a paused account', () => {
  const FROZEN = { design: false, add: false, change: false, delete: false, export: true, readOnly: [] };
  const NOT_OWNER = "This account is paused, so nothing can be added or changed. Ask Dana Reyes, the account's owner, about it; everything is still here.";
  const OWNER_TRIAL = 'This account is paused because its trial has ended, so nothing can be added or changed. Add payment details on the Account page to carry on; everything is still here.';
  const OWNER_OPERATOR = 'Shortline has paused this account, so nothing can be added or changed. Write to support@shortline.example about it; everything is still here.';
  const pausedBase = (isOwner: boolean, pausedWhy: 'trial' | 'operator' | null) => ({ ...base, 'GET /api/me': { body: { ...owner, isOwner } },
    'GET /api/tables/t1': { body: { ...table, access: FROZEN } },
    'GET /api/account/standing': { body: standing({ state: 'paused', isOwner, usage: null, pausedWhy }) } });

  test('a new record: the page says it is paused, and who can restore it, before anything is typed', async () => {
    for (const [isOwner, why, words] of [[false, null, NOT_OWNER], [true, 'trial', OWNER_TRIAL], [true, 'operator', OWNER_OPERATOR]] as const) {
      mockApi(pausedBase(isOwner, why));
      const page = renderApp(<App />, '/tables/t1/records/new');
      expect(await screen.findByText(words)).toBeVisible();
      expect(screen.queryByText(ROLE_MESSAGES.cantAdd)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
      expect(screen.queryByRole('textbox')).toBeNull();
      expect(screen.getByRole('link', { name: 'Back to Tractors' })).toHaveAttribute('href', '/tables/t1');
      page.unmount();
    }
    expect(calls('POST')).toHaveLength(0);
  });

  test('a role that cannot add still says what it said', async () => {
    mockApi({ ...base, 'GET /api/tables/t1': { body: { ...table, access: { ...FROZEN, change: true } } }, 'GET /api/account/standing': { body: standing() } });
    renderApp(<App />, '/tables/t1/records/new');
    expect(await screen.findByText(ROLE_MESSAGES.cantAdd)).toBeVisible();
  });

  test('a saved record: it can be read, and the page says the account is paused where a role would say it can only view', async () => {
    mockApi(pausedBase(false, null));
    renderApp(<App />, '/tables/t1/records/r1');
    expect(await screen.findByText(NOT_OWNER)).toBeVisible();
    expect(screen.queryByText(READ_ONLY_NOTE)).toBeNull();
    expect(screen.getByLabelText('Name')).toHaveTextContent('Tractor 1');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  test('a save refused because the account was paused meanwhile keeps what was typed, offers no Try again, and its Reload says why in place of the form', async () => {
    const routes: Record<string, { status?: number; body?: unknown }> = { ...base, 'GET /api/account/standing': { body: standing() },
      'POST /api/tables/t1/records': { status: 403, body: { error: { code: 'forbidden', message: OWNER_TRIAL } } } };
    mockApi(routes);
    const user = userEvent.setup();
    renderApp(<App />, '/tables/t1/records/new');
    await user.type(await screen.findByLabelText('Name'), 'Fendt 724');
    // The account is paused while the page is open.
    routes['GET /api/account/standing'] = { body: standing({ state: 'paused', pausedWhy: 'trial', usage: null }) };
    routes['GET /api/tables/t1'] = { body: { ...table, access: FROZEN } };
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(OWNER_TRIAL);
    expect(within(alert).queryByRole('button', { name: 'Try again' })).toBeNull();
    // The 403 reads the standing again; the form stays as it was, with what was typed.
    await vi.waitFor(() => expect(screen.getByRole('status', { name: 'Account' })).toHaveTextContent('This account is paused because its trial has ended'));
    expect(screen.getByLabelText('Name')).toHaveValue('Fendt 724');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await user.click(await screen.findByRole('button', { name: 'Reload the form' }));
    // The table read again says nothing can be added: the paused words stand in place of the form, and its heading has focus.
    const heading = await screen.findByRole('heading', { name: 'New record' });
    expect(screen.getByText(OWNER_TRIAL)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    await vi.waitFor(() => expect(heading).toHaveFocus());
  });
});
