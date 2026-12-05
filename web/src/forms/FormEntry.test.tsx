import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, owner, renderApp } from '../test-utils';
import { RECORD_CHANGED } from '../tables/saveFailure';
import { everything, loadView, pickerLists, saved1 } from './fixtures';

const BUSY = 'Someone else is changing this app. Try again.';
const base = { 'GET /api/me': { body: owner }, 'GET /api/forms/fm1': { body: loadView }, ...pickerLists };
const calls = (method: string) => fetchMock.mock.calls.filter((c) => c[1]?.method === method);
const bodies = (method: string) => calls(method).map((c) => JSON.parse(String(c[1]?.body)));
const order = () => [...document.querySelectorAll('.form-fill [data-field-id]')].map((el) => el.getAttribute('data-field-id'));

// jsdom has no scrollIntoView; a test that gives it one takes it away again.
const hadScroll = Object.prototype.hasOwnProperty.call(Element.prototype, 'scrollIntoView');
const ownScroll = Element.prototype.scrollIntoView;
afterEach(() => {
  if (hadScroll) Element.prototype.scrollIntoView = ownScroll;
  else delete (Element.prototype as Partial<Element>).scrollIntoView;
});

async function pick(user: ReturnType<typeof userEvent.setup>, label: string, name: string) {
  await user.click(screen.getByRole('searchbox', { name: `Search for ${label}` }));
  await user.click(await screen.findByRole('button', { name }));
}

async function fillLoad(user: ReturnType<typeof userEvent.setup>, ticket = 'T-101') {
  await pick(user, 'Farm unit', 'North 40');
  await pick(user, 'Truck', 'Truck 1');
  await user.type(screen.getByLabelText('Ticket'), ticket);
  await user.type(screen.getByLabelText('Gross'), '80000');
  await user.type(screen.getByLabelText('Tare'), '30000');
}

test('the form shows its inputs in its order, with the number keyboard for weights', async () => {
  mockApi(base);
  renderApp(<App />, '/forms/fm1');
  expect(await screen.findByRole('heading', { level: 1, name: 'Load entry' })).toBeInTheDocument();
  expect(screen.getByText('Loads', { selector: '.form-table' })).toBeInTheDocument();
  expect(order()).toEqual(['f_unit', 'f_truck', 'f_ticket', 'f_gross', 'f_tare']);
  const gross = screen.getByLabelText('Gross');
  expect(gross).toHaveAttribute('inputmode', 'decimal');
  expect(gross).toHaveAttribute('aria-required', 'true');
  expect(screen.getByLabelText('Tare')).toHaveAttribute('inputmode', 'decimal');
  expect(screen.getByLabelText('Ticket')).not.toHaveAttribute('inputmode');
  for (const name of ['Date', 'Notes', 'Net weight']) expect(screen.queryByLabelText(name)).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to tables' })).toHaveAttribute('href', '/apps/app1');
});

test('a required field says Required in words beside its name, and an optional one does not', async () => {
  mockApi(base);
  renderApp(<App />, '/forms/fm1');
  await screen.findByRole('heading', { name: 'Load entry' });
  const line = (id: string) => document.querySelector<HTMLElement>(`.form-fill [data-field-id="${id}"]`)!;
  for (const id of ['f_unit', 'f_truck', 'f_gross']) expect(within(line(id)).getByText('Required')).toBeVisible();
  for (const id of ['f_ticket', 'f_tare']) expect(within(line(id)).queryByText('Required')).not.toBeInTheDocument();
});

