import { screen, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import type { FieldDef, TableDef } from '@shortline/shared';
import { FieldMenu } from './FieldMenu';
import { equipment, field, linkTable, machines, orders } from './fixtures';
import { mockApi, owner, renderApp, typeText } from '../test-utils';

const kind: FieldDef = { id: 'f_kind', tableId: 't1', name: 'Kind', type: 'choice', required: false, position: 0, options: ['Red', 'Gold'], config: null };
const name: FieldDef = { id: 'f_name', tableId: 't1', name: 'Name', type: 'text', required: false, position: 1, options: null, config: null };
const t1: TableDef = { id: 't1', appId: 'app1', name: 'Tractors', labelFieldId: null, fields: [kind, name] };

const patchBodies = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'PATCH').map((c) => JSON.parse(String(c[1]?.body)));

test('Edit choices opens the current list and Save sends the new one', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'PATCH /api/fields/f_kind': { body: { ...kind, options: ['Red', 'Gold', 'Green'] } } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={kind} table={t1} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Kind' }));
  await user.click(screen.getByRole('button', { name: 'Edit choices' }));
  const box = screen.getByLabelText('Choices (one per line)');
  expect(box).toHaveValue('Red\nGold');
  await user.type(box, '\nGreen\n ');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(screen.queryByLabelText('Choices (one per line)')).not.toBeInTheDocument());
  expect(patchBodies()).toEqual([{ options: ['Red', 'Gold', 'Green'] }]);
});

test('a server message about the choices shows under the box', async () => {
  mockApi({
    'GET /api/me': { body: owner },
    'PATCH /api/fields/f_kind': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { options: "Choices can't repeat" } } } },
  });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={kind} table={t1} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Kind' }));
  await user.click(screen.getByRole('button', { name: 'Edit choices' }));
  const box = screen.getByLabelText('Choices (one per line)');
  await user.type(box, '\nred');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText("Choices can't repeat")).toBeInTheDocument();
  expect(box).toHaveAccessibleDescription("Choices can't repeat");
  expect(box).toHaveValue('Red\nGold\nred');
});

test('fields that are not choice lists have no Edit choices', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={name} table={t1} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Name' }));
  expect(screen.getByRole('button', { name: 'Rename' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Edit choices' })).not.toBeInTheDocument();
});

test('Required is offered for a link but not for a lookup or a rollup', async () => {
  const link = field('f_link', 't2', 'Equipment', 'link', { kind: 'link', targetTableId: 't1' });
  const lookup = field('f_look', 't2', 'Serial', 'lookup', { kind: 'lookup', linkFieldId: 'f_link', targetFieldId: 'f_serial' });
  const rollup = field('f_roll', 't1', 'Orders', 'rollup', { kind: 'rollup', childTableId: 't2', linkFieldId: 'f_link', fn: 'count', targetFieldId: null });
  mockApi({ 'GET /api/me': { body: owner } });
  const user = userEvent.setup();
  for (const [f, offered] of [[link, true], [lookup, false], [rollup, false]] as const) {
    const { unmount } = renderApp(<FieldMenu field={f} table={linkTable} />);
    await user.click(await screen.findByRole('button', { name: `Field options for ${f.name}` }));
    expect(screen.getByRole('button', { name: 'Rename' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Required' }) !== null).toBe(offered);
    unmount();
  }
});

test("renaming, requiring and deleting a field refresh the app's tables", async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'PATCH /api/fields/f_name': { body: name }, 'DELETE /api/fields/f_name': { status: 204 } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidated = vi.spyOn(client, 'invalidateQueries');
  const tablesRefreshed = () => invalidated.mock.calls.filter(([filters]) => JSON.stringify(filters?.queryKey) === '["tables","app1"]').length;
  const user = userEvent.setup();
  renderApp(<FieldMenu field={name} table={t1} />, '/', client);
  const menu = await screen.findByRole('button', { name: 'Field options for Name' });

  await user.click(menu);
  await user.click(screen.getByRole('button', { name: 'Rename' }));
  await user.clear(screen.getByLabelText('Field name'));
  await user.type(screen.getByLabelText('Field name'), 'Title');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(tablesRefreshed()).toBe(1));

  await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await user.click(menu);
  await user.click(screen.getByRole('button', { name: 'Required' }));
  await vi.waitFor(() => expect(tablesRefreshed()).toBe(2));

  await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await user.click(menu);
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  await user.click(screen.getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(tablesRefreshed()).toBe(3));
});

test('Use as record name is offered for a plain field that does not name records, and the one that does says so', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  const user = userEvent.setup();
  const chosen: TableDef = { ...t1, labelFieldId: 'f_name' };
  const cases: [TableDef, FieldDef, boolean][] = [[t1, kind, true], [t1, name, false], [chosen, name, true], [chosen, kind, false]];
  for (const [table, f, names] of cases) {
    const { unmount } = renderApp(<FieldMenu field={f} table={table} />);
    await user.click(await screen.findByRole('button', { name: `Field options for ${f.name}` }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByText('Records are named by this field') !== null, `${f.name} names records`).toBe(names);
    expect(within(dialog).queryByRole('button', { name: 'Use as record name' }) !== null, `${f.name} offered`).toBe(!names);
    unmount();
  }
});

test('link, lookup and rollup fields neither offer nor show the record name', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  const user = userEvent.setup();
  for (const f of linkTable.fields.filter((x) => x.type !== 'text')) {
    const { unmount } = renderApp(<FieldMenu field={f} table={linkTable} />);
    await user.click(await screen.findByRole('button', { name: `Field options for ${f.name}` }));
    expect(screen.getByRole('button', { name: 'Rename' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use as record name' })).not.toBeInTheDocument();
    expect(screen.queryByText('Records are named by this field')).not.toBeInTheDocument();
    unmount();
  }
});

test('Use as record name saves the choice on the table and refreshes the table, the app\'s tables and every record list', async () => {
  const serial = equipment.fields.find((f) => f.id === 'f_serial')!;
  mockApi({ 'GET /api/me': { body: owner }, 'PATCH /api/tables/t1': { body: { ...equipment, labelFieldId: 'f_serial' } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidated = vi.spyOn(client, 'invalidateQueries');
  const user = userEvent.setup();
  renderApp(<FieldMenu field={serial} table={equipment} />, '/', client);
  await user.click(await screen.findByRole('button', { name: 'Field options for Serial number' }));
  await user.click(screen.getByRole('button', { name: 'Use as record name' }));
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(patchBodies()).toEqual([{ labelFieldId: 'f_serial' }]);
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'PATCH').map((c) => String(c[0]))).toEqual(['/api/tables/t1']);
  const keys = invalidated.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey));
  expect(keys).toEqual(expect.arrayContaining(['["table","t1"]', '["tables","app1"]', '["records"]']));
});

test('a refused record name choice shows the server message in the menu', async () => {
  const serial = equipment.fields.find((f) => f.id === 'f_serial')!;
  const message = 'Choose a field of this table that is not a link, lookup or rollup';
  mockApi({
    'GET /api/me': { body: owner },
    'PATCH /api/tables/t1': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { labelFieldId: message } } } },
  });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={serial} table={equipment} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Serial number' }));
  await user.click(screen.getByRole('button', { name: 'Use as record name' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(message);
});

const total = orders.fields.find((f) => f.id === 'f_total')!;

test('Edit formula opens the current formula and saves the new text', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [orders, machines] },
    'PATCH /api/fields/f_total': { body: total } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={total} table={orders} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Total' }));
  await user.click(screen.getByRole('button', { name: 'Edit formula' }));
  const dialog = await screen.findByRole('dialog', { name: 'Edit formula for Total' });
  const box = await within(dialog).findByLabelText('Formula');
  expect(box).toHaveValue('[Hours] * [Rate] + [Parts cost]');
  expect(box).toHaveAccessibleDescription('Result: number');
  expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
  await user.clear(box);
  await typeText(user, box, '[Hours] * [Rate]');
  await user.click(within(dialog).getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit formula for Total' })).not.toBeInTheDocument());
  expect(patchBodies()).toEqual([{ config: { expression: '[Hours] * [Rate]' } }]);
});

test('a refusal naming what depends on the formula shows under the box', async () => {
  const message = 'Other fields depend on this formula and would stop working: Machines.Total spent';
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [orders, machines] },
    'PATCH /api/fields/f_total': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { expression: message } } } } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={total} table={orders} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Total' }));
  await user.click(screen.getByRole('button', { name: 'Edit formula' }));
  const box = await screen.findByLabelText('Formula');
  await user.clear(box);
  await typeText(user, box, '[Notes] & ""');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(box).toHaveAccessibleDescription(message));
});

