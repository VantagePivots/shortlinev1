import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IMPORT_MESSAGES, type ImportView } from '@shortline/shared/import';
import { App } from '../App';
import { loads } from '../forms/fixtures';
import { mockApi, mockApiGated, owner, renderApp } from '../test-utils';
import type { ImportViewWithSeparator } from './api';
import { loadsImport, newImport } from './fixtures';
import { examplesText } from './ImportMatch';

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Hauling' }] }, 'GET /api/account/members': { body: [] },
  'GET /api/tables/t12': { body: loads }, 'GET /api/imports/imp1': { body: loadsImport },
};
const column = (name: string) => screen.getByRole('group', { name });
const goesInto = (name: string) => within(column(name)).getByLabelText('Goes into') as HTMLSelectElement;
const chosen = (select: HTMLSelectElement) => select.selectedOptions[0]!.textContent;
const sent = (method: string, path: string) => fetchMock.mock.calls.filter((c) => c[1]?.method === method && String(c[0]).endsWith(path)).map((c) => (c[1]?.body ? JSON.parse(String(c[1].body)) : null));
const fieldId = (name: string) => (loadsImport.target as Extract<ImportView['target'], { kind: 'table' }>).fields.find((f) => f.name === name)!.id;

test('each column is a part with examples of its values and where it goes, matched already where its name is a field\'s; fields that take no column say why; the first lines are shown', async () => {
  mockApi(base);
  renderApp(<App />, '/imports/imp1');
  expect(await screen.findByRole('heading', { name: 'Match columns' })).toBeInTheDocument();
  expect(['Ticket', 'Date', 'Farm Unit', 'Truck', 'Gross', 'Tare', 'Net', 'Unit'].map((name) => chosen(goesInto(name))))
    .toEqual(['Ticket', 'Date', 'Farm unit (required)', 'Truck (required)', 'Gross', 'Tare', 'Skip this column', 'Skip this column']);
  expect([...goesInto('Net').options].map((o) => o.textContent))
    .toEqual(['Skip this column', 'Ticket', 'Date', 'Farm unit (required)', 'Truck (required)', 'Gross', 'Tare', 'Notes', 'Paid']);
  expect(within(column('Ticket')).getByText('For example: T-1001, T-1002, T-1003')).toBeInTheDocument();
  expect(within(column('Unit')).getByText('No values in the first lines.')).toBeInTheDocument();
  // A link column says how its text finds the record, the record's name unless another field is chosen.
  const by = within(column('Farm Unit')).getByLabelText('Find the Farm Units record by') as HTMLSelectElement;
  expect([[...by.options].map((o) => o.textContent), chosen(by)]).toEqual([['Its name', 'Name'], 'Its name']);
  expect(within(column('Gross')).queryByLabelText(/^Find the/)).not.toBeInTheDocument();
  expect(screen.getByText("Net can't be imported into: it is calculated.")).toBeInTheDocument();
  expect(screen.getByText("Ticket photo can't be imported into: files can't be imported.")).toBeInTheDocument();
  const lines = screen.getByRole('table', { name: 'First lines of the file' });
  expect(within(lines).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Ticket', 'Date', 'Farm Unit', 'Truck', 'Gross', 'Tare', 'Net', 'Unit']);
  expect(within(lines).getAllByRole('row')).toHaveLength(4);
  // The lines scroll inside their own box, as the grid does, so the page never scrolls sideways.
  expect(lines.closest('.grid-scroll')).not.toBeNull();
});

test('a field goes to one column: chosen for another, it is taken from the first, and the page says so; a required field with no column is said before Check', async () => {
  mockApi(base);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  const status = document.querySelector('.design-actions [role="status"]')!;
  expect(status).toHaveTextContent('');
  await user.selectOptions(goesInto('Unit'), 'Farm unit (required)');
  expect([chosen(goesInto('Unit')), chosen(goesInto('Farm Unit'))]).toEqual(['Farm unit (required)', 'Skip this column']);
  expect(screen.getByText('Farm unit now takes this column; Farm Unit is skipped.').closest('[role="status"]')).not.toBeNull();
  expect(within(column('Unit')).getByLabelText('Find the Farm Units record by')).toBeInTheDocument();
  await user.selectOptions(goesInto('Unit'), 'Skip this column');
  await user.selectOptions(goesInto('Truck'), 'Skip this column');
  expect(status).toHaveTextContent('Farm unit, Truck are required and have no column, so every line will have a problem.');
  for (const name of ['Ticket', 'Date', 'Gross', 'Tare']) await user.selectOptions(goesInto(name), 'Skip this column');
  expect(status).toHaveTextContent('Match at least one column to a field');
  const check = screen.getByRole('button', { name: 'Check' });
  expect(check).toHaveAttribute('aria-disabled', 'true');
  await user.click(check);
  expect(sent('POST', '/check')).toEqual([]);
});

test('Check sends every column with its field and how a link is found; while it is out the page says so and holds the button; then the page moves on', async () => {
  const checked: ImportViewWithSeparator = { ...loadsImport, state: 'checked', check: { ready: 3988, problemLines: 12, first: [], monthFirst: true, rounded: 0 } };
  const routes = { ...base, 'POST /api/imports/imp1/check': { body: checked } };
  const gate = mockApiGated(routes, ['POST /api/imports/imp1/check']);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(within(column('Farm Unit')).getByLabelText('Find the Farm Units record by'), 'Name');
  const check = screen.getByRole('button', { name: 'Check' });
  await user.click(check);
  expect(check).toHaveAttribute('aria-disabled', 'true');
  expect(check).toHaveFocus();
  expect(document.querySelector('.design-actions [role="status"]')).toHaveTextContent('Checking every line...');
  await user.click(check);
  routes['GET /api/imports/imp1'] = { body: checked }; // the server answers the import as checked from now on
  gate('POST /api/imports/imp1/check').release();
  await vi.waitFor(() => expect(screen.queryByRole('heading', { name: 'Match columns' })).not.toBeInTheDocument());
  const unitName = (loadsImport.target as Extract<ImportView['target'], { kind: 'table' }>).fields.find((f) => f.name === 'Farm unit')!.link!.by[1]!.fieldId;
  expect(sent('POST', '/check')).toEqual([{ match: [
    { column: 0, fieldId: fieldId('Ticket'), by: null }, { column: 1, fieldId: fieldId('Date'), by: null }, { column: 2, fieldId: fieldId('Farm unit'), by: unitName },
    { column: 3, fieldId: fieldId('Truck'), by: null }, { column: 4, fieldId: fieldId('Gross'), by: null }, { column: 5, fieldId: fieldId('Tare'), by: null },
    { column: 6, fieldId: null, by: null }, { column: 7, fieldId: null, by: null }] }]);
});

test('a refused check puts each message at its column and the rest in a fresh alert, and nothing chosen changes', async () => {
  mockApi({ ...base, 'POST /api/imports/imp1/check': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { 'match.2': IMPORT_MESSAGES.matchBy, match: IMPORT_MESSAGES.match } } } } });
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(goesInto('Net'), 'Notes');
  await user.click(screen.getByRole('button', { name: 'Check' }));
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent(IMPORT_MESSAGES.match);
  expect(goesInto('Farm Unit')).toHaveAccessibleDescription(IMPORT_MESSAGES.matchBy);
  expect(goesInto('Farm Unit')).toHaveAttribute('aria-invalid', 'true');
  expect(goesInto('Ticket')).not.toHaveAttribute('aria-invalid');
  expect(chosen(goesInto('Net'))).toBe('Notes');
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
});

