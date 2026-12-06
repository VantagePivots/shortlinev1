// web/src/forms/FormEditor.test.tsx
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TableDef } from '@shortline/shared';
import { App } from '../App';
import { field } from '../tables/fixtures';
import { mockApi, owner, renderApp } from '../test-utils';
import { entry, everything, kinds, loadEntry, loadView, loads, pickerLists } from './fixtures';

const base = { 'GET /api/me': { body: owner }, 'GET /api/tables/t12': { body: loads }, ...pickerLists };
const line = (name: string) => screen.getByRole('group', { name });
const sent = (method: string) => fetchMock.mock.calls.filter((c) => c[1]?.method === method).map((c) => JSON.parse(String(c[1]?.body)));
const e = (fieldId: string, extra: object = {}) => ({ fieldId, hidden: false, required: false, default: null, keep: false, ...extra });
const legends = () => screen.getAllByRole('group').filter((g) => g.tagName === 'FIELDSET').map((g) => g.querySelector('legend')?.textContent);

test('a new form starts with every field the table can take, and saves the choices made on each line', async () => {
  mockApi({ ...base, 'POST /api/tables/t12/forms': { status: 201, body: loadEntry } });
  renderApp(<App />, '/tables/t12/forms/new');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { level: 1, name: 'New form' })).toBeInTheDocument();
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save).toBeDisabled();
  expect(within(line('Farm unit')).getByLabelText('Required')).toBeChecked();
  expect(within(line('Farm unit')).getByLabelText('Required')).toBeDisabled();
  expect(within(line('Farm unit')).getByText('The table requires this field')).toBeInTheDocument();
  expect(within(line('Net weight')).getByLabelText('Show')).not.toBeChecked();
  expect(within(line('Net weight')).queryByLabelText('Required')).not.toBeInTheDocument();
  expect(within(line('Gross')).getByLabelText('Default')).toHaveAttribute('inputmode', 'decimal');

  await user.type(screen.getByLabelText('Form name'), 'Load entry');
  await user.selectOptions(within(line('Notes')).getByLabelText('On the form'), 'Not on the form');
  await user.selectOptions(within(line('Date')).getByLabelText('On the form'), 'Not shown, filled with the default');
  expect(line('Date')).toHaveTextContent('A field that is not shown needs a default');
  expect(save).toBeDisabled();
  await user.click(within(line('Date')).getByLabelText('Today'));
  expect(line('Date')).not.toHaveTextContent('A field that is not shown needs a default');
  await user.click(within(line('Gross')).getByLabelText('Required'));
  for (const name of ['Farm unit', 'Truck']) {
    await user.click(within(line(name)).getByLabelText('Keep for the next entry'));
    await user.click(within(line(name)).getByRole('button', { name: 'Move up' }));
    await user.click(within(line(name)).getByRole('button', { name: 'Move up' }));
  }
  await user.click(within(line('Net weight')).getByLabelText('Show'));
  expect(within(line('Farm unit')).getByRole('button', { name: 'Move up' })).toBeDisabled();
  expect(document.body.textContent).not.toMatch(/\b(columns?|rows?|widgets?|schema)\b/i);
  expect(save).toBeEnabled();
  await user.click(save);
  await vi.waitFor(() => expect(sent('POST')).toHaveLength(1));
  expect(sent('POST')[0]).toEqual({ name: 'Load entry', fields: [
    e('f_unit', { required: true, keep: true }), e('f_truck', { required: true, keep: true }), e('f_ticket'),
    e('f_date', { hidden: true, default: 'today' }), e('f_gross', { required: true }), e('f_tare'), e('f_net')] });
});

test('taking a field the table requires off the form says so and keeps Save off', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t12/forms/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Form name'), 'No truck');
  await user.selectOptions(within(line('Truck')).getByLabelText('On the form'), 'Not on the form');
  expect(screen.getByText('Fields the table requires must be on the form: Truck')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
});

