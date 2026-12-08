import { act, fireEvent, screen, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { IMPORT_MESSAGES, type ImportView } from '@shortline/shared/import';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import { App } from '../App';
import { loads } from '../forms/fixtures';
import { mockApi, mockApiGated, owner, renderApp } from '../test-utils';
import { SESSION_ENDED_TITLE } from '../auth/session';
import { IMPORT_UNREAD, importKey, SOURCE_UNSURE } from './api';
import { doneImport, importingImport, loadsImport, newImport } from './fixtures';
import { CHECK_WAITS, CHECKING, DISCARDING, examplesText, KEPT, LEAVE_MATCH } from './ImportMatch';
import { REMATCHED } from './ImportSource';
import { sourceControl, sourceKey } from './sourceControl';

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
  const checked: ImportView = { ...loadsImport, state: 'checked', check: { ready: 3988, problemLines: 12, first: [], monthFirst: true, rounded: 0, automationCount: 0, automations: [] } };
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
  expect(await screen.findByRole('heading', { name: 'Check' })).toBeInTheDocument();
  const unitName = (loadsImport.target as Extract<ImportView['target'], { kind: 'table' }>).fields.find((f) => f.name === 'Farm unit')!.link!.by[1]!.fieldId;
  expect(sent('POST', '/check')).toEqual([{ sourceVersion: 1, match: [
    { column: 0, fieldId: fieldId('Ticket'), by: null }, { column: 1, fieldId: fieldId('Date'), by: null }, { column: 2, fieldId: fieldId('Farm unit'), by: unitName },
    { column: 3, fieldId: fieldId('Truck'), by: null }, { column: 4, fieldId: fieldId('Gross'), by: null }, { column: 5, fieldId: fieldId('Tare'), by: null },
    { column: 6, fieldId: null, by: null }, { column: 7, fieldId: null, by: null }] }]);
});

test('a link whose records\' name is hidden from the person offers no `Its name`: its text names the first way offered, shown and sent', async () => {
  const fields = (loadsImport.target as Extract<ImportView['target'], { kind: 'table' }>).fields.map((f) => (f.id === 'f_unit'
    ? { ...f, link: { tableName: 'Farm Units', by: [{ fieldId: 'f_unit_code', name: 'Code' }, { fieldId: 'f_unit_name', name: 'Name' }] } } : f));
  const hidden: ImportView = { ...loadsImport, target: { ...loadsImport.target, fields } as ImportView['target'] };
  const checked: ImportView = { ...hidden, state: 'checked', check: { ready: 3988, problemLines: 12, first: [], monthFirst: true, rounded: 0, automationCount: 0, automations: [] } };
  const routes = { ...base, 'GET /api/imports/imp1': { body: hidden }, 'POST /api/imports/imp1/check': { body: checked } };
  mockApi(routes);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  // Proposed with no way (`by: null`), and chosen afresh for another column: both show the first way offered.
  const by = within(column('Farm Unit')).getByLabelText('Find the Farm Units record by') as HTMLSelectElement;
  expect([[...by.options].map((o) => o.textContent), chosen(by)]).toEqual([['Code', 'Name'], 'Code']);
  await user.selectOptions(goesInto('Unit'), 'Farm unit (required)');
  expect(chosen(within(column('Unit')).getByLabelText('Find the Farm Units record by') as HTMLSelectElement)).toBe('Code');
  routes['GET /api/imports/imp1'] = { body: checked }; // the server answers the import as checked once Check is pressed
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await screen.findByRole('heading', { name: 'Check' });
  expect(sent('POST', '/check')[0].match.filter((m: { fieldId: string | null }) => m.fieldId === 'f_unit')).toEqual([{ column: 7, fieldId: 'f_unit', by: 'f_unit_code' }]);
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
  expect(sent('PUT', '/source')).toEqual([{ sheet: 0, firstLineNames: false, sourceVersion: 1 }]);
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
  // With a choice made, each press asks first.
  const leaveAnyway = async () => user.click(within(await screen.findByRole('alertdialog', { name: LEAVE_MATCH })).getByRole('button', { name: 'Leave' }));
  await user.click(another);
  await leaveAnyway();
  const first = await within(document.querySelector<HTMLElement>('.design-actions')!).findByRole('alert');
  expect(first).toHaveTextContent(IMPORT_MESSAGES.busy);
  await vi.waitFor(() => expect(another).toHaveFocus());
  expect(chosen(goesInto('Net'))).toBe('Notes');
  await user.click(another);
  await leaveAnyway();
  await vi.waitFor(() => expect(within(document.querySelector<HTMLElement>('.design-actions')!).getByRole('alert')).not.toBe(first));
  expect(within(document.querySelector<HTMLElement>('.design-actions')!).getByRole('alert')).toHaveTextContent(IMPORT_MESSAGES.busy);
  routes['DELETE /api/imports/imp1'] = { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } };
  await user.click(another);
  await leaveAnyway();
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Import records into Loads' })).toHaveFocus());
});