test('the sheet and the first-line tick read the file again: the controls are held meanwhile, the columns are matched afresh, and the page says so', async () => {
  const unnamed = { ...loadsImport, source: { ...loadsImport.source, firstLineNames: false, lines: 4001, columns: ['Column A', 'Column B', 'Column C', 'Column D', 'Column E', 'Column F', 'Column G', 'Column H'] },
    match: loadsImport.match!.map((m) => ({ ...m, fieldId: null })) };
  const gate = mockApiGated({ ...base, 'PUT /api/imports/imp1/source': { body: unnamed } }, ['PUT /api/imports/imp1/source']);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  const part = screen.getByRole('group', { name: 'The file' });
  const sheet = within(part).getByLabelText('Sheet') as HTMLSelectElement;
  expect([[...sheet.options].map((o) => o.textContent), chosen(sheet)]).toEqual([['Loads', 'Notes'], 'Loads']);
  const tick = within(part).getByLabelText('The first line holds the names of the columns');
  expect(tick).toBeChecked();
  const status = within(part).getByRole('status');
  expect(status).toHaveTextContent('');
  await user.selectOptions(goesInto('Net'), 'Notes');
  await user.click(tick);
  expect(sent('PUT', '/source')).toEqual([{ sheet: 0, firstLineNames: false }]);
  expect(status).toHaveTextContent('Reading the file...');
  expect([tick.getAttribute('aria-disabled'), sheet.getAttribute('aria-disabled')]).toEqual(['true', 'true']);
  expect(tick).toHaveFocus();
  gate('PUT /api/imports/imp1/source').release();
  await vi.waitFor(() => expect(status).toHaveTextContent('The file was read again and its columns matched afresh.'));
  expect(tick).not.toBeChecked();
  expect(chosen(goesInto('Column G'))).toBe('Skip this column');
  expect(screen.getByText('loads 2025.xlsx, 4,001 lines')).toBeInTheDocument();
  // A refusal leaves the import as it is and says why.
  gate('PUT /api/imports/imp1/source').after = { status: 422, body: { error: { code: 'invalid', message: IMPORT_MESSAGES.noLines } } };
  await user.selectOptions(sheet, 'Notes');
  gate('PUT /api/imports/imp1/source').release();
  expect(await within(part).findByRole('alert')).toHaveTextContent(IMPORT_MESSAGES.noLines);
  expect(chosen(sheet)).toBe('Loads');
});