test('defaults of each kind are sent in stored form, a link default as its record id', async () => {
  mockApi({ ...base, 'POST /api/tables/t12/forms': { status: 201, body: loadEntry } });
  renderApp(<App />, '/tables/t12/forms/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Form name'), 'Defaults');
  await user.type(within(line('Ticket')).getByLabelText('Default'), 'T-');
  await user.type(within(line('Tare')).getByLabelText('Default'), '30000');
  fireEvent.change(within(line('Date')).getByLabelText('Default'), { target: { value: '2026-12-05' } });   // jsdom's date input takes a whole value
  await user.click(within(line('Farm unit')).getByRole('searchbox', { name: 'Search for Default' }));
  await user.click(await screen.findByRole('button', { name: 'North 40' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('POST')).toHaveLength(1));
  const defaults = Object.fromEntries((sent('POST')[0].fields as { fieldId: string; default: unknown }[]).map((x) => [x.fieldId, x.default]));
  expect(defaults).toEqual({ f_ticket: 'T-', f_date: '2026-12-05', f_unit: '1', f_truck: null, f_gross: null, f_tare: '30000', f_notes: null });
});

test('an existing form opens with its entries first, and server messages show where they belong', async () => {
  mockApi({ ...base, 'GET /api/forms/fm1': { body: loadView },
    'PATCH /api/forms/fm1': { status: 409, body: { error: { code: 'conflict', message: 'A form named "Quick" already exists' } } } });
  renderApp(<App />, '/forms/fm1/edit');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { level: 1, name: 'Edit Load entry' })).toBeInTheDocument();
  expect(legends()).toEqual(['Farm unit', 'Truck', 'Ticket', 'Gross', 'Tare', 'Net weight', 'Date', 'Notes']);
  expect(within(line('Date')).getByLabelText('On the form')).toHaveValue('hidden');
  expect(within(line('Date')).getByLabelText('Today')).toBeChecked();
  expect(within(line('Notes')).getByLabelText('On the form')).toHaveValue('off');
  expect(screen.getByRole('link', { name: 'Fill in' })).toHaveAttribute('href', '/forms/fm1');
  const name = screen.getByLabelText('Form name');
  await user.clear(name);
  await user.type(name, 'Quick');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(name).toHaveAccessibleDescription('A form named "Quick" already exists'));
  expect(sent('PATCH')[0].name).toBe('Quick');
});

test('a server message about one field shows under that field', async () => {
  mockApi({ ...base, 'GET /api/forms/fm1': { body: loadView }, 'PATCH /api/forms/fm1': { status: 422,
    body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { f_unit: 'That record no longer exists' } } } } });
  renderApp(<App />, '/forms/fm1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Edit Load entry' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await within(line('Farm unit')).findByText('That record no longer exists')).toBeInTheDocument();
});

