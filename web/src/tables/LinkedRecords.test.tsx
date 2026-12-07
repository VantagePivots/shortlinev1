import { screen, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, owner, renderApp } from '../test-utils';
import { equipment, field, record, workOrder, workOrders } from './fixtures';
import type { TableDef } from '@shortline/shared';

const base = {
  'GET /api/me': { body: owner },
  'GET /api/tables/t1': { body: equipment },
  'GET /api/tables/t1/records/r1': { body: record(1) },
};

const tablesUrl = 'GET /api/apps/app1/tables';
const listUrls = () => fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith('/api/tables/t2/records?'));

test('a parent record lists each linking table with its records, 50 at a time', async () => {
  const page1 = Array.from({ length: 50 }, (_, i) => workOrder(i + 1, { id: 'r1', label: 'Tractor 1' }));
  mockApi({ ...base, [tablesUrl]: { body: [equipment, workOrders] },
    'GET /api/tables/t2/records': { body: { items: page1, nextCursor: 'c2' } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const section = await screen.findByRole('region', { name: 'Work Orders' });
  expect(await within(section).findAllByRole('link')).toHaveLength(50);
  expect(within(section).getByRole('link', { name: page1[0]!.label })).toHaveAttribute('href', '/tables/t2/records/w1');
  expect(listUrls()[0]).toBe('/api/tables/t2/records?limit=50&sort=id&dir=asc&linkField=f_link&linkedTo=r1');
  mockApi({ ...base, [tablesUrl]: { body: [equipment, workOrders] },
    'GET /api/tables/t2/records': { body: { items: [workOrder(51, null)], nextCursor: null } } });
  await userEvent.setup().click(within(section).getByRole('button', { name: 'Load more' }));
  await vi.waitFor(() => expect(within(section).getAllByRole('link')).toHaveLength(51));
  expect(fetchMock.mock.calls.map((c) => String(c[0])).at(-1)).toContain('cursor=c2');
  expect(within(section).queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
});

test('two link fields from one table get their field names, and an empty list says so', async () => {
  const two: TableDef = { ...workOrders, fields: [...workOrders.fields, field('f_backup', 't2', 'Backup machine', 'link', { kind: 'link', targetTableId: 't1' }, 4)] };
  mockApi({ ...base, [tablesUrl]: { body: [equipment, two] },
    'GET /api/tables/t2/records': { body: { items: [], nextCursor: null } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const first = await screen.findByRole('region', { name: 'Work Orders (Equipment)' });
  const second = await screen.findByRole('region', { name: 'Work Orders (Backup machine)' });
  expect(await within(first).findByText('No linked records yet.')).toBeInTheDocument();
  expect(await within(second).findByText('No linked records yet.')).toBeInTheDocument();
  expect(within(first).getByRole('button', { name: 'Add Work Orders record' })).toBeInTheDocument();
  expect(listUrls().some((u) => u.includes('linkField=f_backup&linkedTo=r1'))).toBe(true);
  expect(screen.queryByRole('region', { name: 'Work Orders' })).not.toBeInTheDocument();
});

test('Add Work Orders record opens the new record with the link filled in, and Save returns to the parent', async () => {
  mockApi({ ...base, [tablesUrl]: { body: [equipment, workOrders] }, 'GET /api/tables/t2': { body: workOrders },
    'GET /api/tables/t2/records': { body: { items: [], nextCursor: null } },
    'POST /api/tables/t2/records': { status: 201, body: workOrder(9, { id: 'r1', label: 'Tractor 1' }) } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Add Work Orders record' }));
  const group = await screen.findByRole('group', { name: 'Equipment' });
  expect(within(group).getByRole('link', { name: 'Tractor 1' })).toHaveAttribute('href', '/tables/t1/records/r1');
  expect(screen.queryByRole('region')).not.toBeInTheDocument();
  await user.type(screen.getByLabelText('Title'), 'Belt');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('region', { name: 'Work Orders' });
  expect(JSON.parse(String(fetchMock.mock.calls.find((c) => c[1]?.method === 'POST')?.[1]?.body)))
    .toEqual({ values: { f_title: 'Belt', f_link: 'r1' } });
});

test('a record saved from the parent shows in the parent list afterwards', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const routes = { ...base, [tablesUrl]: { body: [equipment, workOrders] }, 'GET /api/tables/t2': { body: workOrders } };
  mockApi({ ...routes, 'GET /api/tables/t2/records': { body: { items: [], nextCursor: null } } });
  renderApp(<App />, '/tables/t1/records/r1', client);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Add Work Orders record' }));
  await user.type(await screen.findByLabelText('Title'), 'Belt');
  mockApi({ ...routes, 'POST /api/tables/t2/records': { status: 201, body: workOrder(9, { id: 'r1', label: 'Tractor 1' }) },
    'GET /api/tables/t2/records': { body: { items: [workOrder(9, { id: 'r1', label: 'Tractor 1' })], nextCursor: null } } });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const section = await screen.findByRole('region', { name: 'Work Orders' });
  expect(await within(section).findByRole('link', { name: 'Job 9' })).toHaveAttribute('href', '/tables/t2/records/w9');
  expect(within(section).queryByText('No linked records yet.')).not.toBeInTheDocument();
});

test('a table nothing links to shows no linked sections', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t2': { body: workOrders }, 'GET /api/tables/t2/records/w1': { body: workOrder(1, null) },
    [tablesUrl]: { body: [equipment, workOrders] } });
  renderApp(<App />, '/tables/t2/records/w1');
  await screen.findByRole('button', { name: 'Save' });
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]) === '/api/apps/app1/tables')).toBe(true));
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.queryByRole('region')).not.toBeInTheDocument();
});