test('a CSV file says what its values are separated by, and choosing another reads the file again with it', async () => {
  const csv: ImportView = { ...loadsImport, source: { ...loadsImport.source, format: 'csv', fileName: 'loads.csv', sheets: [], separator: ',' } };
  const semicolons: ImportView = { ...csv, sourceVersion: 2, source: { ...csv.source, separator: ';', columns: ['Column A'], sample: [['T-1001,10/3/2025']], lines: 4000 },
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
  expect(sent('PUT', '/source')).toEqual([{ sheet: 0, firstLineNames: true, separator: ';', sourceVersion: 1 }]);
  expect(separator).toHaveAttribute('aria-disabled', 'true');
  expect(within(part).getByLabelText('The first line holds the names of the columns')).toHaveAttribute('aria-disabled', 'true');
  expect(screen.getByRole('button', { name: 'Check' })).toHaveAttribute('aria-disabled', 'true');
  gate('PUT /api/imports/imp1/source').release();
  await vi.waitFor(() => expect(within(part).getByRole('status')).toHaveTextContent('The file was read again and its columns matched afresh.'));
  expect(within(part).getByText('Values in this file are separated by semicolons.')).toBeInTheDocument();
  expect(chosen(separator)).toBe('Semicolons');
  expect(screen.getAllByRole('group').map((g) => g.querySelector('legend')!.textContent)).toEqual(['The file', 'Column A']);
  // The tick reads the file again with the separator it now has, for the reading the page now holds.
  gate('PUT /api/imports/imp1/source').release();
  await user.click(within(part).getByLabelText('The first line holds the names of the columns'));
  await vi.waitFor(() => expect(sent('PUT', '/source')).toHaveLength(2));
  expect(sent('PUT', '/source')[1]).toEqual({ sheet: 0, firstLineNames: false, separator: ';', sourceVersion: 2 });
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

const listStatus = () => document.querySelector('.import-match > [role="status"]')!;
const testClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const COLUMNS = ['Ticket', 'Date', 'Farm Unit', 'Truck', 'Gross', 'Tare', 'Net', 'Unit'];
/** The same file with its columns the other way round, each proposed to the field of its name. */
const reversed: ImportView = { ...loadsImport, source: { ...loadsImport.source, columns: [...COLUMNS].reverse(), sample: loadsImport.source.sample.map((l) => [...l].reverse()) },
  match: [...loadsImport.match!].reverse().map((m, column) => ({ ...m, column })) };

test('another source under the import, however it got there, makes the match again for its columns: choices are kept by name, never by place', async () => {
  mockApi(base);
  const client = testClient();
  renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(goesInto('Net'), 'Notes');
  await user.selectOptions(goesInto('Ticket'), 'Skip this column');
  // Not through the page's own read of the file: a read of the import elsewhere brought another source.
  client.setQueryData(importKey('imp1'), reversed);
  await vi.waitFor(() => expect(within(screen.getByRole('table', { name: 'First lines of the file' })).getAllByRole('columnheader')[0]).toHaveTextContent('Unit'));
  expect(listStatus()).toHaveTextContent(KEPT);
  expect(['Unit', 'Net', 'Ticket', 'Date'].map((name) => chosen(goesInto(name)))).toEqual(['Skip this column', 'Notes', 'Skip this column', 'Date']);
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await vi.waitFor(() => expect(sent('POST', '/check')).toHaveLength(1));
  expect(sent('POST', '/check')[0]).toEqual({ sourceVersion: 1, match: [
    { column: 0, fieldId: null, by: null }, { column: 1, fieldId: 'f_notes', by: null }, { column: 2, fieldId: 'f_tare', by: null }, { column: 3, fieldId: 'f_gross', by: null },
    { column: 4, fieldId: 'f_truck', by: null }, { column: 5, fieldId: 'f_unit', by: null }, { column: 6, fieldId: 'f_date', by: null }, { column: 7, fieldId: null, by: null }] });
});

test('a read of the import still out when the file is read again does not put the old source back', async () => {
  const unnamed: ImportView = { ...loadsImport, source: { ...loadsImport.source, firstLineNames: false, columns: COLUMNS.map((_, i) => `Column ${'ABCDEFGH'[i]}`) },
    match: loadsImport.match!.map((m) => ({ ...m, fieldId: null })) };
  const gate = mockApiGated({ ...base, 'PUT /api/imports/imp1/source': { body: unnamed } }, ['GET /api/imports/imp1']);
  gate('GET /api/imports/imp1').release();
  const client = testClient();
  renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  void client.invalidateQueries({ queryKey: importKey('imp1') });
  await vi.waitFor(() => expect(fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/imports/imp1') && (c[1]?.method ?? 'GET') === 'GET')).toHaveLength(2));
  const part = screen.getByRole('group', { name: 'The file' });
  await user.click(within(part).getByLabelText('The first line holds the names of the columns'));
  await vi.waitFor(() => expect(within(part).getByRole('status')).toHaveTextContent('The file was read again and its columns matched afresh.'));
  gate('GET /api/imports/imp1').release();
  // The old answer, had it landed, would have brought the named columns back.
  await vi.waitFor(() => expect(client.getQueryState(importKey('imp1'))!.fetchStatus).toBe('idle'));
  expect(client.getQueryData<ImportView>(importKey('imp1'))!.source.columns[0]).toBe('Column A');
  expect(screen.queryByRole('group', { name: 'Ticket' })).toBeNull();
  expect(goesInto('Column A')).toBeInTheDocument();
});

test('the file read again with the same names keeps the choices the person made, which win over what is proposed; with none kept the page says the columns were matched afresh', async () => {
  const notesSheet: ImportView = { ...loadsImport, source: { ...loadsImport.source, sheet: 1 },
    match: loadsImport.match!.map((m) => (m.column === 0 ? { ...m, fieldId: 'f_notes' } : m)) };
  const unnamed: ImportView = { ...notesSheet, source: { ...notesSheet.source, firstLineNames: false, columns: COLUMNS.map((_, i) => `Column ${'ABCDEFGH'[i]}`) },
    match: loadsImport.match!.map((m) => ({ ...m, fieldId: null })) };
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'PUT /api/imports/imp1/source': { body: notesSheet } };
  mockApi(routes);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  const part = screen.getByRole('group', { name: 'The file' });
  await user.selectOptions(goesInto('Net'), 'Notes');
  await user.selectOptions(within(part).getByLabelText('Sheet'), 'Notes');
  await vi.waitFor(() => expect(within(part).getByRole('status')).toHaveTextContent(KEPT));
  // The page's own read is said once, by the part that read it.
  expect(listStatus().textContent).toBe('');
  // Net keeps Notes; the proposal of Notes for Ticket gives way to it.
  expect(['Net', 'Ticket', 'Date'].map((name) => chosen(goesInto(name)))).toEqual(['Notes', 'Skip this column', 'Date']);
  routes['PUT /api/imports/imp1/source'] = { body: unnamed };
  await user.click(within(part).getByLabelText('The first line holds the names of the columns'));
  await vi.waitFor(() => expect(within(part).getByRole('status')).toHaveTextContent('The file was read again and its columns matched afresh.'));
  expect(listStatus().textContent).toBe('');
  expect(chosen(goesInto('Column G'))).toBe('Skip this column');
});

test('leaving after a choice was changed asks first; Stay keeps the page and its choices', async () => {
  mockApi(base);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(goesInto('Net'), 'Notes');
  await user.click(screen.getByRole('link', { name: 'Back to Loads' }));
  const ask = await screen.findByRole('alertdialog', { name: LEAVE_MATCH });
  await user.click(within(ask).getByRole('button', { name: 'Stay' }));
  expect(chosen(goesInto('Net'))).toBe('Notes');
  await user.click(screen.getByRole('link', { name: 'Back to Loads' }));
  await user.click(within(await screen.findByRole('alertdialog', { name: LEAVE_MATCH })).getByRole('button', { name: 'Leave' }));
  await vi.waitFor(() => expect(screen.queryByRole('heading', { name: 'Match columns' })).toBeNull());
});

test('while the file is read again Check sends nothing and another change is not taken; a refused read keeps focus and the match', async () => {
  const gate = mockApiGated({ ...base, 'PUT /api/imports/imp1/source': { status: 503, body: { error: { code: 'busy', message: IMPORT_MESSAGES.busy } } } }, ['PUT /api/imports/imp1/source']);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(goesInto('Net'), 'Notes');
  const part = screen.getByRole('group', { name: 'The file' });
  const sheet = within(part).getByLabelText('Sheet') as HTMLSelectElement;
  await user.selectOptions(sheet, 'Notes');
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await user.click(within(part).getByLabelText('The first line holds the names of the columns'));
  expect([sent('POST', '/check'), sent('PUT', '/source')]).toEqual([[], [{ sheet: 1, firstLineNames: true, sourceVersion: 1 }]]);
  await user.click(sheet);
  gate('PUT /api/imports/imp1/source').release();
  expect(await within(part).findByRole('alert')).toHaveTextContent(IMPORT_MESSAGES.busy);
  expect(sheet).toHaveFocus();
  expect([chosen(sheet), chosen(goesInto('Net'))]).toEqual(['Loads', 'Notes']);
});

test('a field taken from a column with a message takes that message away too', async () => {
  mockApi({ ...base, 'POST /api/imports/imp1/check': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { 'match.2': IMPORT_MESSAGES.matchBy } } } } });
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await vi.waitFor(() => expect(goesInto('Farm Unit')).toHaveAttribute('aria-invalid', 'true'));
  await user.selectOptions(goesInto('Unit'), 'Farm unit (required)');
  expect(goesInto('Farm Unit')).not.toHaveAttribute('aria-invalid');
  expect(goesInto('Farm Unit')).not.toHaveAccessibleDescription(IMPORT_MESSAGES.matchBy);
});

test('Choose another file forgets the import it let go', async () => {
  mockApi({ ...base, 'DELETE /api/imports/imp1': { status: 204 } });
  const client = testClient();
  renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.click(screen.getByRole('button', { name: 'Choose another file' }));
  await screen.findByRole('heading', { name: 'Import records into Loads' });
  expect(client.getQueryData(importKey('imp1'))).toBeUndefined();
});

test('a workbook offers no separator, whatever its answer carries', async () => {
  const odd: ImportView = { ...loadsImport, source: { ...loadsImport.source, separator: ',' } };
  mockApi({ ...base, 'GET /api/imports/imp1': { body: odd } });
  renderApp(<App />, '/imports/imp1');
  await screen.findByRole('heading', { name: 'Match columns' });
  const part = screen.getByRole('group', { name: 'The file' });
  expect([within(part).queryByLabelText('Separated by'), within(part).queryByText(/separated by/)]).toEqual([null, null]);
});

test('a session that ends while the file is read again keeps what was asked for, and the read goes again once signed in', async () => {
  const notesSheet: ImportView = { ...loadsImport, source: { ...loadsImport.source, sheet: 1 } };
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'POST /api/auth/login': { body: {} },
    'PUT /api/imports/imp1/source': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } };
  mockApi(routes);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  const part = screen.getByRole('group', { name: 'The file' });
  const sheet = within(part).getByLabelText('Sheet') as HTMLSelectElement;
  await user.selectOptions(sheet, 'Notes');
  const session = await screen.findByRole('dialog', { name: SESSION_ENDED_TITLE });
  expect(within(part).queryByRole('alert')).toBeNull();
  expect(chosen(sheet)).toBe('Notes');
  routes['PUT /api/imports/imp1/source'] = { body: notesSheet };
  await user.type(within(session).getByLabelText('Password'), 'correct horse 1');
  await user.click(within(session).getByRole('button', { name: 'Sign in' }));
  await vi.waitFor(() => expect(within(part).getByRole('status')).toHaveTextContent('The file was read again and its columns matched afresh.'));
  expect(sent('PUT', '/source')).toEqual([{ sheet: 1, firstLineNames: true, sourceVersion: 1 }, { sheet: 1, firstLineNames: true, sourceVersion: 1 }]);
  expect(chosen(sheet)).toBe('Notes');
  expect(sheet).not.toHaveAttribute('aria-disabled');
});

const letters = (n: number) => Array.from({ length: n }, (_, i) => `Column ${'ABCDEFGH'[i]}`);
/** The same workbook's other sheet, read since: its columns the other way round, a newer version of the source. */
const otherSheet: ImportView = { ...reversed, sourceVersion: 2, source: { ...reversed.source, sheet: 1 } };
const getCount = () => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/imports/imp1') && (c[1]?.method ?? 'GET') === 'GET').length;

test('a read of the file again whose answer is lost reads the import again and holds Check until it has: Check then sends choices that fit the source the server holds', async () => {
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'PUT /api/imports/imp1/source': { status: 500, body: { error: { code: 'internal', message: 'Something went wrong' } } } };
  const gate = mockApiGated(routes, ['GET /api/imports/imp1']);
  gate('GET /api/imports/imp1').release();
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(goesInto('Net'), 'Notes');
  // The server read the other sheet, and its answer never came.
  routes['GET /api/imports/imp1'] = { body: otherSheet };
  await user.selectOptions(within(screen.getByRole('group', { name: 'The file' })).getByLabelText('Sheet'), 'Notes');
  await vi.waitFor(() => expect(getCount()).toBe(2));
  const check = screen.getByRole('button', { name: 'Check' });
  expect(check).toHaveAttribute('aria-disabled', 'true');
  await user.click(check);
  expect(sent('POST', '/check')).toEqual([]);
  gate('GET /api/imports/imp1').release();
  await vi.waitFor(() => expect(check).not.toHaveAttribute('aria-disabled'));
  expect(listStatus()).toHaveTextContent(KEPT);
  await user.click(check);
  await vi.waitFor(() => expect(sent('POST', '/check')).toHaveLength(1));
  expect(sent('POST', '/check')[0]).toEqual({ sourceVersion: 2, match: [
    { column: 0, fieldId: null, by: null }, { column: 1, fieldId: 'f_notes', by: null }, { column: 2, fieldId: 'f_tare', by: null }, { column: 3, fieldId: 'f_gross', by: null },
    { column: 4, fieldId: 'f_truck', by: null }, { column: 5, fieldId: 'f_unit', by: null }, { column: 6, fieldId: 'f_date', by: null }, { column: 7, fieldId: 'f_ticket', by: null }] });
});