test('Move down moves a line one place, keeps focus on the button pressed and says where the line now is', async () => {
  mockApi({ ...base, 'POST /api/tables/t12/forms': { status: 201, body: loadEntry } });
  renderApp(<App />, '/tables/t12/forms/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Form name'), 'Moved');
  expect(within(line('Ticket')).getByRole('button', { name: 'Move up' })).toBeDisabled();
  expect(within(line('Notes')).getByRole('button', { name: 'Move down' })).toBeDisabled();
  await user.click(within(line('Ticket')).getByRole('button', { name: 'Move down' }));
  expect(legends()).toEqual(['Date', 'Ticket', 'Farm unit', 'Truck', 'Gross', 'Tare', 'Net weight', 'Notes']);
  expect(within(line('Ticket')).getByRole('button', { name: 'Move down' })).toHaveFocus();
  expect(screen.getByRole('status')).toHaveTextContent('Ticket moved to position 2 of 8');
  // Pressed again and again, the same button keeps moving the same line.
  await user.keyboard('{Enter}');
  await user.keyboard('{Enter}');
  expect(screen.getByRole('status')).toHaveTextContent('Ticket moved to position 4 of 8');
  // At the end Move down is off, and focus goes to Move up on the same line.
  await user.click(within(line('Notes')).getByRole('button', { name: 'Move up' }));
  for (let i = 0; i < 4; i += 1) await user.click(within(line('Ticket')).getByRole('button', { name: 'Move down' }));
  expect(legends()).toEqual(['Date', 'Farm unit', 'Truck', 'Gross', 'Tare', 'Notes', 'Net weight', 'Ticket']);
  expect(within(line('Ticket')).getByRole('button', { name: 'Move down' })).toBeDisabled();
  expect(within(line('Ticket')).getByRole('button', { name: 'Move up' })).toHaveFocus();
  expect(screen.getByRole('status')).toHaveTextContent('Ticket moved to position 8 of 8');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('POST')).toHaveLength(1));
  // Net weight is not on the form: it keeps its place among the lines but is not sent.
  expect((sent('POST')[0].fields as { fieldId: string }[]).map((x) => x.fieldId))
    .toEqual(['f_date', 'f_unit', 'f_truck', 'f_gross', 'f_tare', 'f_notes', 'f_ticket']);
});

test('a checkbox default, a choice default and Keep for the next entry are sent, and Save goes back to the table', async () => {
  const checks = { ...kinds, fields: kinds.fields.filter((f) => f.id !== 'f_k_link') };
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t13': { body: checks },
    'POST /api/tables/t13/forms': { status: 201, body: { id: 'fm9', tableId: 't13', name: 'Quick check', fields: [] } } });
  renderApp(<App />, '/tables/t13/forms/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Form name'), 'Quick check');
  const done = within(line('Done')).getByLabelText('Default');
  expect([...done.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['', 'Yes', 'No']);
  await user.selectOptions(done, 'Yes');
  await user.selectOptions(within(line('Size')).getByLabelText('Default'), 'M');
  await user.selectOptions(within(line('Colour')).getByLabelText('Default'), 'Blue');
  await user.selectOptions(within(line('Colour')).getByLabelText('Default'), '');
  await user.click(within(line('Note')).getByLabelText('Keep for the next entry'));
  await user.selectOptions(within(line('Due')).getByLabelText('On the form'), 'Not on the form');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('POST')).toHaveLength(1));
  expect(sent('POST')[0].fields).toEqual([e('f_k_text', { keep: true }), e('f_k_num'), e('f_k_date'), e('f_k_check', { default: true }),
    e('f_k_small', { default: 'M' }), e('f_k_big')]);
  // Saved: back on the table's page, without being asked about leaving.
  expect(await screen.findByRole('button', { name: 'Rename table Checks' })).toBeInTheDocument();
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

test('an existing form opens with its defaults and saves them back in stored form', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/forms/fm2': { body: everything }, ...pickerLists,
    'PATCH /api/forms/fm2': { body: everything.form } });
  renderApp(<App />, '/forms/fm2/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Edit Everything' });
  expect(within(line('Note')).getByLabelText('Default')).toHaveValue('T-');
  expect(within(line('Count')).getByLabelText('Default')).toHaveValue('12.5');
  expect(within(line('Day')).getByLabelText('Today')).toBeChecked();
  expect(within(line('Day')).getByLabelText('Default')).toBeDisabled();
  expect(within(line('Done')).getByLabelText('Default')).toHaveValue('yes');
  expect(within(line('Size')).getByLabelText('Default')).toHaveValue('M');
  expect(within(line('Unit')).getByRole('link', { name: 'North 40' })).toBeInTheDocument();
  expect(within(line('Due')).getByLabelText('Default')).toHaveValue('2027-01-15');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  expect(sent('PATCH')[0]).toEqual({ name: 'Everything', fields: [e('f_k_text', { default: 'T-' }), e('f_k_num', { default: '12.5' }),
    e('f_k_date', { default: 'today' }), e('f_k_check', { default: true }), e('f_k_small', { default: 'M' }), e('f_k_big'),
    e('f_k_link', { default: '1' }), e('f_k_due', { default: '2027-01-15' })] });
});

