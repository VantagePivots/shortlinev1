import { StrictMode } from 'react';
import { screen, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import type { FieldDef, ReportSummary, TableDef } from '@shortline/shared';
import { FieldMenu } from './FieldMenu';
import { fileCountsKey } from '../files/api';
import { reportsKey } from '../reports/api';
import { rolesUseChoice } from '@shortline/shared/roles';
import { SESSION_ENDED_TITLE } from '../auth/session';
import { equipment, field, jobs, linkTable, machines, orders } from './fixtures';
import { mockApi, mockApiHolding, owner, renderApp, typeText } from '../test-utils';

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

test('a choice a role\'s record rule uses is refused in the Edit choices dialog as its alert, and the list typed stays', async () => {
  const words = rolesUseChoice(['Shop crew']);
  mockApi({ 'GET /api/me': { body: owner }, 'PATCH /api/fields/f_kind': { status: 409, body: { error: { code: 'conflict', message: words } } } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={kind} table={t1} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Kind' }));
  await user.click(screen.getByRole('button', { name: 'Edit choices' }));
  const dialog = screen.getByRole('dialog', { name: 'Edit choices for Kind' });
  const box = within(dialog).getByLabelText('Choices (one per line)');
  await user.clear(box);
  await user.type(box, 'Red');
  await user.click(within(dialog).getByRole('button', { name: 'Save' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(words);
  expect(box).toHaveValue('Red');
  expect(box).not.toHaveAccessibleDescription(words);
});

test('a name another field has is said under Field name when renaming, not as an alert', async () => {
  const taken = 'A field named "Name" already exists';
  mockApi({ 'GET /api/me': { body: owner }, 'PATCH /api/fields/f_kind': { status: 409, body: { error: { code: 'conflict', message: taken } } } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={kind} table={t1} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Kind' }));
  await user.click(screen.getByRole('button', { name: 'Rename' }));
  const box = screen.getByLabelText('Field name');
  await user.clear(box);
  await user.type(box, 'Name');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(box).toHaveAccessibleDescription(taken));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

/** The server's refusal of Required when forms would stop working: a 422 with the words under `required`. */
const REQUIRED_REFUSED = 'These forms would stop working: Load entry';
const refusedRequired = { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { required: REQUIRED_REFUSED } } } };

test('a refused Required is said in the menu as its alert', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'PATCH /api/fields/f_kind': refusedRequired });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={kind} table={t1} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Kind' }));
  await user.click(screen.getByRole('button', { name: 'Required' }));
  expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(REQUIRED_REFUSED);
});

test('Required pressed again clears the last refusal as it sends, and is held, keeping focus, until it is answered', async () => {
  const gate = mockApiHolding({ 'GET /api/me': { body: owner }, 'PATCH /api/fields/f_kind': refusedRequired }, 'PATCH /api/fields/f_kind');
  const user = userEvent.setup();
  renderApp(<FieldMenu field={kind} table={t1} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Kind' }));
  const required = screen.getByRole('button', { name: 'Required' });
  await user.click(required);
  gate.release();
  const dialog = screen.getByRole('dialog');
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(REQUIRED_REFUSED);
  await user.click(required);
  expect(within(dialog).queryByRole('alert')).toBeNull();
  expect(required).toHaveAttribute('aria-disabled', 'true');
  expect(required).toBeEnabled();
  expect(required).toHaveFocus();
  await user.click(required);
  await user.keyboard('{Enter}');
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'PATCH')).toHaveLength(2);
  gate.release();
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(REQUIRED_REFUSED);
  expect(required).not.toHaveAttribute('aria-disabled');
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

const photosField = jobs.fields[1]!;
async function openDelete(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Field options for Photos' }));
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
}

test('deleting an attachment field says how many attached files go with it', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t8/files/count': { body: { total: 17, byField: { f_photos: 14, f_other: 3 } } },
    'DELETE /api/fields/f_photos': { status: 204 } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={photosField} table={jobs} />);
  await openDelete(user);
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog).toHaveTextContent('Delete "Photos" and 14 attached files? This can\'t be undone.');
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'DELETE' && String(c[0]) === '/api/fields/f_photos')).toBe(true));
});