test('when the import cannot be read again after a lost answer, Check stays held and the part offers to read it again', async () => {
  const failing = { status: 500, body: { error: { code: 'internal', message: 'Something went wrong' } } };
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'PUT /api/imports/imp1/source': failing };
  mockApi(routes);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  routes['GET /api/imports/imp1'] = failing;
  const part = screen.getByRole('group', { name: 'The file' });
  await user.selectOptions(within(part).getByLabelText('Sheet'), 'Notes');
  await within(part).findByText(SOURCE_UNSURE);
  const check = screen.getByRole('button', { name: 'Check' });
  expect(check).toHaveAttribute('aria-disabled', 'true');
  routes['GET /api/imports/imp1'] = { body: otherSheet };
  await user.click(within(part).getByRole('button', { name: 'Try again' }));
  await vi.waitFor(() => expect(check).not.toHaveAttribute('aria-disabled'));
  expect(goesInto('Unit')).toBeInTheDocument();
  expect(within(screen.getByRole('table', { name: 'First lines of the file' })).getAllByRole('columnheader')[0]).toHaveTextContent('Unit');
});

test('Check answered that the file was read again since reads the import again, keeps the surviving choices and says so', async () => {
  const routes: Parameters<typeof mockApi>[0] = { ...base,
    'POST /api/imports/imp1/check': { status: 409, body: { error: { code: 'conflict', message: IMPORT_MESSAGES.sourceChanged } } } };
  mockApi(routes);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(goesInto('Net'), 'Notes');
  routes['GET /api/imports/imp1'] = { body: otherSheet };
  await user.click(screen.getByRole('button', { name: 'Check' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(IMPORT_MESSAGES.sourceChanged);
  expect(within(screen.getByRole('table', { name: 'First lines of the file' })).getAllByRole('columnheader')[0]).toHaveTextContent('Unit');
  expect(chosen(goesInto('Net'))).toBe('Notes');
  expect(sent('POST', '/check')[0]).toMatchObject({ sourceVersion: 1 });
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await vi.waitFor(() => expect(sent('POST', '/check')).toHaveLength(2));
  expect(sent('POST', '/check')[1]).toMatchObject({ sourceVersion: 2, match: expect.arrayContaining([{ column: 1, fieldId: 'f_notes', by: null }]) });
});

test('with the first line not names, a column\'s letter is its place: a choice for Column G is not kept on another sheet', async () => {
  const unnamed: ImportView = { ...loadsImport, source: { ...loadsImport.source, firstLineNames: false, columns: letters(8) },
    match: loadsImport.match!.map((m) => ({ ...m, fieldId: null })) };
  mockApi({ ...base, 'GET /api/imports/imp1': { body: unnamed }, 'PUT /api/imports/imp1/source': { body: { ...unnamed, sourceVersion: 2, source: { ...unnamed.source, sheet: 1 } } } });
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(goesInto('Column G'), 'Notes');
  const part = screen.getByRole('group', { name: 'The file' });
  await user.selectOptions(within(part).getByLabelText('Sheet'), 'Notes');
  await vi.waitFor(() => expect(within(part).getByRole('status')).toHaveTextContent(REMATCHED));
  expect(chosen(goesInto('Column G'))).toBe('Skip this column');
});

test('a column with a blank name, named by its letter, keeps nothing by it; columns with names of their own still keep theirs', async () => {
  const blank: ImportView = { ...loadsImport, source: { ...loadsImport.source, columns: COLUMNS.map((n, i) => (i === 7 ? 'Column H' : n)) } };
  mockApi({ ...base, 'GET /api/imports/imp1': { body: blank }, 'PUT /api/imports/imp1/source': { body: { ...blank, sourceVersion: 2, source: { ...blank.source, sheet: 1 } } } });
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(goesInto('Column H'), 'Notes');
  await user.selectOptions(goesInto('Ticket'), 'Skip this column');
  const part = screen.getByRole('group', { name: 'The file' });
  await user.selectOptions(within(part).getByLabelText('Sheet'), 'Notes');
  await vi.waitFor(() => expect(within(part).getByRole('status')).toHaveTextContent(KEPT));
  expect([chosen(goesInto('Column H')), chosen(goesInto('Ticket'))]).toEqual(['Skip this column', 'Skip this column']);
});

test('a kept choice of a field no longer offered is not kept, and a link found by a field no longer offered is found by its name: what is shown is what is sent', async () => {
  const target = loadsImport.target as Extract<ImportView['target'], { kind: 'table' }>;
  const fewer: ImportView = { ...loadsImport, sourceVersion: 2, source: { ...loadsImport.source, sheet: 1 },
    target: { ...target, fields: target.fields.filter((f) => f.id !== 'f_notes').map((f) => (f.id === 'f_unit' ? { ...f, link: { ...f.link!, by: f.link!.by.slice(0, 1) } } : f)) } };
  mockApi({ ...base, 'PUT /api/imports/imp1/source': { body: fewer }, 'POST /api/imports/imp1/check': { status: 503, body: { error: { code: 'busy', message: IMPORT_MESSAGES.busy } } } });
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(goesInto('Net'), 'Notes');
  await user.selectOptions(within(column('Farm Unit')).getByLabelText('Find the Farm Units record by'), 'Name');
  const part = screen.getByRole('group', { name: 'The file' });
  await user.selectOptions(within(part).getByLabelText('Sheet'), 'Notes');
  await vi.waitFor(() => expect(within(part).getByRole('status')).toHaveTextContent(/read again/));
  expect([chosen(goesInto('Net')), chosen(within(column('Farm Unit')).getByLabelText('Find the Farm Units record by') as HTMLSelectElement)]).toEqual(['Skip this column', 'Its name']);
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await vi.waitFor(() => expect(sent('POST', '/check')).toHaveLength(1));
  expect(sent('POST', '/check')[0].match.filter((m: { column: number }) => m.column === 2 || m.column === 6))
    .toEqual([{ column: 2, fieldId: 'f_unit', by: null }, { column: 6, fieldId: null, by: null }]);
});

test('column messages of a check answered after the source changed are not drawn on the new columns', async () => {
  const gate = mockApiGated({ ...base, 'POST /api/imports/imp1/check': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { 'match.6': IMPORT_MESSAGES.matchField } } } } }, ['POST /api/imports/imp1/check']);
  const client = testClient();
  renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(goesInto('Net'), 'Notes');
  await user.click(screen.getByRole('button', { name: 'Check' }));
  client.setQueryData(importKey('imp1'), otherSheet);
  await vi.waitFor(() => expect(within(screen.getByRole('table', { name: 'First lines of the file' })).getAllByRole('columnheader')[0]).toHaveTextContent('Unit'));
  gate('POST /api/imports/imp1/check').release();
  await screen.findByRole('alert');
  expect(document.querySelectorAll('[aria-invalid="true"]')).toHaveLength(0);
  expect(screen.queryByText(IMPORT_MESSAGES.matchField)).toBeNull();
});

const failing500 = { status: 500, body: { error: { code: 'internal', message: 'Something went wrong' } } };

test('once the page cannot tell which source the server holds, a refused read of the file again does not free Check: only a read of the import does', async () => {
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'PUT /api/imports/imp1/source': failing500 };
  mockApi(routes);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(goesInto('Net'), 'Notes');
  routes['GET /api/imports/imp1'] = failing500;
  const part = screen.getByRole('group', { name: 'The file' });
  await user.selectOptions(within(part).getByLabelText('Sheet'), 'Notes');
  await within(part).findByText(SOURCE_UNSURE);
  // A stated refusal says only that this read was not made; the one before may have been.
  routes['PUT /api/imports/imp1/source'] = { status: 422, body: { error: { code: 'invalid', message: IMPORT_MESSAGES.noLines } } };
  const tick = within(part).getByLabelText('The first line holds the names of the columns');
  await user.click(tick);
  await vi.waitFor(() => expect(getCount()).toBe(3));
  await vi.waitFor(() => expect(tick).not.toHaveAttribute('aria-disabled'));
  const check = screen.getByRole('button', { name: 'Check' });
  expect(check).toHaveAttribute('aria-disabled', 'true');
  expect(within(part).getByText(SOURCE_UNSURE)).toBeInTheDocument();
  await user.click(check);
  expect(sent('POST', '/check')).toEqual([]);
  routes['GET /api/imports/imp1'] = { body: otherSheet };
  await user.click(within(part).getByRole('button', { name: 'Try again' }));
  await vi.waitFor(() => expect(check).not.toHaveAttribute('aria-disabled'));
  await user.click(check);
  await vi.waitFor(() => expect(sent('POST', '/check')).toHaveLength(1));
  expect(sent('POST', '/check')[0]).toMatchObject({ sourceVersion: 2, match: expect.arrayContaining([{ column: 1, fieldId: 'f_notes', by: null }]) });
});

test('the read of the import after a lost answer is a read of its own: a read already out, answered late with the old source, does not free Check', async () => {
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'PUT /api/imports/imp1/source': failing500 };
  const pending: ((body: unknown) => void)[] = [];
  let holdGets = false;
  fetchMock.mockResponse(async (req) => {
    const key = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    if (key === 'GET /api/imports/imp1' && holdGets) return new Promise((resolve) => { pending.push((body) => resolve({ status: 200, body: JSON.stringify(body) })); });
    const hit = routes[key];
    return hit ? { status: hit.status ?? 200, body: JSON.stringify(hit.body ?? {}) } : { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: key } }) };
  });
  const client = testClient();
  renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(goesInto('Net'), 'Notes');
  holdGets = true;
  void client.invalidateQueries({ queryKey: importKey('imp1') });
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  await user.selectOptions(within(screen.getByRole('group', { name: 'The file' })).getByLabelText('Sheet'), 'Notes');
  // A read of its own goes out after the failure.
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  pending[0]!(loadsImport);
  const check = screen.getByRole('button', { name: 'Check' });
  expect(check).toHaveAttribute('aria-disabled', 'true');
  pending[1]!(otherSheet);
  await vi.waitFor(() => expect(check).not.toHaveAttribute('aria-disabled'));
  await user.click(check);
  await vi.waitFor(() => expect(sent('POST', '/check')).toHaveLength(1));
  expect(sent('POST', '/check')[0]).toMatchObject({ sourceVersion: 2, match: expect.arrayContaining([{ column: 1, fieldId: 'f_notes', by: null }]) });
});