test('a refusal that belongs to no input shows above Save, and the design stays', async () => {
  mockApi({ ...base, 'POST /api/tables/t12/forms': { status: 422, body: { error: { code: 'invalid', message: 'A table can have up to 50 forms' } } } });
  renderApp(<App />, '/tables/t12/forms/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Form name'), 'One more');
  await user.click(within(line('Gross')).getByLabelText('Required'));
  const save = screen.getByRole('button', { name: 'Save' });
  await user.click(save);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('A table can have up to 50 forms');
  expect(alert.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(alert).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  expect(within(line('Gross')).getByLabelText('Required')).toBeChecked();
  expect(screen.getByLabelText('Form name')).toHaveValue('One more');
});

test('a save that could not get through says Not saved and offers Try again, keeping the design', async () => {
  let answer: { status: number; body: unknown } = { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } };
  fetchMock.mockResponse(async (req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'POST' && path === '/api/tables/t12/forms') return { status: answer.status, body: JSON.stringify(answer.body) };
    if (path === '/api/me') return { body: JSON.stringify(owner) };
    if (path === '/api/tables/t12') return { body: JSON.stringify(loads) };
    return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: 'unmocked' } }) };
  });
  renderApp(<App />, '/tables/t12/forms/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Form name'), 'Busy');
  await user.click(within(line('Tare')).getByLabelText('Keep for the next entry'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Not saved. Someone else is changing this app. Try again.');
  expect(within(line('Tare')).getByLabelText('Keep for the next entry')).toBeChecked();
  answer = { status: 201, body: loadEntry };
  await user.click(within(alert).getByRole('button', { name: 'Try again' }));
  await vi.waitFor(() => expect(sent('POST')).toHaveLength(2));
  expect(sent('POST')[1]).toEqual(sent('POST')[0]);
  expect(await screen.findByRole('button', { name: 'Rename table Loads' })).toBeInTheDocument();
});

test('when the table changed under the page, Reload the table keeps the choices made for fields still there', async () => {
  const added: TableDef = { ...loads, fields: [...loads.fields.filter((f) => f.id !== 'f_notes'), { ...field('f_moisture', 't12', 'Moisture', 'number', null, 8), required: true }] };
  let table = loads;
  fetchMock.mockResponse(async (req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'POST') return { status: 422, body: JSON.stringify({ error: { code: 'invalid', message: 'Some fields need attention', fields: { fields: 'Choose fields of this table' } } }) };
    if (path === '/api/me') return { body: JSON.stringify(owner) };
    if (path === '/api/tables/t12') return { body: JSON.stringify(table) };
    return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: 'unmocked' } }) };
  });
  renderApp(<App />, '/tables/t12/forms/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Form name'), 'Changed');
  await user.click(within(line('Gross')).getByLabelText('Required'));
  await user.click(within(line('Gross')).getByRole('button', { name: 'Move up' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Choose fields of this table');
  expect(alert).toHaveTextContent("This table's fields have changed since this page was opened.");
  table = added;
  await user.click(within(alert).getByRole('button', { name: 'Reload the table' }));
  expect(await screen.findByRole('group', { name: 'Moisture' })).toBeInTheDocument();
  expect(screen.queryByRole('group', { name: 'Notes' })).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(legends()).toEqual(['Ticket', 'Date', 'Farm unit', 'Gross', 'Truck', 'Tare', 'Net weight', 'Moisture']);
  expect(within(line('Gross')).getByLabelText('Required')).toBeChecked();
  expect(screen.getByLabelText('Form name')).toHaveValue('Changed');
});

test('a line taken off the form and put back keeps what was chosen; Today empties and disables the date', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t12/forms/new');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New form' });
  const gross = () => within(line('Gross'));
  await user.click(gross().getByLabelText('Required'));
  await user.click(gross().getByLabelText('Keep for the next entry'));
  await user.type(gross().getByLabelText('Default'), '80000');
  await user.selectOptions(gross().getByLabelText('On the form'), 'Not shown, filled with the default');
  expect(gross().queryByLabelText('Required')).not.toBeInTheDocument();
  expect(gross().queryByLabelText('Keep for the next entry')).not.toBeInTheDocument();
  expect(gross().getByLabelText('Default')).toHaveValue('80000');
  await user.selectOptions(gross().getByLabelText('On the form'), 'Not on the form');
  expect(gross().queryByLabelText('Default')).not.toBeInTheDocument();
  await user.selectOptions(gross().getByLabelText('On the form'), 'Shown');
  expect(gross().getByLabelText('Required')).toBeChecked();
  expect(gross().getByLabelText('Keep for the next entry')).toBeChecked();
  expect(gross().getByLabelText('Default')).toHaveValue('80000');

  const date = () => within(line('Date'));
  fireEvent.change(date().getByLabelText('Default'), { target: { value: '2026-12-05' } });
  await user.click(date().getByLabelText('Today'));
  expect(date().getByLabelText('Default')).toHaveValue('');
  expect(date().getByLabelText('Default')).toBeDisabled();
  await user.click(date().getByLabelText('Today'));
  expect(date().getByLabelText('Default')).toHaveValue('');
  expect(date().getByLabelText('Default')).toBeEnabled();
});