test('a table linking to itself gets no section for that field', async () => {
  const selfLinked: TableDef = { ...equipment, fields: [...equipment.fields, field('f_parent', 't1', 'Parent', 'link', { kind: 'link', targetTableId: 't1' }, 3)] };
  mockApi({ ...base, 'GET /api/tables/t1': { body: selfLinked }, [tablesUrl]: { body: [selfLinked] } });
  renderApp(<App />, '/tables/t1/records/r1');
  await screen.findByRole('button', { name: 'Save' });
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]) === '/api/apps/app1/tables')).toBe(true));
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.queryByRole('region')).not.toBeInTheDocument();
});

test('a list that fails to load says so in its own section, retries, and leaves the rest of the page working', async () => {
  const secondTable: TableDef = { id: 't3', appId: 'app1', name: 'Inspections', labelFieldId: null, fields: [field('f_note', 't3', 'Note', 'text', null, 0), field('f_eq', 't3', 'Equipment', 'link', { kind: 'link', targetTableId: 't1' }, 1)] };
  const routes = { ...base, [tablesUrl]: { body: [equipment, workOrders, secondTable] }, 'GET /api/tables/t3/records': { body: { items: [], nextCursor: null } } };
  mockApi({ ...routes, 'GET /api/tables/t2/records': { status: 422, body: { error: { code: 'invalid', message: "Can't list records by that field" } } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const broken = await screen.findByRole('region', { name: 'Work Orders' });
  expect(await within(broken).findByRole('alert')).toHaveTextContent("Can't list records by that field");
  const fine = await screen.findByRole('region', { name: 'Inspections' });
  expect(await within(fine).findByText('No linked records yet.')).toBeInTheDocument();
  expect(screen.getByLabelText('Name')).toBeEnabled();
  expect(within(broken).getByRole('button', { name: 'Add Work Orders record' })).toBeInTheDocument();
  mockApi({ ...routes, 'GET /api/tables/t2/records': { body: { items: [workOrder(1, null)], nextCursor: null } } });
  await userEvent.setup().click(within(broken).getByRole('button', { name: 'Try again' }));
  expect(await within(broken).findByRole('link', { name: 'Job 1' })).toBeInTheDocument();
  expect(within(broken).queryByRole('alert')).not.toBeInTheDocument();
});

test('linked records with the same name show their record numbers', async () => {
  const link = { id: 'r1', label: 'Tractor 1' };
  mockApi({ ...base, [tablesUrl]: { body: [equipment, workOrders] },
    'GET /api/tables/t2/records': { body: { items: [{ ...workOrder(1, link), label: 'Belt' }, { ...workOrder(2, link), label: 'Belt' }, workOrder(3, link)], nextCursor: null } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const section = await screen.findByRole('region', { name: 'Work Orders' });
  expect(await within(section).findByRole('link', { name: 'Belt (record w1)' })).toHaveAttribute('href', '/tables/t2/records/w1');
  expect(within(section).getAllByRole('link').map((a) => a.textContent)).toEqual(['Belt (record w1)', 'Belt (record w2)', 'Job 3']);
});

test('Add <table> record is offered only where the role may add to that table', async () => {
  const rights = { design: false, add: true, change: true, delete: false, export: true, readOnly: [] };
  const parts: TableDef = { id: 't3', appId: 'app1', name: 'Parts', labelFieldId: null,
    fields: [field('f_pname', 't3', 'Part', 'text', null, 0), field('f_pmachine', 't3', 'Machine', 'link', { kind: 'link', targetTableId: 't1' }, 1)] };
  mockApi({ ...base, 'GET /api/tables/t1': { body: { ...equipment, access: rights } },
    [tablesUrl]: { body: [{ ...equipment, access: rights }, { ...workOrders, access: rights }, { ...parts, access: { ...rights, add: false } }] },
    'GET /api/tables/t2/records': { body: { items: [], nextCursor: null } }, 'GET /api/tables/t3/records': { body: { items: [], nextCursor: null } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const orders = await screen.findByRole('region', { name: 'Work Orders' });
  const partList = await screen.findByRole('region', { name: 'Parts' });
  expect(await within(orders).findByRole('button', { name: 'Add Work Orders record' })).toBeInTheDocument();
  expect(await within(partList).findByText('No linked records yet.')).toBeInTheDocument();
  expect(within(partList).queryByRole('button', { name: 'Add Parts record' })).toBeNull();
  // Nothing is left of the section's buttons' line.
  expect(partList.querySelector('.actions')).toBeNull();
});

test('Add <table> record needs the right to set the link: not offered when the role makes the link field read-only', async () => {
  const rights = { design: false, add: true, change: true, delete: false, export: true, readOnly: [] as string[] };
  const readOnlyLink = { ...rights, readOnly: ['f_link'] };
  mockApi({ ...base, [tablesUrl]: { body: [{ ...equipment, access: rights }, { ...workOrders, access: readOnlyLink }] },
    'GET /api/tables/t2/records': { body: { items: [], nextCursor: null } } });
  const first = renderApp(<App />, '/tables/t1/records/r1');
  const orders = await screen.findByRole('region', { name: 'Work Orders' });
  expect(await within(orders).findByText('No linked records yet.')).toBeInTheDocument();
  expect(within(orders).queryByRole('button', { name: 'Add Work Orders record' })).toBeNull();
  expect(orders.querySelector('.actions')).toBeNull();
  first.unmount();

  // With the link field writable the control is there, and the new record is sent linked.
  mockApi({ ...base, [tablesUrl]: { body: [{ ...equipment, access: rights }, { ...workOrders, access: rights }] },
    'GET /api/tables/t2': { body: { ...workOrders, access: rights } }, 'GET /api/tables/t2/records': { body: { items: [], nextCursor: null } },
    'POST /api/tables/t2/records': { status: 201, body: workOrder(9, { id: 'r1', label: 'Tractor 1' }) } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Add Work Orders record' }));
  await user.type(await screen.findByLabelText('Title'), 'Belt');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('region', { name: 'Work Orders' });
  expect(JSON.parse(String(fetchMock.mock.calls.find((c) => c[1]?.method === 'POST')?.[1]?.body))).toEqual({ values: { f_title: 'Belt', f_link: 'r1' } });
});
