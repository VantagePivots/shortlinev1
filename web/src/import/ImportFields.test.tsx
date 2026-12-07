import { screen, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { IMPORT_LIMITS, IMPORT_MESSAGES } from '@shortline/shared/import';
import { App } from '../App';
import { mockApi, mockApiGated, owner, renderApp } from '../test-utils';
import { importKey, type ImportViewWithSeparator } from './api';
import { newImport } from './fixtures';
import { CHOICE_TOO_LONG, choiceProblem, LEAVE_FIELDS } from './ImportFields';
import { KEPT } from './ImportMatch';

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Hauling' }] }, 'GET /api/account/members': { body: [] },
  'GET /api/imports/imp2': { body: newImport },
};
const column = (name: string) => screen.getByRole('group', { name });
const checks = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST' && String(c[0]).endsWith('/check')).map((c) => JSON.parse(String(c[1]?.body)));

test('each column is offered as a field with its guessed kind; the table and the fields can be renamed, a kind changed, a column skipped; Check sends them all', async () => {
  mockApi({ ...base, 'POST /api/imports/imp2/check': { body: { ...newImport, state: 'checked', check: { ready: 3, problemLines: 0, first: [], monthFirst: false, rounded: 0 } } } });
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
  await user.type(hauled, 'Ticket');
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await vi.waitFor(() => expect(screen.getByLabelText('Table name')).toHaveAccessibleDescription("Table name can't be blank"));
  expect(hauled).toHaveAccessibleDescription(IMPORT_MESSAGES.newName);
  expect(within(column('Crop')).getByLabelText('Field name')).toHaveAccessibleDescription(IMPORT_MESSAGES.tooManyChoices);
  expect(hauled).toHaveValue('Ticket');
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
  const checked: ImportViewWithSeparator = { ...newImport, state: 'checked', check: { ready: 3, problemLines: 0, first: [], monthFirst: false, rounded: 0 } };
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
  await vi.waitFor(() => expect(screen.queryByRole('heading', { name: 'New table from a file' })).not.toBeInTheDocument());
  expect(checks()).toHaveLength(1);
  expect(client.getQueryData<ImportViewWithSeparator>(importKey('imp2'))?.state).toBe('checked');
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

const unnamed: ImportViewWithSeparator = { ...newImport, source: { ...newImport.source, firstLineNames: false, columns: ['Column A', 'Column B', 'Column C', 'Column D', 'Column E'] },
  newTable: { name: 'Deliveries 2025', fields: ['Column A', 'Column B', 'Column C', 'Column D', 'Column E'].map((name, column) => ({ column, skip: false, name, kind: 'text' as const })) } };
const fieldNames = () => [...document.querySelectorAll<HTMLInputElement>('.import-column input[type="text"]')].map((i) => i.value);

test('the file read again keeps the table\'s name and the fields the person changed for columns of the same name, and says so; with none kept the fields are proposed afresh', async () => {
  const semicolons: ImportViewWithSeparator = { ...newImport, source: { ...newImport.source, separator: ';' },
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
  const reversed: ImportViewWithSeparator = { ...newImport, source: { ...newImport.source, columns: [...newImport.source.columns].reverse(), sample: newImport.source.sample.map((l) => [...l].reverse()) },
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
  const view: ImportViewWithSeparator = { ...newImport, source: { ...newImport.source, sample: newImport.source.sample.map((l, n) => (n === 1 ? [l[0]!, long, ...l.slice(2)] : l)) } };
  mockApi({ ...base, 'GET /api/imports/imp2': { body: view } });
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  const kind = within(column('Hauled')).getByLabelText('Kind');
  expect(kind).not.toHaveAccessibleDescription(CHOICE_TOO_LONG);
  await user.selectOptions(kind, 'Choice list');
  expect(kind).toHaveAccessibleDescription(CHOICE_TOO_LONG);
  expect(within(column('Hauled')).getByText(CHOICE_TOO_LONG).closest('[role="status"]')).not.toBeNull();
  await user.selectOptions(kind, 'Text');
  expect(kind).not.toHaveAccessibleDescription(CHOICE_TOO_LONG);
});

test('a choice list holds at most the designer\'s number of choices, none longer than 80 characters, compared without case and white space at either end', () => {
  expect(CHOICE_TOO_LONG).toBe("A value in this column is longer than 80 characters, so it can't be a choice list. Make it text.");
  expect(choiceProblem(['Potatoes', ' potatoes ', '', 'x'.repeat(80)])).toBeNull();
  expect(choiceProblem([` ${'x'.repeat(81)}`])).toBe(CHOICE_TOO_LONG);
  const many = Array.from({ length: IMPORT_LIMITS.maxChoices }, (_, i) => `v${i}`);
  expect(choiceProblem([...many, 'V0'])).toBeNull();
  expect(choiceProblem([...many, 'another'])).toBe(IMPORT_MESSAGES.tooManyChoices);
});
