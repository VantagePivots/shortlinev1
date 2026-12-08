import { screen, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { IMPORT_MESSAGES, type ImportView } from '@shortline/shared/import';
import { App } from '../App';
import { mockApi, mockApiGated, owner, renderApp } from '../test-utils';
import { importKey, SOURCE_UNSURE } from './api';
import { newImport } from './fixtures';
import { choiceProblem, LEAVE_FIELDS, NAMED_BY_NUMBER, recordNamedByText } from './ImportFields';
import { KEPT } from './ImportMatch';
import { REMATCHED } from './ImportSource';

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Hauling' }] }, 'GET /api/account/members': { body: [] },
  'GET /api/imports/imp2': { body: newImport },
};
const column = (name: string) => screen.getByRole('group', { name });
const checks = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST' && String(c[0]).endsWith('/check')).map((c) => JSON.parse(String(c[1]?.body)));

test('each column is offered as a field with its guessed kind; the table and the fields can be renamed, a kind changed, a column skipped; Check sends them all', async () => {
  mockApi({ ...base, 'POST /api/imports/imp2/check': { body: { ...newImport, state: 'checked', check: { ready: 3, problemLines: 0, first: [], monthFirst: false, rounded: 0, automationCount: 0, automations: [] } } } });
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { name: 'New table from a file' })).toBeInTheDocument();
  expect(screen.getByLabelText('Table name')).toHaveValue('Deliveries 2025');
  const kinds = ['Ticket', 'Hauled', 'Crop', 'Tons', 'Paid'].map((name) => (within(column(name)).getByLabelText('Kind') as HTMLSelectElement));
  expect(kinds.map((k) => k.selectedOptions[0]!.textContent)).toEqual(['Text', 'Date', 'Choice list', 'Number', 'Checkbox']);
  expect([...kinds[0]!.options].map((o) => o.textContent)).toEqual(['Text', 'Number', 'Date', 'Checkbox', 'Choice list']);
  expect(within(column('Crop')).getByText('For example: Potatoes, Sweet corn, Potatoes')).toBeInTheDocument();

  await user.clear(screen.getByLabelText('Table name'));
  await user.type(screen.getByLabelText('Table name'), 'Deliveries');
  const name = within(column('Hauled')).getByLabelText('Field name');
  await user.clear(name);
  await user.type(name, 'Date');
  await user.selectOptions(within(column('Crop')).getByLabelText('Kind'), 'Text');
  const skip = within(column('Paid')).getByLabelText('Skip this column');
  await user.click(skip);
  expect(skip).toHaveFocus();
  expect(within(column('Paid')).queryByLabelText('Field name')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await vi.waitFor(() => expect(checks()).toHaveLength(1));
  expect(checks()[0]).toEqual({ sourceVersion: 1, newTable: { name: 'Deliveries', fields: [
    { column: 0, skip: false, name: 'Ticket', kind: 'text' }, { column: 1, skip: false, name: 'Date', kind: 'date' }, { column: 2, skip: false, name: 'Crop', kind: 'text' },
    { column: 3, skip: false, name: 'Tons', kind: 'number' }, { column: 4, skip: true, name: 'Paid', kind: 'checkbox' }] } });
});

test('a refused check says what is wrong at the table\'s name and at each field, and what was typed stays; with every column skipped Check is held and says why', async () => {
  mockApi({ ...base, 'POST /api/imports/imp2/check': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { name: "Table name can't be blank", 'fields.1': IMPORT_MESSAGES.newName, 'fields.2': IMPORT_MESSAGES.tooManyChoices } } } } });
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  const hauled = within(column('Hauled')).getByLabelText('Field name');
  await user.clear(hauled);
  await user.type(hauled, 'Load ticket');
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await vi.waitFor(() => expect(screen.getByLabelText('Table name')).toHaveAccessibleDescription("Table name can't be blank"));
  expect(hauled).toHaveAccessibleDescription(IMPORT_MESSAGES.newName);
  expect(within(column('Crop')).getByLabelText('Field name')).toHaveAccessibleDescription(IMPORT_MESSAGES.tooManyChoices);
  expect(hauled).toHaveValue('Load ticket');
  for (const col of ['Ticket', 'Hauled', 'Crop', 'Tons', 'Paid']) await user.click(within(column(col)).getByLabelText('Skip this column'));
  expect(document.querySelector('.design-actions [role="status"]')).toHaveTextContent(IMPORT_MESSAGES.newNothing);
  expect(screen.getByRole('button', { name: 'Check' })).toHaveAttribute('aria-disabled', 'true');
  await user.click(screen.getByRole('button', { name: 'Check' }));
  expect(checks()).toHaveLength(1);
});

test('a refused check puts focus on the first place with a message, says the list\'s own message in a fresh alert, and a change takes its place\'s message away', async () => {
  mockApi({ ...base, 'POST /api/imports/imp2/check': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { 'fields.3': IMPORT_MESSAGES.newKind, fields: IMPORT_MESSAGES.newNothing } } } } });
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  await user.click(screen.getByRole('button', { name: 'Check' }));
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent(IMPORT_MESSAGES.newNothing);
  const tons = within(column('Tons')).getByLabelText('Field name');
  expect(tons).toHaveAccessibleDescription(IMPORT_MESSAGES.newKind);
  expect(tons).toHaveAttribute('aria-invalid', 'true');
  await vi.waitFor(() => expect(tons).toHaveFocus());
  expect(within(column('Ticket')).getByLabelText('Field name')).not.toHaveAttribute('aria-invalid');
  await user.selectOptions(within(column('Tons')).getByLabelText('Kind'), 'Text');
  expect(tons).not.toHaveAttribute('aria-invalid');
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
});