test('every kind of field gets its input, starting from the form\'s defaults; today is the account\'s date', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-05T10:30:00Z'));     // 2026-12-06 00:30 in Kiritimati
  try {
    mockApi({ ...base, 'GET /api/forms/fm2': { body: everything }, 'POST /api/forms/fm2/records': { status: 201, body: saved1 } });
    renderApp(<App />, '/forms/fm2');
    const user = userEvent.setup();
    expect(await screen.findByLabelText('Note')).toHaveValue('T-');
    expect(screen.getByLabelText('Count')).toHaveAttribute('inputmode', 'decimal');
    expect(screen.getByLabelText('Count')).toHaveValue('12.5');
    expect(screen.getByLabelText('Due')).toHaveValue('2027-01-15');
    expect(screen.getByLabelText('Day')).toHaveAttribute('type', 'date');
    expect(screen.getByLabelText('Day')).toHaveValue('2026-12-06');
    const done = screen.getByRole('group', { name: 'Done' });
    expect(within(done).getByRole('button', { name: 'Yes' })).toHaveAttribute('aria-pressed', 'true');
    const size = screen.getByRole('group', { name: 'Size' });
    expect(within(size).getAllByRole('button').map((b) => [b.textContent, b.getAttribute('aria-pressed')]))
      .toEqual([['S', 'false'], ['M', 'true'], ['L', 'false']]);
    expect(within(screen.getByRole('combobox', { name: 'Colour' })).getAllByRole('option').map((o) => o.textContent))
      .toEqual(['', 'Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Indigo', 'Violet']);
    expect(within(screen.getByRole('group', { name: 'Unit' })).getByRole('link', { name: 'North 40' })).toBeInTheDocument();
    await user.click(within(done).getByRole('button', { name: 'No' }));
    await user.click(within(size).getByRole('button', { name: 'M' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Colour' }), 'Indigo');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(calls('POST')).toHaveLength(1));
    expect(bodies('POST')[0]).toEqual({ values: { f_k_text: 'T-', f_k_num: 12.5, f_k_date: '2026-12-06', f_k_check: false, f_k_big: 'Indigo', f_k_link: '1',
      f_k_due: '2027-01-15' } });
  } finally {
    vi.useRealTimers();
  }
});

test('Save sends the inputs that have a value, then shows the saved record through the form with Saved and its calculated lines', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 201, body: saved1 }, 'GET /api/tables/t12/records/l1': { body: saved1 } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await fillLoad(user);
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(screen.getByLabelText('Net weight')).toHaveTextContent('50000');
  expect(screen.getByLabelText('Ticket')).toHaveValue('T-101');
  expect(bodies('POST')).toEqual([{ values: { f_unit: '1', f_truck: '5', f_ticket: 'T-101', f_gross: 80000, f_tare: 30000 } }]);
});

test('a refused save keeps what was typed, shows each message under its input, and brings the first into view', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { f_tare: 'Enter a number', f_gross: 'This field is required' } } } } });
  const scrolled = vi.fn();
  Element.prototype.scrollIntoView = scrolled;
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await user.type(screen.getByLabelText('Ticket'), 'T-101');
  await user.type(screen.getByLabelText('Tare'), 'abc');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const gross = screen.getByLabelText('Gross');
  await vi.waitFor(() => expect(gross).toHaveAccessibleDescription('This field is required'));
  expect(screen.getByLabelText('Tare')).toHaveAccessibleDescription('Enter a number');
  expect(screen.getByLabelText('Ticket')).toHaveValue('T-101');
  expect(screen.getByLabelText('Tare')).toHaveValue('abc');
  expect(gross).toHaveFocus();
  expect(scrolled.mock.contexts[0]).toBe(gross);
  expect(scrolled).toHaveBeenCalledWith({ block: 'center' });
  // A message goes once its field is edited; the others stay.
  await user.type(gross, '8');
  expect(gross).not.toHaveAccessibleDescription();
  expect(screen.getByLabelText('Tare')).toHaveAccessibleDescription('Enter a number');
});

test('a message for a button group is the group\'s description, and a message for a link is the picker\'s', async () => {
  mockApi({ ...base, 'GET /api/forms/fm2': { body: everything }, 'POST /api/forms/fm2/records': { status: 422, body: { error: { code: 'invalid',
    message: 'Some fields need attention', fields: { f_k_small: 'Choose one of the choices', f_k_link: 'That record no longer exists' } } } } });
  renderApp(<App />, '/forms/fm2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Everything' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const size = screen.getByRole('group', { name: 'Size' });
  await vi.waitFor(() => expect(size).toHaveAccessibleDescription('Choose one of the choices'));
  expect(screen.getByRole('group', { name: 'Unit' })).toHaveAccessibleDescription('That record no longer exists');
  expect(within(size).getByRole('button', { name: 'S' })).toHaveFocus();
});

test('a busy answer says Not saved, keeps the entry, and Try again sends the same entry', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 503, body: { error: { code: 'busy', message: BUSY } } } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await fillLoad(user);
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(`Not saved. ${BUSY}`);
  expect(screen.getByLabelText('Gross')).toHaveValue('80000');
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 201, body: saved1 }, 'GET /api/tables/t12/records/l1': { body: saved1 } });
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(bodies('POST')).toHaveLength(2);
  expect(bodies('POST')[1]).toEqual(bodies('POST')[0]);
});