test('a hidden entry whose link default is gone shows the problem on its line and keeps Save off', async () => {
  const gone = { ...loadView, form: { ...loadEntry, fields: [...loadEntry.fields.filter((x) => x.fieldId !== 'f_unit'), entry('f_unit', { hidden: true, default: null })] } };
  mockApi({ ...base, 'GET /api/forms/fm1': { body: gone } });
  renderApp(<App />, '/forms/fm1/edit');
  await screen.findByRole('heading', { name: 'Edit Load entry' });
  expect(within(line('Farm unit')).getByLabelText('On the form')).toHaveValue('hidden');
  expect(line('Farm unit')).toHaveTextContent('A field that is not shown needs a default');
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
});

test('leaving with a changed design asks first', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t12/forms/new');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New form' });
  await user.click(within(line('Ticket')).getByRole('button', { name: 'Move down' }));
  await user.click(screen.getByRole('link', { name: 'Back to Loads' }));
  const ask = await screen.findByRole('alertdialog');
  await user.click(within(ask).getByRole('button', { name: 'Stay' }));
  expect(screen.getByRole('heading', { name: 'New form' })).toBeInTheDocument();
  await user.click(within(line('Ticket')).getByRole('button', { name: 'Move up' }));
  // Back as it opened: nothing to lose, so nothing is asked.
  await user.click(screen.getByRole('link', { name: 'Back to Loads' }));
  expect(await screen.findByRole('button', { name: 'Rename table Loads' })).toBeInTheDocument();
});

test('a table with no fields to fill in says so and offers no Save', async () => {
  const onlyFormula: TableDef = { ...loads, fields: loads.fields.filter((f) => f.id === 'f_net') };
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t12': { body: onlyFormula } });
  renderApp(<App />, '/tables/t12/forms/new');
  expect(await screen.findByText('This table has no fields to fill in yet. Add a field on the table page first.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
});

test('a form that does not exist is not found', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  renderApp(<App />, '/forms/nope/edit');
  expect(await screen.findByRole('heading', { name: 'Not found' })).toBeInTheDocument();
  expect(screen.getByText("This form doesn't exist or you don't have access to it.")).toBeInTheDocument();
});

test('a table that does not exist is not found', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  renderApp(<App />, '/tables/nope/forms/new');
  expect(await screen.findByRole('heading', { name: 'Not found' })).toBeInTheDocument();
  expect(screen.getByText("This table doesn't exist or you don't have access to it.")).toBeInTheDocument();
});