test('a message for a column that is skipped is said in the alert, as there is no name to put it under', async () => {
  mockApi({ ...base, 'POST /api/imports/imp2/check': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { 'fields.4': IMPORT_MESSAGES.newName } } } } });
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  await user.click(within(column('Paid')).getByLabelText('Skip this column'));
  await user.click(screen.getByRole('button', { name: 'Check' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(IMPORT_MESSAGES.newName);
});

test('Check holds the page while it is out and says so; then the page moves on with what was sent', async () => {
  const checked: ImportView = { ...newImport, state: 'checked', check: { ready: 3, problemLines: 0, first: [], monthFirst: false, rounded: 0, automationCount: 0, automations: [] } };
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'POST /api/imports/imp2/check': { body: checked } };
  const gate = mockApiGated(routes, ['POST /api/imports/imp2/check']);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderApp(<App />, '/imports/imp2', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  const check = screen.getByRole('button', { name: 'Check' });
  await user.click(check);
  expect(check).toHaveAttribute('aria-disabled', 'true');
  expect(check).toHaveFocus();
  expect(document.querySelector('.design-actions [role="status"]')).toHaveTextContent('Checking every line...');
  const name = within(column('Ticket')).getByLabelText('Field name');
  expect(name).toHaveAttribute('readonly');
  await user.click(within(column('Ticket')).getByLabelText('Skip this column'));
  // The tick takes no change while the check is out: the column keeps its field.
  expect(within(column('Ticket')).getByLabelText('Field name')).toBeInTheDocument();
  await user.click(check);
  routes['GET /api/imports/imp2'] = { body: checked };
  gate('POST /api/imports/imp2/check').release();
  expect(await screen.findByRole('heading', { name: 'Check' })).toBeInTheDocument();
  expect(checks()).toHaveLength(1);
  expect(client.getQueryData<ImportView>(importKey('imp2'))?.state).toBe('checked');
});

test('Choose another file lets the import go and goes back to choosing a file for the same app', async () => {
  mockApi({ ...base, 'DELETE /api/imports/imp2': { status: 204 } });
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  await user.click(screen.getByRole('button', { name: 'Choose another file' }));
  await vi.waitFor(() => expect(screen.getByLabelText('File')).toBeInTheDocument());
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'New table from a file' })).toHaveFocus());
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'DELETE').map((c) => String(c[0]))).toEqual(['/api/imports/imp2']);
});

const unnamed: ImportView = { ...newImport, source: { ...newImport.source, firstLineNames: false, columns: ['Column A', 'Column B', 'Column C', 'Column D', 'Column E'] },
  newTable: { name: 'Deliveries 2025', fields: ['Column A', 'Column B', 'Column C', 'Column D', 'Column E'].map((name, column) => ({ column, skip: false, name, kind: 'text' as const })) } };
const fieldNames = () => [...document.querySelectorAll<HTMLInputElement>('.import-column input[type="text"]')].map((i) => i.value);

test('the file read again keeps the table\'s name and the fields the person changed for columns of the same name, and says so; with none kept the fields are proposed afresh', async () => {
  const semicolons: ImportView = { ...newImport, source: { ...newImport.source, separator: ';' },
    newTable: { ...newImport.newTable!, fields: newImport.newTable!.fields.map((f) => (f.column === 1 ? { ...f, kind: 'text' as const } : f)) } };
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'PUT /api/imports/imp2/source': { body: semicolons } };
  mockApi(routes);
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  await user.clear(screen.getByLabelText('Table name'));
  await user.type(screen.getByLabelText('Table name'), 'Hauls');
  await user.click(within(column('Paid')).getByLabelText('Skip this column'));
  await user.selectOptions(within(column('Crop')).getByLabelText('Kind'), 'Text');
  const part = screen.getByRole('group', { name: 'The file' });
  await user.selectOptions(within(part).getByLabelText('Separated by'), 'Semicolons');
  await vi.waitFor(() => expect(within(part).getByRole('status')).toHaveTextContent(KEPT));
  // The page's own read is said once, by the part that read it.
  expect(document.querySelector('.import-fields > [role="status"]')!.textContent).toBe('');
  // The person's changes stay; Hauled, untouched, takes the kind proposed for the file as now read.
  expect(screen.getByLabelText('Table name')).toHaveValue('Hauls');
  expect(within(column('Paid')).getByLabelText('Skip this column')).toBeChecked();
  expect(['Crop', 'Hauled'].map((n) => (within(column(n)).getByLabelText('Kind') as HTMLSelectElement).selectedOptions[0]!.textContent)).toEqual(['Text', 'Text']);
  routes['PUT /api/imports/imp2/source'] = { body: unnamed };
  await user.click(within(part).getByLabelText('The first line holds the names of the columns'));
  await vi.waitFor(() => expect(within(part).getByRole('status')).toHaveTextContent('The file was read again and its columns matched afresh.'));
  expect(document.querySelector('.import-fields > [role="status"]')!.textContent).toBe('');
  expect(fieldNames()).toEqual(['Column A', 'Column B', 'Column C', 'Column D', 'Column E']);
  expect(screen.getByLabelText('Table name')).toHaveValue('Hauls');
});