test('a link\'s way of finding its record, no longer offered by the import as now read, is shown and sent as its name', async () => {
  const target = loadsImport.target as Extract<ImportView['target'], { kind: 'table' }>;
  const fewerBy: ImportView = { ...loadsImport,
    target: { ...target, fields: target.fields.map((f) => (f.id === 'f_unit' ? { ...f, link: { ...f.link!, by: f.link!.by.slice(0, 1) } } : f)) } };
  mockApi({ ...base, 'POST /api/imports/imp1/check': { status: 503, body: { error: { code: 'busy', message: IMPORT_MESSAGES.busy } } } });
  const client = testClient();
  renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(within(column('Farm Unit')).getByLabelText('Find the Farm Units record by'), 'Name');
  client.setQueryData(importKey('imp1'), fewerBy);
  await vi.waitFor(() => expect((within(column('Farm Unit')).getByLabelText('Find the Farm Units record by') as HTMLSelectElement).options).toHaveLength(1));
  expect(chosen(within(column('Farm Unit')).getByLabelText('Find the Farm Units record by') as HTMLSelectElement)).toBe('Its name');
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await vi.waitFor(() => expect(sent('POST', '/check')).toHaveLength(1));
  expect(sent('POST', '/check')[0].match[2]).toEqual({ column: 2, fieldId: 'f_unit', by: null });
});

test('a failed check answered just before another source is drawn keeps its alert, which says the check did not go through; its column messages go', async () => {
  const gate = mockApiGated({ ...base, 'POST /api/imports/imp1/check': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { 'match.6': IMPORT_MESSAGES.matchField } } } } }, ['POST /api/imports/imp1/check']);
  const client = testClient();
  renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(goesInto('Net'), 'Notes');
  await user.click(screen.getByRole('button', { name: 'Check' }));
  client.setQueryData(importKey('imp1'), otherSheet);
  gate('POST /api/imports/imp1/check').release();
  await vi.waitFor(() => expect(within(screen.getByRole('table', { name: 'First lines of the file' })).getAllByRole('columnheader')[0]).toHaveTextContent('Unit'));
  expect(await screen.findByRole('alert')).toHaveTextContent(IMPORT_MESSAGES.sourceChanged);
  expect(document.querySelectorAll('[aria-invalid="true"]')).toHaveLength(0);
});

test('the source part\'s words about its own read go when another source arrives from elsewhere', async () => {
  mockApi({ ...base, 'PUT /api/imports/imp1/source': { body: { ...loadsImport, sourceVersion: 2, source: { ...loadsImport.source, sheet: 1 } } } });
  const client = testClient();
  renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  const part = screen.getByRole('group', { name: 'The file' });
  await user.selectOptions(within(part).getByLabelText('Sheet'), 'Notes');
  await vi.waitFor(() => expect(within(part).getByRole('status')).toHaveTextContent(REMATCHED));
  client.setQueryData(importKey('imp1'), otherSheet);
  await vi.waitFor(() => expect(listStatus()).toHaveTextContent(REMATCHED));
  expect(within(part).getByRole('status').textContent).toBe('');
});

const filePart = () => screen.getByRole('group', { name: 'The file' });
const barAlert = () => within(document.querySelector<HTMLElement>('.design-actions')!).queryByRole('alert');
const NOTES_AT_NETS_NEW_PLACE = expect.arrayContaining([{ column: 1, fieldId: 'f_notes', by: null }]);

test('while the source is unsure and a new read of the file is out, Try again is held and reads nothing; when that read\'s answer is lost too, Check stays held until the import has been read', async () => {
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'PUT /api/imports/imp1/source': failing500 };
  const gate = mockApiGated(routes, ['PUT /api/imports/imp1/source', 'GET /api/imports/imp1']);
  // The page's first read, the first read of the file again, and the read of the import after it, go through at once.
  gate('GET /api/imports/imp1').release();
  gate('PUT /api/imports/imp1/source').release();
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(goesInto('Net'), 'Notes');
  routes['GET /api/imports/imp1'] = failing500;
  gate('GET /api/imports/imp1').release();
  await user.selectOptions(within(filePart()).getByLabelText('Sheet'), 'Notes');
  await within(filePart()).findByText(SOURCE_UNSURE);
  const again = within(filePart()).getByRole('button', { name: 'Try again' });
  await vi.waitFor(() => expect(again).not.toHaveAttribute('aria-disabled'));
  // Another read of the file goes out, and stays out.
  await user.click(within(filePart()).getByLabelText('The first line holds the names of the columns'));
  await vi.waitFor(() => expect(sent('PUT', '/source')).toHaveLength(2));
  routes['GET /api/imports/imp1'] = { body: otherSheet };
  expect(again).toHaveAttribute('aria-disabled', 'true');
  const check = screen.getByRole('button', { name: 'Check' });
  await user.click(again);
  await user.click(check);
  expect([getCount(), check.getAttribute('aria-disabled'), sent('POST', '/check')]).toEqual([2, 'true', []]);
  // Its answer is lost as well: the import is read, and Check waits for that read.
  gate('PUT /api/imports/imp1/source').release();
  await vi.waitFor(() => expect(getCount()).toBe(3));
  await user.click(check);
  expect([check.getAttribute('aria-disabled'), sent('POST', '/check')]).toEqual(['true', []]);
  gate('GET /api/imports/imp1').release();
  await vi.waitFor(() => expect(check).not.toHaveAttribute('aria-disabled'));
  expect(within(filePart()).queryByText(SOURCE_UNSURE)).toBeNull();
  await user.click(check);
  await vi.waitFor(() => expect(sent('POST', '/check')).toHaveLength(1));
  expect(sent('POST', '/check')[0]).toMatchObject({ sourceVersion: 2, match: NOTES_AT_NETS_NEW_PLACE });
});

test('leaving while the source is unsure and coming back does not free Check: the import is read first, and when that read fails the page says so with Try again', async () => {
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'PUT /api/imports/imp1/source': failing500 };
  mockApi(routes);
  const client = testClient();
  const first = renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  routes['GET /api/imports/imp1'] = failing500;
  await user.selectOptions(within(filePart()).getByLabelText('Sheet'), 'Notes');
  await within(filePart()).findByText(SOURCE_UNSURE);
  first.unmount();
  renderApp(<App />, '/imports/imp1', client);
  // Drawn from what was read before the answer was lost.
  await screen.findByRole('heading', { name: 'Match columns' });
  const check = screen.getByRole('button', { name: 'Check' });
  expect(check).toHaveAttribute('aria-disabled', 'true');
  await vi.waitFor(() => expect(getCount()).toBe(3));
  await within(filePart()).findByText(SOURCE_UNSURE);
  const again = within(filePart()).getByRole('button', { name: 'Try again' });
  await vi.waitFor(() => expect(again).not.toHaveAttribute('aria-disabled'));
  await user.click(check);
  expect([check.getAttribute('aria-disabled'), sent('POST', '/check')]).toEqual(['true', []]);
  routes['GET /api/imports/imp1'] = { body: otherSheet };
  await user.click(again);
  await vi.waitFor(() => expect(check).not.toHaveAttribute('aria-disabled'));
  await vi.waitFor(() => expect(within(filePart()).getByLabelText('The first line holds the names of the columns')).toHaveFocus());
  await user.click(check);
  await vi.waitFor(() => expect(sent('POST', '/check')).toHaveLength(1));
  expect(sent('POST', '/check')[0]).toMatchObject({ sourceVersion: 2 });
});

test('coming back while the source is unsure reads the import, and once it is read Check goes out for the source the server holds', async () => {
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'PUT /api/imports/imp1/source': failing500 };
  mockApi(routes);
  const client = testClient();
  const first = renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  routes['GET /api/imports/imp1'] = failing500;
  await user.selectOptions(within(filePart()).getByLabelText('Sheet'), 'Notes');
  await within(filePart()).findByText(SOURCE_UNSURE);
  first.unmount();
  routes['GET /api/imports/imp1'] = { body: otherSheet };
  renderApp(<App />, '/imports/imp1', client);
  await screen.findByRole('heading', { name: 'Match columns' });
  const check = screen.getByRole('button', { name: 'Check' });
  await vi.waitFor(() => expect(check).not.toHaveAttribute('aria-disabled'));
  expect(within(filePart()).queryByText(SOURCE_UNSURE)).toBeNull();
  expect(within(screen.getByRole('table', { name: 'First lines of the file' })).getAllByRole('columnheader')[0]).toHaveTextContent('Unit');
  await user.click(check);
  await vi.waitFor(() => expect(sent('POST', '/check')).toHaveLength(1));
  expect(sent('POST', '/check')[0]).toMatchObject({ sourceVersion: 2 });
});