test('one attached file is said as one; none leaves the question as it was; a count that cannot be had still warns', async () => {
  const user = userEvent.setup();
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t8/files/count': { body: { total: 1, byField: { f_photos: 1 } } } });
  const first = renderApp(<FieldMenu field={photosField} table={jobs} />);
  await openDelete(user);
  expect(await screen.findByRole('alertdialog')).toHaveTextContent('Delete "Photos" and 1 attached file? This can\'t be undone.');
  first.unmount();
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t8/files/count': { body: { total: 0, byField: {} } } });
  const second = renderApp(<FieldMenu field={photosField} table={jobs} />);
  await openDelete(user);
  expect(await screen.findByRole('alertdialog')).toHaveTextContent('Delete "Photos"? This can\'t be undone.');
  second.unmount();
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t8/files/count': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<FieldMenu field={photosField} table={jobs} />);
  await openDelete(user);
  expect(await screen.findByRole('alertdialog')).toHaveTextContent('Delete "Photos" and its attached files? This can\'t be undone.');
});

test('an attachment field offers Required, and neither the record name nor a formula takes it', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={photosField} table={jobs} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Photos' }));
  expect(screen.getByRole('button', { name: 'Required' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Use as record name' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Edit choices' })).not.toBeInTheDocument();
});

/** Answers as mockApi does, except that each count waits until the test answers it. */
function holdCounts(routes: Record<string, { status?: number; body?: unknown }>) {
  const held: ((status: number, body: unknown) => void)[] = [];
  fetchMock.mockResponse((req) => {
    const path = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    if (path === 'GET /api/tables/t8/files/count') {
      return new Promise((resolve) => held.push((status, body) => resolve({ status, body: JSON.stringify(body) })));
    }
    const hit = routes[path];
    if (!hit) return Promise.resolve({ status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${path}` } }) });
    return Promise.resolve({ status: hit.status ?? 200, body: hit.status === 204 ? undefined : JSON.stringify(hit.body ?? {}) });
  });
  return held;
}
const countCalls = () => fetchMock.mock.calls.filter((c) => String(c[0]) === '/api/tables/t8/files/count');

test('while the files are counted the dialog says so and offers only Cancel; a Cancel then leaves nothing, and the next ask counts again', async () => {
  const held = holdCounts({ 'GET /api/me': { body: owner } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={photosField} table={jobs} />);
  await openDelete(user);
  const counting = await screen.findByRole('dialog', { name: 'Delete Photos' });
  expect(counting).toHaveTextContent('Counting attached files...');
  expect(within(counting).getAllByRole('button').map((b) => b.textContent)).toEqual(['Cancel']);
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  await user.click(within(counting).getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  // The answer comes after Cancel: nothing opens, and it is not kept for the next ask.
  held[0]!(200, { total: 9, byField: { f_photos: 9 } });
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

  await openDelete(user);
  expect(countCalls()).toHaveLength(2);
  expect(await screen.findByRole('dialog', { name: 'Delete Photos' })).toHaveTextContent('Counting attached files...');
  expect(screen.queryByText(/9 attached files/)).not.toBeInTheDocument();
  held[1]!(200, { total: 4, byField: { f_photos: 4 } });
  const question = await screen.findByRole('alertdialog');
  expect(question).toHaveTextContent('Delete "Photos" and 4 attached files? This can\'t be undone.');
  // The question takes over the same dialog, so focus stays in it, not on Delete: a stray Enter deletes nothing.
  expect(question).toContainElement(document.activeElement as HTMLElement);
  expect(within(question).getByRole('button', { name: 'Delete' })).not.toHaveFocus();
  await user.keyboard('{Enter}');
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'DELETE')).toEqual([]);
});

test('an answer already in hand from an earlier ask is not shown: the question waits for a new count', async () => {
  const held = holdCounts({ 'GET /api/me': { body: owner } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={photosField} table={jobs} />, '/', client);
  await openDelete(user);
  held[0]!(200, { total: 2, byField: { f_photos: 2 } });
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
  // Even an answer kept in the cache, as another page might leave one, is asked again.
  client.setQueryData(fileCountsKey('t8'), { total: 2, byField: { f_photos: 2 } });
  await openDelete(user);
  expect(await screen.findByRole('dialog', { name: 'Delete Photos' })).toHaveTextContent('Counting attached files...');
  expect(countCalls()).toHaveLength(2);
  held[1]!(200, { total: 5, byField: { f_photos: 5 } });
  expect(await screen.findByRole('alertdialog')).toHaveTextContent('Delete "Photos" and 5 attached files? This can\'t be undone.');
});

test('a count refused because the person may no longer design still warns, and opens no sign-in dialog; a 401 opens it', async () => {
  const user = userEvent.setup();
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t8/files/count': { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this app" } } } });
  const first = renderApp(<FieldMenu field={photosField} table={jobs} />);
  await openDelete(user);
  expect(await screen.findByRole('alertdialog')).toHaveTextContent('Delete "Photos" and its attached files? This can\'t be undone.');
  expect(screen.queryByRole('dialog', { name: SESSION_ENDED_TITLE })).not.toBeInTheDocument();
  first.unmount();
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t8/files/count': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } });
  renderApp(<FieldMenu field={photosField} table={jobs} />);
  await openDelete(user);
  expect(await screen.findByRole('dialog', { name: SESSION_ENDED_TITLE })).toBeInTheDocument();
});

test('a field of any other type is asked about as before, and nothing is counted', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={jobs.fields[0]!} table={jobs} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Title' }));
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  const plain = screen.getByRole('alertdialog');
  expect(plain).toHaveTextContent('Delete "Title"? This can\'t be undone.');
  // A question that never waited has no status line: its heading, then Delete and Cancel.
  expect(within(plain).queryByRole('status')).not.toBeInTheDocument();
  expect([...plain.children].map((el) => el.tagName)).toEqual(['H2', 'DIV']);
  await new Promise((r) => setTimeout(r, 20));
  expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/files/count'))).toBe(false);
});

test('after an attachment field is deleted its table\'s records are asked for again and no count of its files is kept', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t8/files/count': { body: { total: 3, byField: { f_photos: 3 } } },
    'DELETE /api/fields/f_photos': { status: 204 } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidated = vi.spyOn(client, 'invalidateQueries');
  const user = userEvent.setup();
  renderApp(<FieldMenu field={photosField} table={jobs} />, '/', client);
  await openDelete(user);
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(invalidated.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey))).toEqual(expect.arrayContaining(['["records","t8"]']));
  expect(client.getQueryCache().findAll({ queryKey: fileCountsKey('t8') })).toEqual([]);
});

test.each([
  ['a count', 200, { total: 14, byField: { f_photos: 14 } }, 'Delete "Photos" and 14 attached files? This can\'t be undone.'],
  ['a count that fails', 503, { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } }, 'Delete "Photos" and its attached files? This can\'t be undone.'],
  ['no files', 200, { total: 0, byField: {} }, 'Delete "Photos"? This can\'t be undone.'],
] as const)('the status line that says the files are being counted then says the question, so it is announced: %s', async (_what, status, body, question) => {
  const held = holdCounts({ 'GET /api/me': { body: owner } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={photosField} table={jobs} />);
  await openDelete(user);
  const line = within(await screen.findByRole('dialog', { name: 'Delete Photos' })).getByRole('status');
  expect(line).toHaveTextContent(/^Counting attached files\.\.\.$/);
  expect(line).not.toHaveClass('sr-only');
  await vi.waitFor(() => expect(held).toHaveLength(1));
  held[0]!(status, body);
  const dialog = await screen.findByRole('alertdialog');
  // The same element, never mounted again; hidden from sight, as the heading shows the question.
  expect(within(dialog).getByRole('status')).toBe(line);
  expect(line).toHaveTextContent(question);
  expect(line).toHaveClass('sr-only');
  expect(within(dialog).getByRole('heading')).toHaveTextContent(question);
});

test('in strict mode opening the question asks for the count once it is open, and the answer is shown', async () => {
  const held = holdCounts({ 'GET /api/me': { body: owner } });
  const user = userEvent.setup();
  renderApp(<StrictMode><FieldMenu field={photosField} table={jobs} /></StrictMode>);
  await openDelete(user);
  expect(await screen.findByRole('dialog', { name: 'Delete Photos' })).toHaveTextContent('Counting attached files...');
  await vi.waitFor(() => expect(held.length).toBeGreaterThan(0));
  for (const answer of held) answer(200, { total: 7, byField: { f_photos: 7 } });
  expect(await screen.findByRole('alertdialog')).toHaveTextContent('Delete "Photos" and 7 attached files? This can\'t be undone.');
});

test('a session that ends during the count leaves the question warning beneath the sign-in dialog; once signed in the files are counted again', async () => {
  const held = holdCounts({ 'GET /api/me': { body: owner }, 'POST /api/auth/login': { body: {} } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={photosField} table={jobs} />);
  await openDelete(user);
  await vi.waitFor(() => expect(held).toHaveLength(1));
  held[0]!(401, { error: { code: 'unauthenticated', message: 'Sign in to continue' } });
  const session = await screen.findByRole('dialog', { name: SESSION_ENDED_TITLE });
  expect(screen.getByRole('alertdialog')).toHaveTextContent('Delete "Photos" and its attached files? This can\'t be undone.');
  await user.type(within(session).getByLabelText('Password'), 'correct horse 1');
  await user.click(within(session).getByRole('button', { name: 'Sign in' }));
  await vi.waitFor(() => expect(held).toHaveLength(2));
  held[1]!(200, { total: 6, byField: { f_photos: 6 } });
  expect(await screen.findByRole('alertdialog')).toHaveTextContent('Delete "Photos" and 6 attached files? This can\'t be undone.');
  expect(screen.queryByRole('dialog', { name: SESSION_ENDED_TITLE })).not.toBeInTheDocument();
});

// A third field, Notes, so that each of the three reports below can show a field without any report using Title or Photos.
const jobs3: TableDef = { ...jobs, fields: [...jobs.fields, field('f_jnotes', 't8', 'Notes', 'text', null, 2)] };
// Open jobs shows Title and Photos; Photo check shows Photos and Notes; By notes groups by Notes.
const jobReports: ReportSummary[] = [
  { id: 'r1', tableId: 't8', name: 'Open jobs', kind: 'list', columns: ['f_jtitle', 'f_photos'], uses: [] },
  { id: 'r2', tableId: 't8', name: 'Photo check', kind: 'list', columns: ['f_photos', 'f_jnotes'], uses: [] },
  { id: 'r3', tableId: 't8', name: 'By notes', kind: 'summary', columns: [], uses: ['f_jnotes'] },
];

test('deleting a field that lists show names those reports in the question; files are counted as before', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t8/reports': { body: jobReports }, 'GET /api/tables/t8/files/count': { body: { total: 3, byField: { f_photos: 3 } } } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={jobs3.fields[0]!} table={jobs3} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Title' }));
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  await vi.waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent('Delete "Title"? It is also taken off the report "Open jobs". This can\'t be undone.'));
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  renderApp(<FieldMenu field={photosField} table={jobs3} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Photos' }));
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  await vi.waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent(
    'Delete "Photos" and 3 attached files? It is also taken off the reports "Open jobs" and "Photo check". This can\'t be undone.'));
});

test('a report that uses the field, or a list of only that field, is never said to lose it; the server refuses and the dialog says why', async () => {
  const reports: ReportSummary[] = [
    { id: 'r4', tableId: 't8', name: 'Titles', kind: 'list', columns: ['f_jtitle'], uses: [] },
    { id: 'r3', tableId: 't8', name: 'By title', kind: 'summary', columns: [], uses: ['f_jtitle'] },
  ];
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t8/reports': { body: reports },
    'DELETE /api/fields/f_jtitle': { status: 409, body: { error: { code: 'conflict', message: 'Reports depend on this field: Titles, By title' } } } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={jobs.fields[0]!} table={jobs} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Title' }));
  await vi.waitFor(() => expect(fetchMock.mock.calls.filter((c) => String(c[0]) === '/api/tables/t8/reports')).toHaveLength(1));
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  const dialog = screen.getByRole('alertdialog');
  expect(dialog).toHaveTextContent('Delete "Title"? This can\'t be undone.');
  expect(dialog).not.toHaveTextContent('taken off');
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Reports depend on this field: Titles, By title');
  expect(within(dialog).getByRole('button', { name: 'Delete' })).toBeEnabled();
});

// Photo check is sorted by Title, so it stops Title's delete; Open jobs would lose Title if the delete went through.
const blockingTitle: ReportSummary[] = [
  { id: 'r1', tableId: 't8', name: 'Open jobs', kind: 'list', columns: ['f_jtitle', 'f_photos'], uses: [] },
  { id: 'r2', tableId: 't8', name: 'Photo check', kind: 'list', columns: ['f_photos', 'f_jtitle'], uses: ['f_jtitle'] },
];

test('when another report stops the delete, no list is said to lose the field; the refusal shows in the same dialog', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t8/reports': { body: blockingTitle },
    'DELETE /api/fields/f_jtitle': { status: 409, body: { error: { code: 'conflict', message: 'Reports depend on this field: Photo check' } } } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={jobs.fields[0]!} table={jobs} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Title' }));
  await vi.waitFor(() => expect(fetchMock.mock.calls.filter((c) => String(c[0]) === '/api/tables/t8/reports')).toHaveLength(1));
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  const dialog = screen.getByRole('alertdialog');
  await vi.waitFor(() => expect(within(dialog).getByRole('heading')).toHaveTextContent(/^Delete "Title"\? This can't be undone\.$/));
  expect(dialog).not.toHaveTextContent('taken off');
  const del = within(dialog).getByRole('button', { name: 'Delete' });
  await user.click(del);
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Reports depend on this field: Photo check');
  // Focus stays in the dialog, on Delete, which can be pressed again; Escape closes the dialog.
  expect(del).toHaveFocus();
  expect(del).not.toHaveAttribute('aria-disabled');
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

test('an attachment field one list would lose while a list of it alone stops the delete: only the files are named', async () => {
  const reports: ReportSummary[] = [
    { id: 'r1', tableId: 't8', name: 'Open jobs', kind: 'list', columns: ['f_jtitle', 'f_photos'], uses: [] },
    { id: 'r5', tableId: 't8', name: 'Photos only', kind: 'list', columns: ['f_photos'], uses: [] },
  ];
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t8/reports': { body: reports }, 'GET /api/tables/t8/files/count': { body: { total: 3, byField: { f_photos: 3 } } } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={photosField} table={jobs} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Photos' }));
  await vi.waitFor(() => expect(fetchMock.mock.calls.filter((c) => String(c[0]) === '/api/tables/t8/reports')).toHaveLength(1));
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  const dialog = await screen.findByRole('alertdialog');
  await vi.waitFor(() => expect(within(dialog).getByRole('heading')).toHaveTextContent(/^Delete "Photos" and 3 attached files\? This can't be undone\.$/));
  expect(dialog).not.toHaveTextContent('taken off');
});

test('the question is built only from the list asked for when the menu opened: a list held from before adds nothing', async () => {
  const held: ((body: unknown) => void)[] = [];
  fetchMock.mockResponse((req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/api/tables/t8/reports') return new Promise((resolve) => held.push((body) => resolve({ status: 200, body: JSON.stringify(body) })));
    if (path === '/api/me') return Promise.resolve({ status: 200, body: JSON.stringify(owner) });
    return Promise.resolve({ status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${path}` } }) });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(reportsKey('t8'), jobReports);
  const user = userEvent.setup();
  renderApp(<FieldMenu field={jobs.fields[0]!} table={jobs} />, '/', client);
  await user.click(await screen.findByRole('button', { name: 'Field options for Title' }));
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  await vi.waitFor(() => expect(held).toHaveLength(1));
  expect(screen.getByRole('alertdialog')).toHaveTextContent('Delete "Title"? This can\'t be undone.');
  held[0]!([]);
  await vi.waitFor(() => expect(client.getQueryData(reportsKey('t8'))).toEqual([]));
  expect(screen.getByRole('alertdialog')).toHaveTextContent('Delete "Title"? This can\'t be undone.');
});