test('another source under the import, however it got there, gives the fields of its own columns: a change is kept by the column\'s name, never by its place', async () => {
  const reversed: ImportView = { ...newImport, source: { ...newImport.source, columns: [...newImport.source.columns].reverse(), sample: newImport.source.sample.map((l) => [...l].reverse()) },
    newTable: { ...newImport.newTable!, fields: [...newImport.newTable!.fields].reverse().map((f, column) => ({ ...f, column })) } };
  mockApi({ ...base, 'POST /api/imports/imp2/check': { status: 503, body: { error: { code: 'busy', message: IMPORT_MESSAGES.busy } } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderApp(<App />, '/imports/imp2', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  const crop = within(column('Crop')).getByLabelText('Field name');
  await user.clear(crop);
  await user.type(crop, 'Variety');
  client.setQueryData(importKey('imp2'), reversed);
  await vi.waitFor(() => expect(fieldNames()).toEqual(['Paid', 'Tons', 'Variety', 'Hauled', 'Ticket']));
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await vi.waitFor(() => expect(checks()).toHaveLength(1));
  expect(checks()[0].newTable.fields).toEqual([
    { column: 0, skip: false, name: 'Paid', kind: 'checkbox' }, { column: 1, skip: false, name: 'Tons', kind: 'number' }, { column: 2, skip: false, name: 'Variety', kind: 'choice' },
    { column: 3, skip: false, name: 'Hauled', kind: 'date' }, { column: 4, skip: false, name: 'Ticket', kind: 'text' }]);
});

test('leaving after a change asks first; Stay keeps the page and what was typed', async () => {
  mockApi(base);
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  await user.type(within(column('Tons')).getByLabelText('Field name'), ' hauled');
  await user.click(screen.getByRole('link', { name: 'Back to the app' }));
  const ask = await screen.findByRole('alertdialog', { name: LEAVE_FIELDS });
  await user.click(within(ask).getByRole('button', { name: 'Stay' }));
  expect(within(column('Tons')).getByLabelText('Field name')).toHaveValue('Tons hauled');
  await user.click(screen.getByRole('link', { name: 'Back to the app' }));
  await user.click(within(await screen.findByRole('alertdialog', { name: LEAVE_FIELDS })).getByRole('button', { name: 'Leave' }));
  await vi.waitFor(() => expect(screen.queryByRole('heading', { name: 'New table from a file' })).toBeNull());
});

test('a column whose first lines cannot make a choice list says so when Choice list is chosen, before Check', async () => {
  const long = 'x'.repeat(81);
  const view: ImportView = { ...newImport, source: { ...newImport.source, sample: newImport.source.sample.map((l, n) => (n === 1 ? [l[0]!, long, ...l.slice(2)] : l)) } };
  mockApi({ ...base, 'GET /api/imports/imp2': { body: view } });
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  const kind = within(column('Hauled')).getByLabelText('Kind');
  expect(kind).not.toHaveAccessibleDescription(IMPORT_MESSAGES.choiceTooLong);
  await user.selectOptions(kind, 'Choice list');
  expect(kind).toHaveAccessibleDescription(IMPORT_MESSAGES.choiceTooLong);
  expect(within(column('Hauled')).getByText(IMPORT_MESSAGES.choiceTooLong).closest('[role="status"]')).not.toBeNull();
  await user.selectOptions(kind, 'Text');
  expect(kind).not.toHaveAccessibleDescription(IMPORT_MESSAGES.choiceTooLong);
});

test('a choice is at most the designer\'s 80 characters, counted without white space at either end', () => {
  expect(IMPORT_MESSAGES.choiceTooLong).toBe("A value in this column is longer than 80 characters, so it can't be a choice list. Make it text.");
  expect(choiceProblem(['Potatoes', ' potatoes ', '', ` ${'x'.repeat(80)} `])).toBeNull();
  expect(choiceProblem([` ${'x'.repeat(81)}`])).toBe(IMPORT_MESSAGES.choiceTooLong);
});

const listStatus = () => document.querySelector('.import-fields > [role="status"]')!;
const testClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const getCount = () => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/imports/imp2') && (c[1]?.method ?? 'GET') === 'GET').length;
const flipped = (view: ImportView): ImportView => ({ ...view,
  source: { ...view.source, columns: [...view.source.columns].reverse(), sample: view.source.sample.map((l) => [...l].reverse()) },
  newTable: { ...view.newTable!, fields: [...view.newTable!.fields].reverse().map((f, column) => ({ ...f, column })) } });
/** The same file read since with semicolons: its columns the other way round, a newer version of the source. */
const otherRead: ImportView = { ...flipped(newImport), sourceVersion: 2, source: { ...flipped(newImport).source, separator: ';' } };
const renameCrop = async (user: ReturnType<typeof userEvent.setup>) => {
  const crop = within(column('Crop')).getByLabelText('Field name');
  await user.clear(crop);
  await user.type(crop, 'Variety');
};
const FLIPPED_FIELDS = [
  { column: 0, skip: false, name: 'Paid', kind: 'checkbox' }, { column: 1, skip: false, name: 'Tons', kind: 'number' }, { column: 2, skip: false, name: 'Variety', kind: 'choice' },
  { column: 3, skip: false, name: 'Hauled', kind: 'date' }, { column: 4, skip: false, name: 'Ticket', kind: 'text' }];

test('a read of the file again whose answer is lost reads the import again and holds Check until it has: Check then sends fields that fit the source the server holds', async () => {
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'PUT /api/imports/imp2/source': { status: 500, body: { error: { code: 'internal', message: 'Something went wrong' } } } };
  const gate = mockApiGated(routes, ['GET /api/imports/imp2']);
  gate('GET /api/imports/imp2').release();
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  await renameCrop(user);
  // The server read the file with semicolons, and its answer never came.
  routes['GET /api/imports/imp2'] = { body: otherRead };
  await user.selectOptions(within(screen.getByRole('group', { name: 'The file' })).getByLabelText('Separated by'), 'Semicolons');
  await vi.waitFor(() => expect(getCount()).toBe(2));
  const check = screen.getByRole('button', { name: 'Check' });
  expect(check).toHaveAttribute('aria-disabled', 'true');
  await user.click(check);
  expect(checks()).toEqual([]);
  gate('GET /api/imports/imp2').release();
  await vi.waitFor(() => expect(check).not.toHaveAttribute('aria-disabled'));
  expect(listStatus()).toHaveTextContent(KEPT);
  await user.click(check);
  await vi.waitFor(() => expect(checks()).toHaveLength(1));
  expect(checks()[0]).toEqual({ sourceVersion: 2, newTable: { name: 'Deliveries 2025', fields: FLIPPED_FIELDS } });
});

test('with the first line not names, a column\'s letter is its place: a field named for Column C is not kept when the file is read another way', async () => {
  const unnamedNew: ImportView = { ...unnamed, sourceVersion: 1 };
  mockApi({ ...base, 'GET /api/imports/imp2': { body: unnamedNew }, 'PUT /api/imports/imp2/source': { body: { ...unnamedNew, sourceVersion: 2, source: { ...unnamedNew.source, separator: ';' } } } });
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  const name = within(column('Column C')).getByLabelText('Field name');
  await user.clear(name);
  await user.type(name, 'Crop');
  const part = screen.getByRole('group', { name: 'The file' });
  await user.selectOptions(within(part).getByLabelText('Separated by'), 'Semicolons');
  await vi.waitFor(() => expect(within(part).getByRole('status')).toHaveTextContent(REMATCHED));
  expect(within(column('Column C')).getByLabelText('Field name')).toHaveValue('Column C');
});

test('messages of a check answered after the source changed are not drawn on the new columns', async () => {
  const gate = mockApiGated({ ...base, 'POST /api/imports/imp2/check': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { 'fields.2': IMPORT_MESSAGES.tooManyChoices } } } } }, ['POST /api/imports/imp2/check']);
  const client = testClient();
  renderApp(<App />, '/imports/imp2', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  await user.click(screen.getByRole('button', { name: 'Check' }));
  client.setQueryData(importKey('imp2'), otherRead);
  await vi.waitFor(() => expect(fieldNames()[0]).toBe('Paid'));
  gate('POST /api/imports/imp2/check').release();
  await screen.findByRole('alert');
  expect(document.querySelectorAll('[aria-invalid="true"]')).toHaveLength(0);
  expect(screen.queryByText(IMPORT_MESSAGES.tooManyChoices)).toBeNull();
});

test('Check answered that the file was read again since reads the import again, keeps what was changed for columns of the same name and says so; the next check carries the new version', async () => {
  const routes: Parameters<typeof mockApi>[0] = { ...base,
    'POST /api/imports/imp2/check': { status: 409, body: { error: { code: 'conflict', message: IMPORT_MESSAGES.sourceChanged } } } };
  mockApi(routes);
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  await renameCrop(user);
  routes['GET /api/imports/imp2'] = { body: otherRead };
  await user.click(screen.getByRole('button', { name: 'Check' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(IMPORT_MESSAGES.sourceChanged);
  expect(fieldNames()).toEqual(['Paid', 'Tons', 'Variety', 'Hauled', 'Ticket']);
  expect(listStatus()).toHaveTextContent(KEPT);
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await vi.waitFor(() => expect(checks()).toHaveLength(2));
  expect(checks().map((c) => c.sourceVersion)).toEqual([1, 2]);
  expect(checks()[1].newTable.fields).toEqual(FLIPPED_FIELDS);
});

test('two fields may not share a name: the later one says so under its name, and Check sends nothing and puts focus there', async () => {
  mockApi(base);
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  const hauled = within(column('Hauled')).getByLabelText('Field name');
  await user.clear(hauled);
  await user.type(hauled, ' ticket ');
  expect(hauled).toHaveAccessibleDescription(IMPORT_MESSAGES.newName);
  expect(hauled).toHaveAttribute('aria-invalid', 'true');
  expect(within(column('Ticket')).getByLabelText('Field name')).not.toHaveAttribute('aria-invalid');
  await user.click(screen.getByRole('button', { name: 'Check' }));
  expect(hauled).toHaveFocus();
  expect(checks()).toEqual([]);
  // A skipped column's field is not made, so its name is free.
  await user.click(within(column('Ticket')).getByLabelText('Skip this column'));
  expect(hauled).not.toHaveAttribute('aria-invalid');
});

test('after the file is read again, a name the person typed wins: a proposal of the same name is the one that says so', async () => {
  const withDate: ImportView = { ...newImport, sourceVersion: 2,
    source: { ...newImport.source, separator: ';', columns: ['Date', ...newImport.source.columns.slice(0, 4)], sample: newImport.source.sample.map((l) => ['2025-10-03', ...l.slice(0, 4)]) },
    newTable: { name: 'Deliveries 2025', fields: [{ column: 0, skip: false, name: 'Date', kind: 'date' }, ...newImport.newTable!.fields.slice(0, 4).map((f) => ({ ...f, column: f.column + 1 }))] } };
  mockApi({ ...base, 'PUT /api/imports/imp2/source': { body: withDate } });
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  const hauled = within(column('Hauled')).getByLabelText('Field name');
  await user.clear(hauled);
  await user.type(hauled, 'Date');
  const part = screen.getByRole('group', { name: 'The file' });
  await user.selectOptions(within(part).getByLabelText('Separated by'), 'Semicolons');
  await vi.waitFor(() => expect(within(part).getByRole('status')).toHaveTextContent(KEPT));
  expect(fieldNames()).toEqual(['Date', 'Ticket', 'Date', 'Crop', 'Tons']);
  expect(within(column('Hauled')).getByLabelText('Field name')).not.toHaveAttribute('aria-invalid');
  expect(within(column('Date')).getByLabelText('Field name')).toHaveAccessibleDescription(IMPORT_MESSAGES.newName);
  await user.click(screen.getByRole('button', { name: 'Check' }));
  expect(within(column('Date')).getByLabelText('Field name')).toHaveFocus();
  expect(checks()).toEqual([]);
});

test('the page says which field will name each record, and follows every rename and skip', async () => {
  mockApi(base);
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  const line = () => document.querySelector('.import-record-name')!;
  expect(line()).toHaveTextContent('Each record will be named by its Ticket. You can change this later in the table\'s design.');
  const ticket = within(column('Ticket')).getByLabelText('Field name');
  await user.clear(ticket);
  await user.type(ticket, 'Load');
  expect(line()).toHaveTextContent(recordNamedByText('Load'));
  await user.click(within(column('Ticket')).getByLabelText('Skip this column'));
  expect(line()).toHaveTextContent(recordNamedByText('Hauled'));
  for (const col of ['Hauled', 'Crop', 'Tons', 'Paid']) await user.click(within(column(col)).getByLabelText('Skip this column'));
  expect(line()).toHaveTextContent('Records will be named by their number until a text field is added.');
  expect(NAMED_BY_NUMBER).toBe('Records will be named by their number until a text field is added.');
});

test('a check that fails, refused by a busy server or lost on the way, keeps what was typed and says why; lost, the import is read before Check is free; pressed again it sends the same', async () => {
  mockApi({ ...base, 'POST /api/imports/imp2/check': { status: 503, body: { error: { code: 'busy', message: IMPORT_MESSAGES.busy } } } });
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  await renameCrop(user);
  await user.selectOptions(within(column('Tons')).getByLabelText('Kind'), 'Text');
  const check = screen.getByRole('button', { name: 'Check' });
  await user.click(check);
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent(IMPORT_MESSAGES.busy);
  fetchMock.mockReject(new TypeError('Failed to fetch'));
  await user.click(check);
  const bar = within(document.querySelector<HTMLElement>('.design-actions')!);
  await vi.waitFor(() => expect(bar.getByRole('alert')).toHaveTextContent("Can't reach Shortline. Check your connection and try again."));
  // A check lost on the way may have been made: the import is read, and while it cannot be, Check is held.
  await within(screen.getByRole('group', { name: 'The file' })).findByText(SOURCE_UNSURE);
  expect(check).toHaveAttribute('aria-disabled', 'true');
  mockApi({ ...base, 'POST /api/imports/imp2/check': { status: 503, body: { error: { code: 'busy', message: IMPORT_MESSAGES.busy } } } });
  await user.click(within(screen.getByRole('group', { name: 'The file' })).getByRole('button', { name: 'Try again' }));
  await vi.waitFor(() => expect(check).not.toHaveAttribute('aria-disabled'));
  await user.click(check);
  await vi.waitFor(() => expect(checks()).toHaveLength(3));
  expect(within(column('Crop')).getByLabelText('Field name')).toHaveValue('Variety');
  expect((within(column('Tons')).getByLabelText('Kind') as HTMLSelectElement).value).toBe('text');
  expect(checks()).toHaveLength(3);
  expect([checks()[1], checks()[2]]).toEqual([checks()[0], checks()[0]]);
  expect(checks()[0].newTable.fields[2]).toEqual({ column: 2, skip: false, name: 'Variety', kind: 'choice' });
});

test('once the page cannot tell which source the server holds, a refused read of the file again does not free Check: only a read of the import does', async () => {
  const failing500 = { status: 500, body: { error: { code: 'internal', message: 'Something went wrong' } } };
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'PUT /api/imports/imp2/source': failing500 };
  mockApi(routes);
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  await renameCrop(user);
  routes['GET /api/imports/imp2'] = failing500;
  const part = screen.getByRole('group', { name: 'The file' });
  await user.selectOptions(within(part).getByLabelText('Separated by'), 'Semicolons');
  await within(part).findByText(SOURCE_UNSURE);
  routes['PUT /api/imports/imp2/source'] = { status: 422, body: { error: { code: 'invalid', message: IMPORT_MESSAGES.noLines } } };
  const tick = within(part).getByLabelText('The first line holds the names of the columns');
  await user.click(tick);
  await vi.waitFor(() => expect(getCount()).toBe(3));
  await vi.waitFor(() => expect(tick).not.toHaveAttribute('aria-disabled'));
  const check = screen.getByRole('button', { name: 'Check' });
  expect(check).toHaveAttribute('aria-disabled', 'true');
  await user.click(check);
  expect(checks()).toEqual([]);
  routes['GET /api/imports/imp2'] = { body: otherRead };
  await user.click(within(part).getByRole('button', { name: 'Try again' }));
  await vi.waitFor(() => expect(check).not.toHaveAttribute('aria-disabled'));
  await user.click(check);
  await vi.waitFor(() => expect(checks()).toHaveLength(1));
  expect(checks()[0]).toEqual({ sourceVersion: 2, newTable: { name: 'Deliveries 2025', fields: FLIPPED_FIELDS } });
});

test('a failed check answered just before another source is drawn keeps its alert, which says the check did not go through; its messages go', async () => {
  const gate = mockApiGated({ ...base, 'POST /api/imports/imp2/check': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { 'fields.2': IMPORT_MESSAGES.tooManyChoices } } } } }, ['POST /api/imports/imp2/check']);
  const client = testClient();
  renderApp(<App />, '/imports/imp2', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  await user.click(screen.getByRole('button', { name: 'Check' }));
  client.setQueryData(importKey('imp2'), otherRead);
  gate('POST /api/imports/imp2/check').release();
  await vi.waitFor(() => expect(fieldNames()[0]).toBe('Paid'));
  expect(await screen.findByRole('alert')).toHaveTextContent(IMPORT_MESSAGES.sourceChanged);
  expect(document.querySelectorAll('[aria-invalid="true"]')).toHaveLength(0);
});

test('while the source is unsure and a new read of the file is out, Try again is held and reads nothing; when that read\'s answer is lost too, Check stays held until the import has been read', async () => {
  const failing500 = { status: 500, body: { error: { code: 'internal', message: 'Something went wrong' } } };
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'PUT /api/imports/imp2/source': failing500 };
  const gate = mockApiGated(routes, ['PUT /api/imports/imp2/source', 'GET /api/imports/imp2']);
  // The page's first read, the first read of the file again, and the read of the import after it, go through at once.
  gate('GET /api/imports/imp2').release();
  gate('PUT /api/imports/imp2/source').release();
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  await renameCrop(user);
  routes['GET /api/imports/imp2'] = failing500;
  gate('GET /api/imports/imp2').release();
  const part = screen.getByRole('group', { name: 'The file' });
  await user.selectOptions(within(part).getByLabelText('Separated by'), 'Semicolons');
  await within(part).findByText(SOURCE_UNSURE);
  const again = within(part).getByRole('button', { name: 'Try again' });
  await vi.waitFor(() => expect(again).not.toHaveAttribute('aria-disabled'));
  // Another read of the file goes out, and stays out.
  await user.click(within(part).getByLabelText('The first line holds the names of the columns'));
  const puts = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'PUT').length;
  await vi.waitFor(() => expect(puts()).toBe(2));
  routes['GET /api/imports/imp2'] = { body: otherRead };
  expect(again).toHaveAttribute('aria-disabled', 'true');
  const check = screen.getByRole('button', { name: 'Check' });
  await user.click(again);
  await user.click(check);
  expect([getCount(), check.getAttribute('aria-disabled'), checks()]).toEqual([2, 'true', []]);
  // Its answer is lost as well: the import is read, and Check waits for that read.
  gate('PUT /api/imports/imp2/source').release();
  await vi.waitFor(() => expect(getCount()).toBe(3));
  await user.click(check);
  expect([check.getAttribute('aria-disabled'), checks()]).toEqual(['true', []]);
  gate('GET /api/imports/imp2').release();
  await vi.waitFor(() => expect(check).not.toHaveAttribute('aria-disabled'));
  await user.click(check);
  await vi.waitFor(() => expect(checks()).toHaveLength(1));
  expect(checks()[0]).toEqual({ sourceVersion: 2, newTable: { name: 'Deliveries 2025', fields: FLIPPED_FIELDS } });
});