test('leaving while the file is read again and coming back holds Check until that read is answered, and shows what was asked for', async () => {
  const gate = mockApiGated({ ...base, 'PUT /api/imports/imp1/source': { body: otherSheet } }, ['PUT /api/imports/imp1/source']);
  const client = testClient();
  const first = renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(within(filePart()).getByLabelText('Sheet'), 'Notes');
  first.unmount();
  renderApp(<App />, '/imports/imp1', client);
  await screen.findByRole('heading', { name: 'Match columns' });
  const check = screen.getByRole('button', { name: 'Check' });
  const sheet = within(filePart()).getByLabelText('Sheet') as HTMLSelectElement;
  expect([check.getAttribute('aria-disabled'), sheet.getAttribute('aria-disabled'), chosen(sheet)]).toEqual(['true', 'true', 'Notes']);
  await user.click(check);
  expect(sent('POST', '/check')).toEqual([]);
  gate('PUT /api/imports/imp1/source').release();
  await vi.waitFor(() => expect(check).not.toHaveAttribute('aria-disabled'));
  expect(within(screen.getByRole('table', { name: 'First lines of the file' })).getAllByRole('columnheader')[0]).toHaveTextContent('Unit');
  await user.click(check);
  await vi.waitFor(() => expect(sent('POST', '/check')).toHaveLength(1));
  expect(sent('POST', '/check')[0]).toMatchObject({ sourceVersion: 2 });
});

test('an import drawn from memory whose read fails says so over what it shows, with Try again; Check is not held, as nothing says the file was read again', async () => {
  const routes: Parameters<typeof mockApi>[0] = { ...base };
  mockApi(routes);
  const client = testClient();
  const first = renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  first.unmount();
  routes['GET /api/imports/imp1'] = failing500;
  renderApp(<App />, '/imports/imp1', client);
  await screen.findByRole('heading', { name: 'Match columns' });
  const said = await within(filePart()).findByRole('alert');
  expect(said).toHaveTextContent(`${IMPORT_UNREAD} Something went wrong. Try again.`);
  expect(screen.getByRole('button', { name: 'Check' })).not.toHaveAttribute('aria-disabled');
  // A failure again is said again, and the button keeps focus.
  const again = within(filePart()).getByRole('button', { name: 'Try again' });
  await user.click(again);
  await vi.waitFor(() => expect(within(filePart()).getByRole('alert')).not.toBe(said));
  expect(again).toHaveFocus();
  routes['GET /api/imports/imp1'] = { body: loadsImport };
  await user.click(again);
  await vi.waitFor(() => expect(within(filePart()).queryByRole('alert')).toBeNull());
  expect(within(filePart()).getByLabelText('The first line holds the names of the columns')).toHaveFocus();
});

test('an import drawn from memory that is no longer kept says so', async () => {
  const routes: Parameters<typeof mockApi>[0] = { ...base };
  mockApi(routes);
  const client = testClient();
  const first = renderApp(<App />, '/imports/imp1', client);
  await screen.findByRole('heading', { name: 'Match columns' });
  first.unmount();
  routes['GET /api/imports/imp1'] = { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } };
  renderApp(<App />, '/imports/imp1', client);
  expect(await screen.findByText(IMPORT_MESSAGES.gone)).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Match columns' })).toBeNull();
});

test('a check answered as passed after another source arrived is not put over the newer import: the page stays, reads the import again and says the check was for the file as read before', async () => {
  const checked: ImportView = { ...loadsImport, state: 'checked', check: { ready: 3988, problemLines: 12, first: [], monthFirst: true, rounded: 0, automationCount: 0, automations: [] } };
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'POST /api/imports/imp1/check': { body: checked } };
  const gate = mockApiGated(routes, ['POST /api/imports/imp1/check']);
  const client = testClient();
  renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(goesInto('Net'), 'Notes');
  const check = screen.getByRole('button', { name: 'Check' });
  await user.click(check);
  routes['GET /api/imports/imp1'] = { body: otherSheet };
  // The answer is dealt with before the page has drawn the source that arrived.
  client.setQueryData(importKey('imp1'), otherSheet);
  gate('POST /api/imports/imp1/check').release();
  await vi.waitFor(() => expect(barAlert()).toHaveTextContent(IMPORT_MESSAGES.sourceChanged));
  expect(screen.getByRole('heading', { name: 'Match columns' })).toBeInTheDocument();
  expect(getCount()).toBe(2);
  expect(client.getQueryData<ImportView>(importKey('imp1'))).toMatchObject({ state: 'uploaded', sourceVersion: 2 });
  await vi.waitFor(() => expect(check).not.toHaveAttribute('aria-disabled'));
  expect(chosen(goesInto('Net'))).toBe('Notes');
  await user.click(check);
  await vi.waitFor(() => expect(sent('POST', '/check')).toHaveLength(2));
  expect(sent('POST', '/check').map((body) => body.sourceVersion)).toEqual([1, 2]);
});

test('a check that passes after its page was left is kept, and moves nobody from where they went', async () => {
  const checked: ImportView = { ...loadsImport, state: 'checked', check: { ready: 3988, problemLines: 12, first: [], monthFirst: true, rounded: 0, automationCount: 0, automations: [] } };
  const gate = mockApiGated({ ...base, 'POST /api/imports/imp1/check': { body: checked } }, ['POST /api/imports/imp1/check']);
  const client = testClient();
  renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await user.click(screen.getByRole('link', { name: 'Shortline' }));
  expect(await screen.findByRole('heading', { name: 'Your apps' })).toBeInTheDocument();
  gate('POST /api/imports/imp1/check').release();
  await vi.waitFor(() => expect(client.getQueryData<ImportView>(importKey('imp1'))?.state).toBe('checked'));
  expect(screen.getByRole('heading', { name: 'Your apps' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Check' })).toBeNull();
});

test('a page come back to while an earlier visit\'s check is out takes it over: it says Checking, and when the check passes it moves to the check', async () => {
  const checked: ImportView = { ...loadsImport, state: 'checked', check: { ready: 3988, problemLines: 12, first: [], monthFirst: true, rounded: 0, automationCount: 0, automations: [] } };
  const routes = { ...base, 'POST /api/imports/imp1/check': { body: checked } };
  const gate = mockApiGated(routes, ['POST /api/imports/imp1/check']);
  const client = testClient();
  const first = renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.click(screen.getByRole('button', { name: 'Check' }));
  first.unmount();
  renderApp(<App />, '/imports/imp1', client);
  await screen.findByRole('heading', { name: 'Match columns' });
  // The check sent before is still out: another cannot go out beside it, and the page says what is out.
  const check = screen.getByRole('button', { name: 'Check' });
  expect(check).toHaveAttribute('aria-disabled', 'true');
  expect(document.querySelector('.design-actions [role="status"]')).toHaveTextContent(CHECKING);
  await user.click(check);
  routes['GET /api/imports/imp1'] = { body: checked };
  gate('POST /api/imports/imp1/check').release();
  const heading = await screen.findByRole('heading', { name: 'Check' });
  await vi.waitFor(() => expect(heading).toHaveFocus());
  expect(client.getQueryData<ImportView>(importKey('imp1'))?.state).toBe('checked');
  expect(sent('POST', '/check')).toHaveLength(1);
});

test('a page come back to while an earlier visit\'s check is out says what came of it as if it had pressed: a refusal\'s messages at their columns', async () => {
  const gate = mockApiGated({ ...base, 'POST /api/imports/imp1/check': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { 'match.4': IMPORT_MESSAGES.matchField } } } } }, ['POST /api/imports/imp1/check']);
  const client = testClient();
  const first = renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.click(screen.getByRole('button', { name: 'Check' }));
  first.unmount();
  renderApp(<App />, '/imports/imp1', client);
  await screen.findByRole('heading', { name: 'Match columns' });
  // The page drawn has taken the check over (its effects ran) before the answer comes.
  await act(() => vi.waitFor(() => expect(sourceControl(client, loadsImport).state().out).toMatchObject({ what: 'check', orphan: false })));
  await act(async () => { gate('POST /api/imports/imp1/check').release(); });
  await act(() => vi.waitFor(() => expect(within(column('Gross')).getByText(IMPORT_MESSAGES.matchField)).toBeInTheDocument()));
  expect(screen.getByRole('button', { name: 'Check' })).not.toHaveAttribute('aria-disabled');
});

test('P-h: with two copies of the page drawn, leaving one does not silence the other: its check passes and it moves to the check', async () => {
  const checked: ImportView = { ...loadsImport, state: 'checked', check: { ready: 3988, problemLines: 12, first: [], monthFirst: true, rounded: 0, automationCount: 0, automations: [] } };
  const gate = mockApiGated({ ...base, 'POST /api/imports/imp1/check': { body: checked } }, ['POST /api/imports/imp1/check']);
  const client = testClient();
  const a = renderApp(<App />, '/imports/imp1', client);
  await screen.findByRole('heading', { name: 'Match columns' });
  const b = renderApp(<App />, '/imports/imp1', client);
  await within(b.container).findByRole('heading', { name: 'Match columns' });
  const user = userEvent.setup();
  await user.click(within(b.container).getByRole('button', { name: 'Check' }));
  a.unmount();
  gate('POST /api/imports/imp1/check').release();
  await within(b.container).findByRole('heading', { name: 'Check' });
  expect(sent('POST', '/check')).toHaveLength(1);
});