test('a fresh answer equal to the list held from before is used: the question then names the list', async () => {
  const held: ((body: unknown) => void)[] = [];
  fetchMock.mockResponse((req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/api/tables/t8/reports') return new Promise((resolve) => held.push((body) => resolve({ status: 200, body: JSON.stringify(body) })));
    if (path === '/api/me') return Promise.resolve({ status: 200, body: JSON.stringify(owner) });
    return Promise.resolve({ status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${path}` } }) });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(reportsKey('t8'), jobReports);
  const user = userEvent.setup();
  renderApp(<FieldMenu field={jobs3.fields[0]!} table={jobs3} />, '/', client);
  await user.click(await screen.findByRole('button', { name: 'Field options for Title' }));
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  await vi.waitFor(() => expect(held).toHaveLength(1));
  expect(screen.getByRole('alertdialog')).toHaveTextContent('Delete "Title"? This can\'t be undone.');
  held[0]!(jobReports);
  await vi.waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent('Delete "Title"? It is also taken off the report "Open jobs". This can\'t be undone.'));
});

test('a list that answers while the question is open is named in it', async () => {
  const held: ((body: unknown) => void)[] = [];
  fetchMock.mockResponse((req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/api/tables/t8/reports') return new Promise((resolve) => held.push((body) => resolve({ status: 200, body: JSON.stringify(body) })));
    if (path === '/api/me') return Promise.resolve({ status: 200, body: JSON.stringify(owner) });
    return Promise.resolve({ status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${path}` } }) });
  });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={jobs.fields[0]!} table={jobs} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Title' }));
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  await vi.waitFor(() => expect(held).toHaveLength(1));
  expect(screen.getByRole('alertdialog')).toHaveTextContent('Delete "Title"? This can\'t be undone.');
  held[0]!(jobReports);
  await vi.waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent('Delete "Title"? It is also taken off the report "Open jobs". This can\'t be undone.'));
});