test('Choose another file discards the import and goes back to choosing one for the same table', async () => {
  mockApi({ ...base, 'DELETE /api/imports/imp1': { status: 204 } });
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.click(screen.getByRole('button', { name: 'Choose another file' }));
  expect(await screen.findByRole('heading', { name: 'Import records into Loads' })).toBeInTheDocument();
  expect(sent('DELETE', '/api/imports/imp1')).toEqual([null]);
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Import records into Loads' })).toHaveFocus());
});

test('Choose another file: an import already gone counts as let go; any other failure is said in a fresh alert and the page stays', async () => {
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'DELETE /api/imports/imp1': { status: 503, body: { error: { code: 'busy', message: IMPORT_MESSAGES.busy } } } };
  mockApi(routes);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(goesInto('Net'), 'Notes');
  const another = screen.getByRole('button', { name: 'Choose another file' });
  await user.click(another);
  const first = await within(document.querySelector<HTMLElement>('.design-actions')!).findByRole('alert');
  expect(first).toHaveTextContent(IMPORT_MESSAGES.busy);
  expect(another).toHaveFocus();
  expect(chosen(goesInto('Net'))).toBe('Notes');
  await user.click(another);
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  expect(screen.getByRole('alert')).toHaveTextContent(IMPORT_MESSAGES.busy);
  routes['DELETE /api/imports/imp1'] = { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } };
  await user.click(another);
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Import records into Loads' })).toHaveFocus());
});

test('a CSV file says what its values are separated by, and choosing another reads the file again with it', async () => {
  const csv: ImportViewWithSeparator = { ...loadsImport, source: { ...loadsImport.source, format: 'csv', fileName: 'loads.csv', sheets: [], separator: ',' } };
  const semicolons: ImportViewWithSeparator = { ...csv, source: { ...csv.source, separator: ';', columns: ['Column A'], sample: [['T-1001,10/3/2025']], lines: 4000 },
    match: [{ column: 0, fieldId: null, by: null }] };
  const gate = mockApiGated({ ...base, 'GET /api/imports/imp1': { body: csv }, 'PUT /api/imports/imp1/source': { body: semicolons } }, ['PUT /api/imports/imp1/source']);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  const part = screen.getByRole('group', { name: 'The file' });
  expect(within(part).queryByLabelText('Sheet')).toBeNull();
  expect(within(part).getByText('Values in this file are separated by commas.')).toBeInTheDocument();
  const separator = within(part).getByLabelText('Separated by') as HTMLSelectElement;
  expect([[...separator.options].map((o) => o.textContent), chosen(separator)]).toEqual([['Commas', 'Semicolons', 'Tabs'], 'Commas']);
  await user.selectOptions(separator, 'Semicolons');
  expect(sent('PUT', '/source')).toEqual([{ sheet: 0, firstLineNames: true, separator: ';' }]);
  expect(separator).toHaveAttribute('aria-disabled', 'true');
  expect(within(part).getByLabelText('The first line holds the names of the columns')).toHaveAttribute('aria-disabled', 'true');
  expect(screen.getByRole('button', { name: 'Check' })).toHaveAttribute('aria-disabled', 'true');
  gate('PUT /api/imports/imp1/source').release();
  await vi.waitFor(() => expect(within(part).getByRole('status')).toHaveTextContent('The file was read again and its columns matched afresh.'));
  expect(within(part).getByText('Values in this file are separated by semicolons.')).toBeInTheDocument();
  expect(chosen(separator)).toBe('Semicolons');
  expect(screen.getAllByRole('group').map((g) => g.querySelector('legend')!.textContent)).toEqual(['The file', 'Column A']);
  // The tick reads the file again with the separator it now has.
  gate('PUT /api/imports/imp1/source').release();
  await user.click(within(part).getByLabelText('The first line holds the names of the columns'));
  await vi.waitFor(() => expect(sent('PUT', '/source')).toHaveLength(2));
  expect(sent('PUT', '/source')[1]).toEqual({ sheet: 0, firstLineNames: false, separator: ';' });
});

test('a new table from a file shows how the file is read before its fields are given', async () => {
  mockApi({ ...base, 'GET /api/imports/imp2': { body: newImport } });
  renderApp(<App />, '/imports/imp2');
  expect(await screen.findByRole('heading', { name: 'New table from a file' })).toBeInTheDocument();
  const part = screen.getByRole('group', { name: 'The file' });
  expect(within(part).getByText('Values in this file are separated by commas.')).toBeInTheDocument();
  expect(within(part).getByLabelText('The first line holds the names of the columns')).toBeChecked();
});

test('examples are the first three values that are not empty, each cut as a message repeats a cell', () => {
  expect(examplesText(['', 'a', ' ', 'b', 'c', 'd'])).toBe('For example: a, b, c');
  expect(examplesText(['', ''])).toBe('No values in the first lines.');
  expect(examplesText(['x'.repeat(50)])).toBe(`For example: ${'x'.repeat(40)}…`);
});