test('a check answered by a page that is not the server\'s (an HTML 408) may have been made: the import is read before Check is free, and the failure is said', async () => {
  let read: ImportView = loadsImport;
  fetchMock.mockResponse(async (req) => {
    const key = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    if (key === 'GET /api/me') return JSON.stringify(owner);
    if (key === 'GET /api/apps') return JSON.stringify([{ id: 'app1', name: 'Hauling' }]);
    if (key === 'GET /api/account/members') return JSON.stringify([]);
    if (key === 'GET /api/tables/t12') return JSON.stringify(loads);
    if (key === 'GET /api/imports/imp1') return JSON.stringify(read);
    if (key === 'POST /api/imports/imp1/check') return { status: 408, body: '<html><body>Request Timeout</body></html>' };
    return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${key}` } }) };
  });
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  const reads = () => sent('GET', '/api/imports/imp1').length;
  const before = reads();
  // Meanwhile the file was read as its other sheet elsewhere: the read of the import brings it.
  read = otherSheet;
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await vi.waitFor(() => expect(reads()).toBe(before + 1));
  await vi.waitFor(() => expect(within(filePart()).getByLabelText('Sheet')).toHaveValue('1'));
  await vi.waitFor(() => expect(barAlert()).toHaveTextContent('Something went wrong. Try again.'));
  expect(screen.getByRole('button', { name: 'Check' })).not.toHaveAttribute('aria-disabled');
});

test('a read of the import refused because the session ended is made again by itself once signed in, and that read frees Check', async () => {
  // Reads of the import counted as they are sent and answered, so the test sees how many go out and how many at once.
  let read: () => { status: number; body: string } = () => ({ status: 200, body: JSON.stringify(loadsImport) });
  let out = 0;
  let most = 0;
  let sentAfter = 0;
  let counting = false;
  fetchMock.mockResponse(async (req) => {
    const key = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    if (key === 'GET /api/me') return JSON.stringify(owner);
    if (key === 'GET /api/apps') return JSON.stringify([{ id: 'app1', name: 'Hauling' }]);
    if (key === 'GET /api/account/members') return JSON.stringify([]);
    if (key === 'GET /api/tables/t12') return JSON.stringify(loads);
    if (key === 'POST /api/auth/login') return JSON.stringify({});
    if (key === 'PUT /api/imports/imp1/source') return { status: 500, body: JSON.stringify({ error: { code: 'internal', message: 'Something went wrong' } }) };
    if (key === 'GET /api/imports/imp1') {
      if (counting) sentAfter += 1;
      // Out until answered, or until the app lets it go (a read the page's own read replaces).
      out += 1;
      most = Math.max(most, out);
      let done = false;
      const finish = () => { if (!done) { done = true; out -= 1; } };
      req.signal.addEventListener('abort', finish);
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
      finish();
      return read();
    }
    return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${key}` } }) };
  });
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  read = () => ({ status: 401, body: JSON.stringify({ error: { code: 'unauthenticated', message: 'Sign in again' } }) });
  // The answer to reading the file again is lost; the read of the import that follows meets an ended session.
  await user.selectOptions(within(filePart()).getByLabelText('Sheet'), 'Notes');
  const dialog = await screen.findByRole('dialog', { name: SESSION_ENDED_TITLE });
  const check = screen.getByRole('button', { name: 'Check', hidden: true });
  expect(check).toHaveAttribute('aria-disabled', 'true');
  read = () => ({ status: 200, body: JSON.stringify(otherSheet) });
  counting = true;
  most = 0;
  await user.type(within(dialog).getByLabelText('Password'), 'pw');
  await user.click(within(dialog).getByRole('button', { name: 'Sign in' }));
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await vi.waitFor(() => expect(check).not.toHaveAttribute('aria-disabled'));
  // The app's own read again of what failed while signed out is let go for the page's: two sent, one at a time.
  expect([sentAfter, most]).toEqual([2, 1]);
  expect(within(filePart()).queryByText(SOURCE_UNSURE)).toBeNull();
  expect(within(filePart()).getByLabelText('Sheet')).toHaveValue('1');
});

test('a cache cleared while the page is drawn with a check out does not leave it waiting on that check: it draws again as a first draw would', async () => {
  const gate = mockApiGated({ ...base, 'POST /api/imports/imp1/check': { body: { ...loadsImport, state: 'checked' } } }, ['POST /api/imports/imp1/check']);
  const client = testClient();
  renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  const check = screen.getByRole('button', { name: 'Check' });
  await user.click(check);
  expect(document.querySelector('.design-actions [role="status"]')).toHaveTextContent(CHECKING);
  act(() => client.clear());
  await vi.waitFor(() => expect(check).not.toHaveAttribute('aria-disabled'));
  expect(document.querySelector('.design-actions [role="status"]')).not.toHaveTextContent(CHECKING);
  await act(async () => { gate('POST /api/imports/imp1/check').release(); });
  expect(client.getQueryData(importKey('imp1'))).toBeUndefined();
});

test('when the import cannot be read after a check was answered that the file was read again, Check is held and the part offers to read it again', async () => {
  const routes: Parameters<typeof mockApi>[0] = { ...base,
    'POST /api/imports/imp1/check': { status: 409, body: { error: { code: 'conflict', message: IMPORT_MESSAGES.sourceChanged } } } };
  mockApi(routes);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(goesInto('Net'), 'Notes');
  routes['GET /api/imports/imp1'] = failing500;
  const check = screen.getByRole('button', { name: 'Check' });
  await user.click(check);
  await within(filePart()).findByText(SOURCE_UNSURE);
  await vi.waitFor(() => expect(barAlert()).toHaveTextContent(IMPORT_MESSAGES.sourceChanged));
  await user.click(check);
  expect([check.getAttribute('aria-disabled'), sent('POST', '/check')]).toEqual(['true', [expect.objectContaining({ sourceVersion: 1 })]]);
  routes['GET /api/imports/imp1'] = { body: otherSheet };
  await user.click(within(filePart()).getByRole('button', { name: 'Try again' }));
  await vi.waitFor(() => expect(check).not.toHaveAttribute('aria-disabled'));
  await user.click(check);
  await vi.waitFor(() => expect(sent('POST', '/check')).toHaveLength(2));
  expect(sent('POST', '/check')[1]).toMatchObject({ sourceVersion: 2, match: NOTES_AT_NETS_NEW_PLACE });
});

test('Check pressed before the page has drawn a source that arrived sends nothing: the press was for the columns then shown', async () => {
  mockApi({ ...base, 'POST /api/imports/imp1/check': { status: 503, body: { error: { code: 'busy', message: IMPORT_MESSAGES.busy } } } });
  const client = testClient();
  renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  const check = screen.getByRole('button', { name: 'Check' });
  client.setQueryData(importKey('imp1'), otherSheet);
  fireEvent.click(check);
  await vi.waitFor(() => expect(within(screen.getByRole('table', { name: 'First lines of the file' })).getAllByRole('columnheader')[0]).toHaveTextContent('Unit'));
  expect(sent('POST', '/check')).toEqual([]);
  await user.click(check);
  await vi.waitFor(() => expect(sent('POST', '/check')).toHaveLength(1));
  expect(sent('POST', '/check')[0]).toMatchObject({ sourceVersion: 2 });
});

test('when another source arrives, an alert that is not of a check then out goes: a failed Choose another file, and a check that failed before', async () => {
  const busy = { status: 503, body: { error: { code: 'busy', message: IMPORT_MESSAGES.busy } } };
  mockApi({ ...base, 'DELETE /api/imports/imp1': busy, 'POST /api/imports/imp1/check': busy,
    'PUT /api/imports/imp1/source': { body: { ...loadsImport, sourceVersion: 2, source: { ...loadsImport.source, sheet: 1 } } } });
  const client = testClient();
  renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.click(screen.getByRole('button', { name: 'Choose another file' }));
  await vi.waitFor(() => expect(barAlert()).toHaveTextContent(IMPORT_MESSAGES.busy));
  // The page's own read of the file brings another source.
  await user.selectOptions(within(filePart()).getByLabelText('Sheet'), 'Notes');
  await vi.waitFor(() => expect(within(filePart()).getByRole('status')).toHaveTextContent(REMATCHED));
  expect(barAlert()).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await vi.waitFor(() => expect(barAlert()).toHaveTextContent(IMPORT_MESSAGES.busy));
  // So does a source from elsewhere.
  client.setQueryData(importKey('imp1'), otherSheet);
  await vi.waitFor(() => expect(listStatus()).toHaveTextContent(REMATCHED));
  expect(barAlert()).toBeNull();
});