test('leaving while the source is unsure and coming back does not free Check until the import has been read', async () => {
  const failing500 = { status: 500, body: { error: { code: 'internal', message: 'Something went wrong' } } };
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'PUT /api/imports/imp2/source': failing500 };
  mockApi(routes);
  const client = testClient();
  const first = renderApp(<App />, '/imports/imp2', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  routes['GET /api/imports/imp2'] = failing500;
  await user.selectOptions(within(screen.getByRole('group', { name: 'The file' })).getByLabelText('Separated by'), 'Semicolons');
  await within(screen.getByRole('group', { name: 'The file' })).findByText(SOURCE_UNSURE);
  first.unmount();
  renderApp(<App />, '/imports/imp2', client);
  await screen.findByRole('heading', { name: 'New table from a file' });
  const check = screen.getByRole('button', { name: 'Check' });
  const part = screen.getByRole('group', { name: 'The file' });
  expect(check).toHaveAttribute('aria-disabled', 'true');
  const again = await within(part).findByRole('button', { name: 'Try again' });
  await vi.waitFor(() => expect(again).not.toHaveAttribute('aria-disabled'));
  await user.click(check);
  expect([check.getAttribute('aria-disabled'), checks()]).toEqual(['true', []]);
  routes['GET /api/imports/imp2'] = { body: otherRead };
  await user.click(again);
  await vi.waitFor(() => expect(check).not.toHaveAttribute('aria-disabled'));
  await user.click(check);
  await vi.waitFor(() => expect(checks()).toHaveLength(1));
  expect(checks()[0]).toMatchObject({ sourceVersion: 2 });
});