test('a refusal with no field of the form shows its message and keeps the entry', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to add records here." } } } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await user.type(screen.getByLabelText('Ticket'), 'T-7');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent("You don't have access to add records here.");
  expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  expect(screen.getByLabelText('Ticket')).toHaveValue('T-7');
  expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
});

test('Save is disabled while the entry is on its way', async () => {
  const gate = { release: () => {} };
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (url.pathname === '/api/forms/fm1') return JSON.stringify(loadView);
    if (req.method === 'POST') {
      await new Promise<void>((resolve) => { gate.release = resolve; });
      return { status: 503, body: JSON.stringify({ error: { code: 'busy', message: BUSY } }) };
    }
    return { status: 404, body: '{}' };
  });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await user.type(screen.getByLabelText('Ticket'), 'T-101');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled());
  gate.release();
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
  expect(calls('POST')).toHaveLength(1);
});

/** `everything` with Done and Size required. */
const requiredKinds = { ...everything, form: { ...everything.form, fields: everything.form.fields.map((e) =>
  (e.fieldId === 'f_k_check' || e.fieldId === 'f_k_small' ? { ...e, required: true } : e)) } };

test('a required button group is described as Required, and with its message too after a refusal', async () => {
  mockApi({ ...base, 'GET /api/forms/fm2': { body: requiredKinds }, 'POST /api/forms/fm2/records': { status: 422, body: { error: { code: 'invalid',
    message: 'Some fields need attention', fields: { f_k_small: 'Choose one of the choices' } } } } });
  renderApp(<App />, '/forms/fm2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Everything' });
  const size = screen.getByRole('group', { name: 'Size' });
  expect(size).toHaveAccessibleDescription('Required');
  expect(screen.getByRole('group', { name: 'Done' })).toHaveAccessibleDescription('Required');
  expect(screen.getByRole('group', { name: 'Unit' })).not.toHaveAccessibleDescription();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(size).toHaveAccessibleDescription('Required Choose one of the choices'));
});

test('a required link field\'s search box is aria-required', async () => {
  mockApi(base);
  renderApp(<App />, '/forms/fm1');
  await screen.findByRole('heading', { name: 'Load entry' });
  expect(screen.getByRole('searchbox', { name: 'Search for Farm unit' })).toHaveAttribute('aria-required', 'true');
});

test('while an entry is on its way the input being typed in keeps focus and takes no typing; after the answer it takes typing again', async () => {
  const gate = { release: () => {} };
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (url.pathname === '/api/forms/fm1') return JSON.stringify(loadView);
    if (req.method === 'POST') {
      await new Promise<void>((resolve) => { gate.release = resolve; });
      return { status: 503, body: JSON.stringify({ error: { code: 'busy', message: BUSY } }) };
    }
    return { status: 404, body: '{}' };
  });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  const ticket = screen.getByLabelText('Ticket');
  await user.type(ticket, 'T-101{Enter}');
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled());
  expect(ticket).toHaveFocus();
  expect(ticket).toHaveAttribute('readonly');
  await user.type(ticket, 'X');
  expect(ticket).toHaveValue('T-101');
  gate.release();
  expect(await screen.findByRole('alert')).toHaveTextContent(`Not saved. ${BUSY}`);
  expect(ticket).toHaveFocus();
  expect(ticket).not.toHaveAttribute('readonly');
  expect(ticket).toHaveValue('T-101');
  await user.type(ticket, '2');
  expect(ticket).toHaveValue('T-1012');
  expect(calls('POST')).toHaveLength(1);
});