test('a read of the file again answered by a page that is not the server\'s (an HTML 408) is taken as a lost answer: the import is read again', async () => {
  const otherSheet: ImportView = { ...loadsImport, sourceVersion: 2, source: { ...loadsImport.source, sheet: 1 } };
  let read: ImportView = loadsImport;
  fetchMock.mockResponse(async (req) => {
    const key = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    if (key === 'GET /api/me') return JSON.stringify(owner);
    if (key === 'GET /api/apps') return JSON.stringify([{ id: 'app1', name: 'Hauling' }]);
    if (key === 'GET /api/account/members') return JSON.stringify([]);
    if (key === 'GET /api/tables/t12') return JSON.stringify(loads);
    if (key === 'GET /api/imports/imp1') return JSON.stringify(read);
    if (key === 'PUT /api/imports/imp1/source') return { status: 408, body: '<html><body>Request Timeout</body></html>' };
    return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${key}` } }) };
  });
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  const reads = () => sent('GET', '/api/imports/imp1').length;
  const before = reads();
  // The server read the other sheet; what came back was a proxy's page.
  read = otherSheet;
  await user.selectOptions(within(screen.getByRole('group', { name: 'The file' })).getByLabelText('Sheet'), 'Notes');
  await vi.waitFor(() => expect(reads()).toBe(before + 1));
  await vi.waitFor(() => expect(within(screen.getByRole('group', { name: 'The file' })).getByLabelText('Sheet')).toHaveValue('1'));
});

test('an import its uploader\'s role may no longer add from is said in the server\'s words, with the way back and no Try again that cannot work', async () => {
  const refused = { status: 403, body: { error: { code: 'forbidden', message: ROLE_MESSAGES.cantAdd } } };
  mockApi({ ...base, 'GET /api/imports/imp1': refused });
  const first = renderApp(<App />, '/imports/imp1');
  expect(await screen.findByRole('alert')).toHaveTextContent(ROLE_MESSAGES.cantAdd);
  expect(screen.getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/apps');
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  first.unmount();
  // Read before, and refused now: the page drawn before gives way, and the way back is to its table.
  const client = testClient();
  client.setQueryData(importKey('imp1'), loadsImport);
  renderApp(<App />, '/imports/imp1', client);
  expect(await screen.findByRole('alert')).toHaveTextContent(ROLE_MESSAGES.cantAdd);
  expect(screen.getByRole('link', { name: 'Back to Loads' })).toHaveAttribute('href', '/tables/t12');
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Check' })).toBeNull();
});

test('coming back from the check page, the match sent with Check is the person\'s own: another sheet keeps every choice it can, and leaving with nothing changed asks nothing', async () => {
  // The person sent Net to Notes and skipped Ticket; the check page showed the wrong sheet, and she came back.
  const sentMatch = loadsImport.match!.map((m) => (m.column === 6 ? { ...m, fieldId: 'f_notes' } : m.column === 0 ? { ...m, fieldId: null } : m));
  const checked: ImportView = { ...loadsImport, state: 'checked', match: sentMatch, check: { ready: 3988, problemLines: 12, first: [], monthFirst: false, rounded: 0, automationCount: 0, automations: [] } };
  const notesSheet: ImportView = { ...loadsImport, sourceVersion: 2, source: { ...loadsImport.source, sheet: 1 } };
  mockApi({ ...base, 'GET /api/imports/imp1': { body: checked }, 'PUT /api/imports/imp1/source': { body: notesSheet } });
  const client = testClient();
  const first = renderApp(<App />, '/imports/imp1', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  expect(['Net', 'Ticket'].map((name) => chosen(goesInto(name)))).toEqual(['Notes', 'Skip this column']);
  // Nothing changed since the check: the way back goes straight through.
  await user.click(screen.getByRole('link', { name: 'Back to Loads' }));
  await vi.waitFor(() => expect(screen.queryByRole('heading', { name: 'Match columns' })).toBeNull());
  expect(screen.queryByRole('alertdialog')).toBeNull();
  first.unmount();
  renderApp(<App />, '/imports/imp1', client);
  await screen.findByRole('heading', { name: 'Match columns' });
  const part = screen.getByRole('group', { name: 'The file' });
  await user.selectOptions(within(part).getByLabelText('Sheet'), 'Notes');
  await vi.waitFor(() => expect(within(part).getByRole('status')).toHaveTextContent(KEPT));
  expect(['Net', 'Ticket', 'Date'].map((name) => chosen(goesInto(name)))).toEqual(['Notes', 'Skip this column', 'Date']);
});

describe('the match in the making, kept by the tab', () => {
  const reload = (first: { unmount(): void }) => {
    first.unmount();
    // A reload: the page and its memory are gone; only the tab's own storage is left.
    return renderApp(<App />, '/imports/imp1', testClient());
  };
  const storedText = () => Object.values({ ...sessionStorage }).join('');
  /** What of the file is in the text: its columns' names, a cell of its first lines, its name. */
  const fileIn = (text: string) => [...loadsImport.source.columns, 'T-1001', 'North 40', 'loads 2025'].filter((part) => text.includes(part));

  test('after a check too, what is kept holds no column\'s name, no cell and not the file\'s name', async () => {
    const checked: ImportView = { ...loadsImport, state: 'checked', check: { ready: 3988, problemLines: 12, first: [], monthFirst: false, rounded: 0, automationCount: 0, automations: [] } };
    mockApi({ ...base, 'GET /api/imports/imp1': { body: checked } });
    renderApp(<App />, '/imports/imp1', testClient());
    const user = userEvent.setup();
    await screen.findByRole('heading', { name: 'Match columns' });
    await user.selectOptions(goesInto('Net'), 'Notes');
    expect(sessionStorage.length).toBe(1);
    expect(fileIn(storedText())).toEqual([]);
  });

  test('a write the browser refuses removes what was kept before, so a reload does not bring back older choices', async () => {
    const routes: Parameters<typeof mockApi>[0] = { ...base };
    mockApi(routes);
    const first = renderApp(<App />, '/imports/imp1', testClient());
    const user = userEvent.setup();
    await screen.findByRole('heading', { name: 'Match columns' });
    await user.selectOptions(goesInto('Net'), 'Notes');
    expect(sessionStorage.length).toBe(1);
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    try {
      await user.selectOptions(goesInto('Ticket'), 'Skip this column');
      expect(sessionStorage.length).toBe(0);
    } finally {
      spy.mockRestore();
    }
    reload(first);
    await screen.findByRole('heading', { name: 'Match columns' });
    expect(['Net', 'Ticket'].map((name) => chosen(goesInto(name)))).toEqual(['Skip this column', 'Ticket']);
  });

  test('what was kept in the form used before, which may hold the columns\' names, is dropped when met, not put back', async () => {
    sessionStorage.setItem('shortline.importChoices.imp1', JSON.stringify({ source: sourceKey(loadsImport), choices: { entries: [{ column: 6, fieldId: 'f_notes', by: null }] } }));
    mockApi(base);
    renderApp(<App />, '/imports/imp1', testClient());
    await screen.findByRole('heading', { name: 'Match columns' });
    expect(chosen(goesInto('Net'))).toBe('Skip this column');
    expect(sessionStorage.length).toBe(0);
  });

  test('signing out lets it go', async () => {
    mockApi({ ...base, 'POST /api/auth/logout': { status: 204 } });
    renderApp(<App />, '/imports/imp1', testClient());
    const user = userEvent.setup();
    await screen.findByRole('heading', { name: 'Match columns' });
    await user.selectOptions(goesInto('Net'), 'Notes');
    expect(sessionStorage.length).toBe(1);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    await user.click(within(await screen.findByRole('alertdialog', { name: LEAVE_MATCH })).getByRole('button', { name: 'Leave' }));
    await vi.waitFor(() => expect(sessionStorage.length).toBe(0));
  });

  test('another person signing in on the tab lets it go', async () => {
    mockApi(base);
    const first = renderApp(<App />, '/imports/imp1', testClient());
    const user = userEvent.setup();
    await screen.findByRole('heading', { name: 'Match columns' });
    await user.selectOptions(goesInto('Net'), 'Notes');
    expect(sessionStorage.length).toBe(1);
    first.unmount();
    mockApi({ ...base, 'GET /api/me': { body: { ...owner, userId: 'u2', email: 'sam@example.com' } } });
    renderApp(<App />, '/', testClient());
    await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/api/me'))).toBe(true));
    await vi.waitFor(() => expect(sessionStorage.length).toBe(0));
  });

  test('comes back after a reload, with the leave question, and goes once Check takes it', async () => {
    const checked: ImportView = { ...loadsImport, state: 'checked', check: { ready: 3988, problemLines: 12, first: [], monthFirst: false, rounded: 0, automationCount: 0, automations: [] } };
    const routes: Parameters<typeof mockApi>[0] = { ...base, 'POST /api/imports/imp1/check': { body: checked } };
    mockApi(routes);
    const first = renderApp(<App />, '/imports/imp1', testClient());
    const user = userEvent.setup();
    await screen.findByRole('heading', { name: 'Match columns' });
    await user.selectOptions(goesInto('Net'), 'Notes');
    await user.selectOptions(goesInto('Unit'), 'Farm unit (required)');
    await user.selectOptions(within(column('Unit')).getByLabelText('Find the Farm Units record by'), 'Name');
    await user.selectOptions(goesInto('Ticket'), 'Skip this column');
    // Nothing of the file is kept: only which field each column goes to.
    expect(fileIn(storedText())).toEqual([]);
    expect(storedText().includes('f_notes')).toBe(true);
    reload(first);
    await screen.findByRole('heading', { name: 'Match columns' });
    expect(['Net', 'Unit', 'Farm Unit', 'Ticket', 'Date'].map((name) => chosen(goesInto(name))))
      .toEqual(['Notes', 'Farm unit (required)', 'Skip this column', 'Skip this column', 'Date']);
    expect(chosen(within(column('Unit')).getByLabelText('Find the Farm Units record by') as HTMLSelectElement)).toBe('Name');
    await user.click(screen.getByRole('link', { name: 'Back to Loads' }));
    await user.click(within(await screen.findByRole('alertdialog', { name: LEAVE_MATCH })).getByRole('button', { name: 'Stay' }));
    routes['GET /api/imports/imp1'] = { body: checked };
    await user.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByRole('heading', { name: 'Check' });
    expect(sent('POST', '/check')[0].match.filter((m: { column: number }) => [0, 6, 7].includes(m.column)))
      .toEqual([{ column: 0, fieldId: null, by: null }, { column: 6, fieldId: 'f_notes', by: null }, { column: 7, fieldId: 'f_unit', by: 'f_unit_name' }]);
    expect(sessionStorage.length).toBe(0);
  });

  test('a new reading of the file starts afresh, and choices that no longer fit the columns the server gives are dropped whole', async () => {
    const routes: Parameters<typeof mockApi>[0] = { ...base };
    mockApi(routes);
    let page = renderApp(<App />, '/imports/imp1', testClient());
    const user = userEvent.setup();
    await screen.findByRole('heading', { name: 'Match columns' });
    await user.selectOptions(goesInto('Net'), 'Notes');
    await user.selectOptions(goesInto('Ticket'), 'Skip this column');
    // Read again elsewhere (another tab): the source the choices were made for is not the one the server holds.
    routes['GET /api/imports/imp1'] = { body: { ...loadsImport, sourceVersion: 2 } };
    page = reload(page);
    await screen.findByRole('heading', { name: 'Match columns' });
    expect(['Net', 'Ticket'].map((name) => chosen(goesInto(name)))).toEqual(['Skip this column', 'Ticket']);
    await user.selectOptions(goesInto('Net'), 'Notes');
    await user.selectOptions(goesInto('Ticket'), 'Skip this column');
    // The same source, but Notes is no longer offered to this person: neither choice is put back.
    const fields = (loadsImport.target as Extract<ImportView['target'], { kind: 'table' }>).fields.filter((f) => f.id !== 'f_notes');
    routes['GET /api/imports/imp1'] = { body: { ...loadsImport, sourceVersion: 2, target: { ...loadsImport.target, fields } as ImportView['target'] } };
    reload(page);
    await screen.findByRole('heading', { name: 'Match columns' });
    expect(['Net', 'Ticket'].map((name) => chosen(goesInto(name)))).toEqual(['Skip this column', 'Ticket']);
    expect(sessionStorage.length).toBe(0);
  });

  test('Choose another file forgets it', async () => {
    mockApi({ ...base, 'DELETE /api/imports/imp1': { status: 204 } });
    renderApp(<App />, '/imports/imp1', testClient());
    const user = userEvent.setup();
    await screen.findByRole('heading', { name: 'Match columns' });
    await user.selectOptions(goesInto('Net'), 'Notes');
    expect(sessionStorage.length).toBe(1);
    await user.click(screen.getByRole('button', { name: 'Choose another file' }));
    const ask = screen.queryByRole('alertdialog');
    if (ask) await user.click(within(ask).getByRole('button', { name: 'Leave' }));
    await screen.findByRole('heading', { name: 'Import records into Loads' });
    expect(sessionStorage.length).toBe(0);
  });

  test('a browser that refuses the storage matches and checks as before', async () => {
    const refuse = () => { throw new DOMException('refused', 'SecurityError'); };
    const spies = [vi.spyOn(Storage.prototype, 'getItem').mockImplementation(refuse), vi.spyOn(Storage.prototype, 'setItem').mockImplementation(refuse),
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(refuse)];
    try {
      mockApi(base);
      renderApp(<App />, '/imports/imp1', testClient());
      const user = userEvent.setup();
      await screen.findByRole('heading', { name: 'Match columns' });
      await user.selectOptions(goesInto('Net'), 'Notes');
      expect(chosen(goesInto('Net'))).toBe('Notes');
      await user.click(screen.getByRole('button', { name: 'Check' }));
      await vi.waitFor(() => expect(sent('POST', '/check')).toHaveLength(1));
      expect(sent('POST', '/check')[0].match[6]).toEqual({ column: 6, fieldId: 'f_notes', by: null });
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

test('Choose another file asks the back link\'s question once the person has chosen something: Stay keeps the match and sends nothing; with nothing to lose it does not ask', async () => {
  mockApi({ ...base, 'DELETE /api/imports/imp1': { status: 204 } });
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(goesInto('Net'), 'Notes');
  const another = screen.getByRole('button', { name: 'Choose another file' });
  await user.click(another);
  const ask = await screen.findByRole('alertdialog', { name: LEAVE_MATCH });
  await user.click(within(ask).getByRole('button', { name: 'Stay' }));
  expect([sent('DELETE', '/api/imports/imp1'), chosen(goesInto('Net'))]).toEqual([[], 'Notes']);
  await vi.waitFor(() => expect(another).toHaveFocus());
  await user.click(another);
  await user.click(within(await screen.findByRole('alertdialog', { name: LEAVE_MATCH })).getByRole('button', { name: 'Leave' }));
  expect(await screen.findByRole('heading', { name: 'Import records into Loads' })).toBeInTheDocument();
  expect(sent('DELETE', '/api/imports/imp1')).toEqual([null]);
});

test('Choose another file asks after a check too, though nothing differs from what the server holds: it would delete the match she sent; Stay sends nothing', async () => {
  const checked: ImportView = { ...loadsImport, state: 'checked', check: { ready: 3988, problemLines: 12, first: [], monthFirst: false, rounded: 0, automationCount: 0, automations: [] } };
  mockApi({ ...base, 'GET /api/imports/imp1': { body: checked }, 'DELETE /api/imports/imp1': { status: 204 } });
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  const another = screen.getByRole('button', { name: 'Choose another file' });
  await user.click(another);
  await user.click(within(await screen.findByRole('alertdialog', { name: LEAVE_MATCH })).getByRole('button', { name: 'Stay' }));
  expect(sent('DELETE', '/api/imports/imp1')).toEqual([]);
  await vi.waitFor(() => expect(another).toHaveFocus());
  await user.click(another);
  await user.click(within(await screen.findByRole('alertdialog', { name: LEAVE_MATCH })).getByRole('button', { name: 'Leave' }));
  expect(await screen.findByRole('heading', { name: 'Import records into Loads' })).toBeInTheDocument();
  expect(sent('DELETE', '/api/imports/imp1')).toEqual([null]);
});

test('the bar says what a held Check and Choose another file wait for: the file being let go, and an import that must be read again first', async () => {
  expect([DISCARDING, CHECK_WAITS]).toEqual(['Letting go of this file...', 'Check waits until the import has been read again.']);
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'PUT /api/imports/imp1/source': failing500, 'DELETE /api/imports/imp1': failing500 };
  const gate = mockApiGated(routes, ['DELETE /api/imports/imp1']);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  const barStatus = document.querySelector('.design-actions [role="status"]')!;
  await user.click(screen.getByRole('button', { name: 'Choose another file' }));
  expect(screen.getByRole('button', { name: 'Check' })).toHaveAttribute('aria-disabled', 'true');
  expect(barStatus).toHaveTextContent(DISCARDING);
  gate('DELETE /api/imports/imp1').release();
  await within(document.querySelector<HTMLElement>('.design-actions')!).findByRole('alert');
  expect(barStatus.textContent).toBe('');
  // A read of the file again whose answer is lost, and the import cannot be read since.
  routes['GET /api/imports/imp1'] = failing500;
  await user.selectOptions(within(filePart()).getByLabelText('Sheet'), 'Notes');
  await within(filePart()).findByText(SOURCE_UNSURE);
  expect(screen.getByRole('button', { name: 'Check' })).toHaveAttribute('aria-disabled', 'true');
  expect(barStatus).toHaveTextContent(CHECK_WAITS);
});

test('Check or a read of the file again answered "not found" turns the page to the import no longer kept, with focus on its heading; the server\'s bare words are never shown', async () => {
  for (const [method, path] of [['POST', '/api/imports/imp1/check'], ['PUT', '/api/imports/imp1/source']] as const) {
    const routes: Parameters<typeof mockApi>[0] = { ...base, [`${method} ${path}`]: { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } };
    mockApi(routes);
    const page = renderApp(<App />, '/imports/imp1', testClient());
    const user = userEvent.setup();
    await screen.findByRole('heading', { name: 'Match columns' });
    routes['GET /api/imports/imp1'] = { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } };
    if (method === 'POST') await user.click(screen.getByRole('button', { name: 'Check' }));
    else await user.selectOptions(within(filePart()).getByLabelText('Sheet'), 'Notes');
    expect(await screen.findByText(IMPORT_MESSAGES.gone)).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Import' })).toHaveFocus());
    expect(screen.queryByText(/Not found/)).toBeNull();
    page.unmount();
  }
});

test('a failed check\'s alert goes when Check is pressed again', async () => {
  const gate = mockApiGated({ ...base, 'POST /api/imports/imp1/check': { status: 503, body: { error: { code: 'busy', message: IMPORT_MESSAGES.busy } } } }, ['POST /api/imports/imp1/check']);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  const bar = document.querySelector<HTMLElement>('.design-actions')!;
  await user.click(screen.getByRole('button', { name: 'Check' }));
  gate('POST /api/imports/imp1/check').release();
  expect(await within(bar).findByRole('alert')).toHaveTextContent(IMPORT_MESSAGES.busy);
  await user.click(screen.getByRole('button', { name: 'Check' }));
  expect(within(bar).queryByRole('alert')).toBeNull();
  expect(within(bar).getByRole('status')).toHaveTextContent(CHECKING);
});

test('the first-line tick pressed while a check is out takes no change and still shows what the page holds', async () => {
  mockApiGated(base, ['POST /api/imports/imp1/check']);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.click(screen.getByRole('button', { name: 'Check' }));
  const tick = within(filePart()).getByLabelText('The first line holds the names of the columns');
  expect(tick).toHaveAttribute('aria-disabled', 'true');
  await user.click(tick);
  expect(tick).toBeChecked();
  expect(sent('PUT', '/source')).toEqual([]);
});

test('a match page whose import is found being added, or added, by another tab is replaced with focus on the new page\'s heading', async () => {
  for (const [answer, heading] of [[importingImport, 'Check'], [doneImport, 'Import finished']] as const) {
    mockApi({ ...base, 'GET /api/imports/imp1': { body: answer } });
    const client = testClient();
    client.setQueryData(importKey('imp1'), loadsImport);
    const page = renderApp(<App />, '/imports/imp1', client);
    await screen.findByRole('heading', { name: 'Match columns' });
    await act(() => client.invalidateQueries({ queryKey: importKey('imp1') }));
    await vi.waitFor(() => expect(screen.getByRole('heading', { name: heading })).toHaveFocus());
    page.unmount();
  }
});