test('after a refusal Save stays off until the text changes, so the same text is not sent again', async () => {
  const message = 'Other fields depend on this formula and would stop working: Machines.Total spent';
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [orders, machines] },
    'PATCH /api/fields/f_total': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { expression: message } } } } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={total} table={orders} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Total' }));
  await user.click(screen.getByRole('button', { name: 'Edit formula' }));
  const box = await screen.findByLabelText('Formula');
  await user.clear(box);
  await typeText(user, box, '[Hours] * 2');
  const save = screen.getByRole('button', { name: 'Save' });
  await user.click(save);
  await vi.waitFor(() => expect(box).toHaveAccessibleDescription(message));
  expect(save).toBeDisabled();
  await user.click(save);
  expect(patchBodies()).toHaveLength(1);
  await typeText(user, box, '1');
  expect(box).toHaveAccessibleDescription('Result: number');
  expect(save).toBeEnabled();
  await user.click(save);
  await vi.waitFor(() => expect(patchBodies()).toEqual([{ config: { expression: '[Hours] * 2' } }, { config: { expression: '[Hours] * 21' } }]));
});

test('Edit formula is offered only for formula fields', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={orders.fields[0]!} table={orders} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Hours' }));
  expect(screen.queryByRole('button', { name: 'Edit formula' })).not.toBeInTheDocument();
});

test('a formula field has no Required button', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={total} table={orders} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Total' }));
  expect(screen.queryByRole('button', { name: 'Required' })).not.toBeInTheDocument();
});

test('a simple formula can name records; one that uses a lookup cannot; neither is offered Required', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  const user = userEvent.setup();
  const { unmount } = renderApp(<FieldMenu field={orders.fields.find((f) => f.id === 'f_total')!} table={orders} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Total' }));
  expect(screen.getByRole('button', { name: 'Use as record name' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Required' })).not.toBeInTheDocument();
  unmount();
  renderApp(<FieldMenu field={orders.fields.find((f) => f.id === 'f_job')!} table={orders} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Job' }));
  expect(screen.queryByRole('button', { name: 'Use as record name' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Edit formula' })).toBeInTheDocument();
});

test('choosing a formula as the record name sends it and refreshes the record lists', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'PATCH /api/tables/t5': { body: { ...orders, labelFieldId: 'f_total' } } });
  const user = userEvent.setup();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  renderApp(<FieldMenu field={orders.fields.find((f) => f.id === 'f_total')!} table={orders} />, '/', client);
  await user.click(await screen.findByRole('button', { name: 'Field options for Total' }));
  await user.click(screen.getByRole('button', { name: 'Use as record name' }));
  await vi.waitFor(() => expect(patchBodies()).toEqual([{ labelFieldId: 'f_total' }]));
  await vi.waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['records'] }));
});