test('a conflict on a new entry shows its message and leaves the entry editable', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 409, body: { error: { code: 'conflict', message: 'Changed' } } } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await user.type(screen.getByLabelText('Ticket'), 'T-9');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(RECORD_CHANGED);
  expect(screen.getByLabelText('Ticket')).toBeEnabled();
  expect(screen.getByLabelText('Ticket')).toHaveValue('T-9');
  expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
});

test('a form id that is not a plain id is still asked for as a form, and is not found', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  renderApp(<App />, '/forms/..%2Fme');
  expect(await screen.findByText("This form doesn't exist or you don't have access to it.")).toBeInTheDocument();
  const asked = fetchMock.mock.calls.map((c) => new URL(String(c[0]), 'http://localhost').pathname).filter((p) => p !== '/api/me');
  expect(asked).toEqual(['/api/forms/..%2Fme']);
});

/** Answers fetches for the Everything form; the first POST waits for `gate.release` and every POST answers busy. */
function gatedEverything() {
  const gate = { release: () => {} };
  let first = true;
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (url.pathname === '/api/forms/fm2') return JSON.stringify(everything);
    if (req.method === 'POST') {
      if (first) {
        first = false;
        await new Promise<void>((resolve) => { gate.release = resolve; });
      }
      return { status: 503, body: JSON.stringify({ error: { code: 'busy', message: BUSY } }) };
    }
    return { status: 404, body: '{}' };
  });
  return gate;
}

test('a change that reaches the date input while the entry is on its way is not shown, and Try again sends what was sent', async () => {
  const gate = gatedEverything();
  renderApp(<App />, '/forms/fm2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Everything' });
  const due = screen.getByLabelText('Due');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled());
  fireEvent.change(due, { target: { value: '2027-03-04' } });
  expect(due).toHaveValue('2027-01-15');
  gate.release();
  expect(await screen.findByRole('alert')).toHaveTextContent(`Not saved. ${BUSY}`);
  expect(due).toHaveValue('2027-01-15');
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await vi.waitFor(() => expect(calls('POST')).toHaveLength(2));
  expect(bodies('POST')[1]).toEqual(bodies('POST')[0]);
  expect(bodies('POST')[0].values.f_k_due).toBe('2027-01-15');
});

test('while the entry is on its way, buttons, the choice list and the link picker say they are unavailable and change nothing', async () => {
  const gate = gatedEverything();
  renderApp(<App />, '/forms/fm2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Everything' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled());
  const size = screen.getByRole('group', { name: 'Size' });
  const done = screen.getByRole('group', { name: 'Done' });
  const unit = screen.getByRole('group', { name: 'Unit' });
  const colour = screen.getByRole('combobox', { name: 'Colour' });
  const held = [...within(size).getAllByRole('button'), ...within(done).getAllByRole('button'), colour,
    within(unit).getByRole('button', { name: 'Change' }), within(unit).getByRole('button', { name: 'Clear' })];
  for (const control of held) expect(control).toHaveAttribute('aria-disabled', 'true');
  await user.click(within(size).getByRole('button', { name: 'S' }));
  await user.click(within(done).getByRole('button', { name: 'No' }));
  await user.selectOptions(colour, 'Red');
  await user.click(within(unit).getByRole('button', { name: 'Change' }));
  await user.click(within(unit).getByRole('button', { name: 'Clear' }));
  expect(within(size).getByRole('button', { name: 'M' })).toHaveAttribute('aria-pressed', 'true');
  expect(within(size).getByRole('button', { name: 'S' })).toHaveAttribute('aria-pressed', 'false');
  expect(within(done).getByRole('button', { name: 'Yes' })).toHaveAttribute('aria-pressed', 'true');
  expect(colour).toHaveValue('');
  expect(within(unit).getByRole('link', { name: 'North 40' })).toBeInTheDocument();
  expect(within(unit).queryByRole('searchbox')).not.toBeInTheDocument();
  gate.release();
  expect(await screen.findByRole('alert')).toHaveTextContent(`Not saved. ${BUSY}`);
  for (const control of held) expect(control).not.toHaveAttribute('aria-disabled');
  await user.click(within(size).getByRole('button', { name: 'S' }));
  expect(within(size).getByRole('button', { name: 'S' })).toHaveAttribute('aria-pressed', 'true');
});