test('changing or deleting a field refreshes every report list and view', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'PATCH /api/fields/f_name': { body: name }, 'DELETE /api/fields/f_name': { status: 204 } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidated = vi.spyOn(client, 'invalidateQueries');
  const refreshed = () => invalidated.mock.calls.filter(([filters]) => JSON.stringify(filters?.queryKey) === '["report-run"]').length;
  const user = userEvent.setup();
  renderApp(<FieldMenu field={name} table={t1} />, '/', client);
  const menu = await screen.findByRole('button', { name: 'Field options for Name' });
  await user.click(menu);
  await user.click(screen.getByRole('button', { name: 'Required' }));
  await vi.waitFor(() => expect(refreshed()).toBe(1));
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await user.click(menu);
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  await user.click(screen.getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(refreshed()).toBe(2));
  expect(invalidated.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey)))
    .toEqual(expect.arrayContaining(['["reports","t1"]', '["app-reports","app1"]', '["report"]']));
});

test('while a field delete is out Delete is held, a press sends nothing, and a refusal leaves focus on it: with files counted too', async () => {
  const releases: (() => void)[] = [];
  fetchMock.mockResponse((req) => {
    const path = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    if (path === 'DELETE /api/fields/f_photos') {
      return new Promise((resolve) => releases.push(() => resolve({ status: 409, body: JSON.stringify({ error: { code: 'conflict', message: 'Reports depend on this field: Photos only' } }) })));
    }
    if (path === 'GET /api/me') return Promise.resolve({ status: 200, body: JSON.stringify(owner) });
    if (path === 'GET /api/tables/t8/files/count') return Promise.resolve({ status: 200, body: JSON.stringify({ total: 2, byField: { f_photos: 2 } }) });
    return Promise.resolve({ status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${path}` } }) });
  });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={photosField} table={jobs} />);
  await openDelete(user);
  const dialog = await screen.findByRole('alertdialog');
  const del = within(dialog).getByRole('button', { name: 'Delete' });
  await user.click(del);
  await vi.waitFor(() => expect(releases).toHaveLength(1));
  expect(del).toHaveAttribute('aria-disabled', 'true');
  expect(del).toHaveFocus();
  await user.click(del);
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'DELETE')).toHaveLength(1);
  releases[0]!();
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Reports depend on this field: Photos only');
  expect(del).not.toHaveAttribute('aria-disabled');
  expect(del).toHaveFocus();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

test('a list held from before whose new read fails adds nothing to the question', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t8/reports': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(reportsKey('t8'), jobReports);
  const user = userEvent.setup();
  renderApp(<FieldMenu field={jobs3.fields[0]!} table={jobs3} />, '/', client);
  await user.click(await screen.findByRole('button', { name: 'Field options for Title' }));
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  await vi.waitFor(() => expect(client.getQueryState(reportsKey('t8'))?.status).toBe('error'));
  expect(client.getQueryData(reportsKey('t8'))).toEqual(jobReports);
  expect(within(screen.getByRole('alertdialog')).getByRole('heading')).toHaveTextContent(/^Delete "Title"\? This can't be undone\.$/);
});

test('a field delete refused twice in the same words is a new alert the second time', async () => {
  const releases: (() => void)[] = [];
  fetchMock.mockResponse((req) => {
    const path = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    if (path === 'DELETE /api/fields/f_jtitle') {
      return new Promise((resolve) => releases.push(() => resolve({ status: 409, body: JSON.stringify({ error: { code: 'conflict', message: 'Reports depend on this field: Photo check' } }) })));
    }
    if (path === 'GET /api/me') return Promise.resolve({ status: 200, body: JSON.stringify(owner) });
    if (path === 'GET /api/tables/t8/reports') return Promise.resolve({ status: 200, body: JSON.stringify(blockingTitle) });
    return Promise.resolve({ status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${path}` } }) });
  });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={jobs.fields[0]!} table={jobs} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Title' }));
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  const dialog = screen.getByRole('alertdialog');
  const del = within(dialog).getByRole('button', { name: 'Delete' });
  await user.click(del);
  await vi.waitFor(() => expect(releases).toHaveLength(1));
  releases[0]!();
  const first = await within(dialog).findByRole('alert');
  await user.click(del);
  await vi.waitFor(() => expect(releases).toHaveLength(2));
  // While the second delete is out the first refusal is not shown; the answer then draws a new alert.
  expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
  releases[1]!();
  const second = await within(dialog).findByRole('alert');
  expect(second).not.toBe(first);
  expect(second).toHaveTextContent('Reports depend on this field: Photo check');
  expect(del).toHaveFocus();
});