test('while the first kept field has no name the line names the next kept field that has one, and says records go by number when none has', async () => {
  mockApi(base);
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  const line = () => document.querySelector('.import-record-name')!;
  const ticket = within(column('Ticket')).getByLabelText('Field name');
  await user.clear(ticket);
  expect(line().textContent).toBe(recordNamedByText('Hauled'));
  await user.type(ticket, '   ');
  expect(line().textContent).toBe(recordNamedByText('Hauled'));
  for (const col of ['Hauled', 'Crop', 'Tons', 'Paid']) await user.clear(within(column(col)).getByLabelText('Field name'));
  expect(line().textContent).toBe(NAMED_BY_NUMBER);
  await user.type(within(column('Tons')).getByLabelText('Field name'), 'Weight');
  expect(line().textContent).toBe(recordNamedByText('Weight'));
});

test('coming back from the check page, the table sent with Check is the person\'s own: another separator keeps its name and fields, and leaving with nothing changed asks nothing', async () => {
  const sentTable = { name: 'Hauls', fields: newImport.newTable!.fields.map((f) => (f.column === 2 ? { ...f, kind: 'text' as const } : f.column === 4 ? { ...f, skip: true } : f)) };
  const checked: ImportView = { ...newImport, state: 'checked', newTable: sentTable, check: { ready: 3, problemLines: 0, first: [], monthFirst: false, rounded: 0, automationCount: 0, automations: [] } };
  const semicolons: ImportView = { ...newImport, sourceVersion: 2, source: { ...newImport.source, separator: ';' } };
  mockApi({ ...base, 'GET /api/imports/imp2': { body: checked }, 'PUT /api/imports/imp2/source': { body: semicolons } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const first = renderApp(<App />, '/imports/imp2', client);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  await user.click(screen.getByRole('link', { name: 'Back to the app' }));
  await vi.waitFor(() => expect(screen.queryByRole('heading', { name: 'New table from a file' })).toBeNull());
  expect(screen.queryByRole('alertdialog')).toBeNull();
  first.unmount();
  renderApp(<App />, '/imports/imp2', client);
  await screen.findByRole('heading', { name: 'New table from a file' });
  const part = screen.getByRole('group', { name: 'The file' });
  await user.selectOptions(within(part).getByLabelText('Separated by'), 'Semicolons');
  await vi.waitFor(() => expect(within(part).getByRole('status')).toHaveTextContent(KEPT));
  expect(screen.getByLabelText('Table name')).toHaveValue('Hauls');
  expect(within(column('Paid')).getByLabelText('Skip this column')).toBeChecked();
  expect((within(column('Crop')).getByLabelText('Kind') as HTMLSelectElement).selectedOptions[0]!.textContent).toBe('Text');
});

test('the table in the making comes back after a reload, kept by the tab with nothing of the file, and goes once Check takes it', async () => {
  const checked: ImportView = { ...newImport, state: 'checked', check: { ready: 3, problemLines: 0, first: [], monthFirst: false, rounded: 0, automationCount: 0, automations: [] } };
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'POST /api/imports/imp2/check': { body: checked } };
  mockApi(routes);
  const first = renderApp(<App />, '/imports/imp2', new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  await user.clear(screen.getByLabelText('Table name'));
  await user.type(screen.getByLabelText('Table name'), 'Hauls');
  await user.click(within(column('Paid')).getByLabelText('Skip this column'));
  await user.selectOptions(within(column('Crop')).getByLabelText('Kind'), 'Text');
  const crop = within(column('Crop')).getByLabelText('Field name');
  await user.clear(crop);
  await user.type(crop, 'Variety');
  expect(Object.values({ ...sessionStorage }).join('').includes('Potatoes')).toBe(false);
  first.unmount();
  renderApp(<App />, '/imports/imp2', new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  await screen.findByRole('heading', { name: 'New table from a file' });
  expect(screen.getByLabelText('Table name')).toHaveValue('Hauls');
  expect(within(column('Paid')).getByLabelText('Skip this column')).toBeChecked();
  expect(fieldNames()).toEqual(['Ticket', 'Hauled', 'Variety', 'Tons']);
  expect((within(column('Crop')).getByLabelText('Kind') as HTMLSelectElement).selectedOptions[0]!.textContent).toBe('Text');
  routes['GET /api/imports/imp2'] = { body: checked };
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await screen.findByRole('heading', { name: 'Check' });
  expect(checks()[0].newTable).toEqual({ name: 'Hauls', fields: [
    { column: 0, skip: false, name: 'Ticket', kind: 'text' }, { column: 1, skip: false, name: 'Hauled', kind: 'date' }, { column: 2, skip: false, name: 'Variety', kind: 'text' },
    { column: 3, skip: false, name: 'Tons', kind: 'number' }, { column: 4, skip: true, name: 'Paid', kind: 'checkbox' }] });
  expect(sessionStorage.length).toBe(0);
});

/** What of the file is in the tab's storage: its columns' names, a cell of its first lines, its name. */
const fileKept = () => {
  const text = Object.values({ ...sessionStorage }).join('');
  return [...newImport.source.columns, 'Potatoes', '00123', 'Deliveries'].filter((part) => text.includes(part));
};

test('what the tab keeps of a new table is only what the person changed, never a column\'s name or the file\'s name, before and after a check', async () => {
  mockApi(base);
  const first = renderApp(<App />, '/imports/imp2', new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  // A kind changed alone keeps the column's proposed name, which is the file's.
  await user.selectOptions(within(column('Crop')).getByLabelText('Kind'), 'Text');
  const tons = within(column('Tons')).getByLabelText('Field name');
  await user.clear(tons);
  await user.type(tons, 'Weight');
  expect(sessionStorage.length).toBe(1);
  expect(fileKept()).toEqual([]);
  first.unmount();
  // Checked: everything on the page is the person's own, and still only what differs from what the server holds is kept.
  const checked: ImportView = { ...newImport, state: 'checked', check: { ready: 3, problemLines: 0, first: [], monthFirst: false, rounded: 0, automationCount: 0, automations: [] } };
  mockApi({ ...base, 'GET /api/imports/imp2': { body: checked } });
  sessionStorage.clear();
  renderApp(<App />, '/imports/imp2', new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  await screen.findByRole('heading', { name: 'New table from a file' });
  await user.selectOptions(within(column('Paid')).getByLabelText('Kind'), 'Text');
  expect(sessionStorage.length).toBe(1);
  expect(fileKept()).toEqual([]);
});

test('Choose another file asks the back link\'s question once the person has changed something: Stay keeps what was typed and sends nothing', async () => {
  mockApi({ ...base, 'DELETE /api/imports/imp2': { status: 204 } });
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  await user.type(within(column('Tons')).getByLabelText('Field name'), ' hauled');
  await user.click(screen.getByRole('button', { name: 'Choose another file' }));
  await user.click(within(await screen.findByRole('alertdialog', { name: LEAVE_FIELDS })).getByRole('button', { name: 'Stay' }));
  expect(within(column('Tons')).getByLabelText('Field name')).toHaveValue('Tons hauled');
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'DELETE')).toEqual([]);
});

test('Choose another file asks after a check too, though nothing differs from what the server holds: Stay sends nothing', async () => {
  const checked: ImportView = { ...newImport, state: 'checked', check: { ready: 3, problemLines: 0, first: [], monthFirst: false, rounded: 0, automationCount: 0, automations: [] } };
  mockApi({ ...base, 'GET /api/imports/imp2': { body: checked }, 'DELETE /api/imports/imp2': { status: 204 } });
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  await user.click(screen.getByRole('button', { name: 'Choose another file' }));
  await user.click(within(await screen.findByRole('alertdialog', { name: LEAVE_FIELDS })).getByRole('button', { name: 'Stay' }));
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'DELETE')).toEqual([]);
});

test('while the file is being let go, the bar says so beside the held buttons', async () => {
  const gate = mockApiGated({ ...base, 'DELETE /api/imports/imp2': { status: 204 } }, ['DELETE /api/imports/imp2']);
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  await user.click(screen.getByRole('button', { name: 'Choose another file' }));
  expect(document.querySelector('.design-actions [role="status"]')).toHaveTextContent('Letting go of this file...');
  gate('DELETE /api/imports/imp2').release();
  await screen.findByRole('heading', { name: 'New table from a file' });
});

test('Skip this column pressed while a check is out takes no change and still shows what the page holds', async () => {
  mockApiGated(base, ['POST /api/imports/imp2/check']);
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  await user.click(within(column('Paid')).getByLabelText('Skip this column'));
  await user.click(screen.getByRole('button', { name: 'Check' }));
  const skip = within(column('Paid')).getByLabelText('Skip this column');
  expect(skip).toHaveAttribute('aria-disabled', 'true');
  await user.click(skip);
  expect(skip).toBeChecked();
});
