import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { App } from '../App';
import { FormEntry } from './FormEntry';
import { mockApi, mockApiHolding, owner, renderApp } from '../test-utils';
import { standing } from '../account/fixtures';
import { FORM_CHANGED, RECORD_CHANGED } from '../tables/saveFailure';
import { NORTH, driverEntry, driverLoads, driverView, entry, everything, load, loadEntry, loads, loadView, pickerLists, saved1, ticketView } from './fixtures';
import { people } from '../tables/fixtures';
import { ApiFailure, answerFailure } from '../api/client';
import { fileValue, gateSends, picked, type Send } from '../files/fakeSends';

vi.mock('../files/transport', async (original) => ({ ...(await original<typeof import('../files/transport')>()), sendFile: vi.fn() }));

let sends: Send[];
beforeEach(() => { sends = gateSends(); });

const BUSY = 'Someone else is changing this app. Try again.';
const base = { 'GET /api/me': { body: owner }, 'GET /api/apps/app1/forms': { body: [] }, 'GET /api/forms/fm1': { body: loadView }, ...pickerLists };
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
  expect(bodies('POST')).toEqual([{ values: { f_unit: '1', f_truck: '5', f_ticket: 'T-101', f_gross: '80000', f_tare: '30000' } }]);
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
  await vi.waitFor(() => expect(gross).toHaveFocus());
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
  await vi.waitFor(() => expect(within(size).getByRole('button', { name: 'S' })).toHaveFocus());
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
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'true'));
  gate.release();
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
  expect(calls('POST')).toHaveLength(1);
});

test('Save is held while the entry is out, keeping focus, and a second press sends nothing', async () => {
  const gate = mockApiHolding({ ...base, 'POST /api/forms/fm1/records': { status: 503, body: { error: { code: 'busy', message: BUSY } } } }, 'POST /api/forms/fm1/records');
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await user.type(screen.getByLabelText('Ticket'), 'T-101');
  const save = screen.getByRole('button', { name: 'Save' });
  await user.click(save);
  await vi.waitFor(() => expect(calls('POST')).toHaveLength(1));
  await vi.waitFor(() => expect(save).toHaveAttribute('aria-disabled', 'true'));
  expect(save).toBeEnabled();
  expect(save).toHaveFocus();
  expect(screen.getByRole('button', { name: 'Save and add another' })).toHaveAttribute('aria-disabled', 'true');
  await user.keyboard('{Enter}');
  await user.click(screen.getByRole('button', { name: 'Save and add another' }));
  expect(calls('POST')).toHaveLength(1);
  gate.release();
  expect(await screen.findByRole('alert')).toHaveTextContent(`Not saved. ${BUSY}`);
  expect(save).not.toHaveAttribute('aria-disabled');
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

test('while an entry is on its way the input being typed in keeps focus and takes no typing; after the answer the alert has focus and the input takes typing again', async () => {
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
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'true'));
  expect(ticket).toHaveFocus();
  expect(ticket).toHaveAttribute('readonly');
  await user.type(ticket, 'X');
  expect(ticket).toHaveValue('T-101');
  gate.release();
  expect(await screen.findByRole('alert')).toHaveTextContent(`Not saved. ${BUSY}`);
  // A failure with no message under an input is brought to the person: its alert, right above the buttons, has focus.
  await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
  expect(ticket).not.toHaveAttribute('readonly');
  expect(ticket).toHaveValue('T-101');
  await user.click(ticket);
  await user.type(ticket, '2');
  expect(ticket).toHaveValue('T-1012');
  expect(calls('POST')).toHaveLength(1);
});

test('a conflict on a new entry offers Reload the form, never a Reload of a record there is not, and leaves the entry editable', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 409, body: { error: { code: 'conflict', message: 'Changed' } } } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await user.type(screen.getByLabelText('Ticket'), 'T-9');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(FORM_CHANGED);
  expect(alert).not.toHaveTextContent(RECORD_CHANGED);
  expect(within(alert).getByRole('button', { name: 'Reload the form' })).toBeInTheDocument();
  expect(within(alert).queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
  expect(screen.getByLabelText('Ticket')).toBeEnabled();
  expect(screen.getByLabelText('Ticket')).toHaveValue('T-9');
  expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
});

test('a form id that is not a plain id is still asked for as a form, and is not found', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  renderApp(<App />, '/forms/..%2Fme');
  expect(await screen.findByText("This form doesn't exist or you don't have access to it.")).toBeInTheDocument();
  const asked = fetchMock.mock.calls.map((c) => new URL(String(c[0]), 'http://localhost').pathname).filter((p) => p !== '/api/me' && p !== '/api/account/standing');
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
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'true'));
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
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'true'));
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

function Where() {
  const location = useLocation();
  return <output aria-label="Where">{`${location.pathname} ${location.key}`}</output>;
}

test('Save and add another saves, says so, and opens the next entry with the kept fields filled and the cursor on the first empty one', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 201, body: saved1 } });
  renderApp(<><App /><Where /></>, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  const where = screen.getByLabelText('Where').textContent;
  await fillLoad(user);
  await user.click(screen.getByRole('button', { name: 'Save and add another' }));
  expect(await screen.findByText('Saved T-101')).toBeInTheDocument();
  expect(within(screen.getByRole('group', { name: 'Farm unit' })).getByRole('link', { name: 'North 40' })).toBeInTheDocument();
  expect(within(screen.getByRole('group', { name: 'Truck' })).getByRole('link', { name: 'Truck 1' })).toBeInTheDocument();
  for (const name of ['Ticket', 'Gross', 'Tare']) expect(screen.getByLabelText(name)).toHaveValue('');
  await vi.waitFor(() => expect(screen.getByLabelText('Ticket')).toHaveFocus());
  expect(screen.queryByLabelText('Net weight')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Where').textContent).toBe(where);
  await user.type(screen.getByLabelText('Ticket'), 'T-102');
  await user.type(screen.getByLabelText('Gross'), '61000.5');
  await user.click(screen.getByRole('button', { name: 'Save and add another' }));
  await vi.waitFor(() => expect(bodies('POST')).toHaveLength(2));
  expect(bodies('POST')[1]).toEqual({ values: { f_unit: '1', f_truck: '5', f_ticket: 'T-102', f_gross: '61000.5' } });
  expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
});

/** Answers the Load entry form; each POST waits for its own `gate.release`, then answers with `saved1`. */
function gatedLoads() {
  const gate = { release: () => {} };
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (url.pathname === '/api/forms/fm1') return JSON.stringify(loadView);
    const listed = pickerLists[`GET ${url.pathname}` as keyof typeof pickerLists];
    if (req.method === 'GET' && listed) return JSON.stringify(listed.body);
    if (req.method === 'POST') {
      await new Promise<void>((resolve) => { gate.release = resolve; });
      return { status: 201, body: JSON.stringify(saved1) };
    }
    return { status: 404, body: '{}' };
  });
  return gate;
}

test('while Save and add another is out, both buttons are disabled and the input that had focus keeps it; then the cursor moves to the first empty input', async () => {
  const gate = gatedLoads();
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await fillLoad(user);
  const tare = screen.getByLabelText('Tare');
  expect(tare).toHaveFocus();
  await user.click(screen.getByRole('button', { name: 'Save and add another' }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save and add another' })).toHaveAttribute('aria-disabled', 'true'));
  expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'true');
  expect(tare).toHaveFocus();
  expect(tare).toHaveAttribute('readonly');
  gate.release();
  expect(await screen.findByText('Saved T-101')).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByLabelText('Ticket')).toHaveFocus());
  expect(screen.getByRole('button', { name: 'Save and add another' })).toBeEnabled();
});

test('a double tap on Save and add another sends one entry', async () => {
  const gate = gatedLoads();
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await fillLoad(user);
  await user.dblClick(screen.getByRole('button', { name: 'Save and add another' }));
  await vi.waitFor(() => expect(calls('POST')).toHaveLength(1));
  // The answer is still held back, so a second entry could only have been sent by the second tap.
  await user.click(screen.getByRole('button', { name: 'Save and add another' }));
  expect(calls('POST')).toHaveLength(1);
  gate.release();
  expect(await screen.findByText('Saved T-101')).toBeInTheDocument();
  expect(calls('POST')).toHaveLength(1);
});

test('the next entry starts with today\'s date as it is then', async () => {
  const shownDate = { ...loadView, form: { ...loadView.form,
    fields: loadView.form.fields.map((e) => (e.fieldId === 'f_date' ? { ...e, hidden: false } : e)) } };
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-05T07:59:00Z'));     // 23:59 on the 4th in Los Angeles
  try {
    mockApi({ ...base, 'GET /api/forms/fm1': { body: shownDate }, 'POST /api/forms/fm1/records': { status: 201, body: saved1 } });
    renderApp(<App />, '/forms/fm1');
    const user = userEvent.setup();
    expect(await screen.findByLabelText('Date')).toHaveValue('2026-12-04');
    await fillLoad(user);
    vi.setSystemTime(new Date('2026-12-05T08:01:00Z'));
    await user.click(screen.getByRole('button', { name: 'Save and add another' }));
    await screen.findByText('Saved T-101');
    expect(screen.getByLabelText('Date')).toHaveValue('2026-12-05');
    expect(bodies('POST')[0].values.f_date).toBe('2026-12-04');
  } finally {
    vi.useRealTimers();
  }
});

test('a kept input cleared before saving starts empty in the next entry, and takes the cursor', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 201, body: saved1 } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await fillLoad(user);
  await user.click(within(screen.getByRole('group', { name: 'Truck' })).getByRole('button', { name: 'Clear' }));
  await user.click(screen.getByRole('button', { name: 'Save and add another' }));
  await screen.findByText('Saved T-101');
  expect(bodies('POST')[0].values).not.toHaveProperty('f_truck');
  expect(within(screen.getByRole('group', { name: 'Farm unit' })).getByRole('link', { name: 'North 40' })).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('searchbox', { name: 'Search for Truck' })).toHaveFocus());
});

test('a saved record with no name is named as the rest of the app names it', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 201, body: { ...saved1, label: '' } } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await user.type(screen.getByLabelText('Ticket'), 'T-101');
  await user.click(screen.getByRole('button', { name: 'Save and add another' }));
  expect(await screen.findByText('Saved Record l1')).toBeInTheDocument();
});

test('leaving with typed values asks first; Stay keeps them and Leave goes', async () => {
  mockApi({ ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/apps/app1/tables': { body: [] } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await user.type(screen.getByLabelText('Ticket'), 'T-101');
  const closing = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(closing);
  expect(closing.defaultPrevented).toBe(true);
  const back = screen.getByRole('link', { name: 'Back to tables' });
  await user.click(back);
  const ask = await screen.findByRole('alertdialog', { name: 'Leave this form? What you typed or added will be lost.' });
  // Staying is where a stray Enter lands.
  await vi.waitFor(() => expect(within(ask).getByRole('button', { name: 'Stay' })).toHaveFocus());
  await user.click(within(ask).getByRole('button', { name: 'Stay' }));
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(back).toHaveFocus();
  expect(screen.getByLabelText('Ticket')).toHaveValue('T-101');
  await user.click(screen.getByRole('link', { name: 'Back to tables' }));
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Leave' }));
  expect(await screen.findByRole('button', { name: 'New table' })).toBeInTheDocument();
});

test('typing a value and taking it back out is no change', async () => {
  mockApi(base);
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await user.type(screen.getByLabelText('Ticket'), 'T');
  await user.clear(screen.getByLabelText('Ticket'));
  const closing = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(closing);
  expect(closing.defaultPrevented).toBe(false);
});

test('an untouched entry, or a fresh one holding only kept values, leaves without asking', async () => {
  mockApi({ ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/apps/app1/tables': { body: [] }, 'POST /api/forms/fm1/records': { status: 201, body: saved1 } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  const closing = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(closing);
  expect(closing.defaultPrevented).toBe(false);
  await fillLoad(user);
  await user.click(screen.getByRole('button', { name: 'Save and add another' }));
  await screen.findByText('Saved T-101');
  const again = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(again);
  expect(again.defaultPrevented).toBe(false);
  await user.click(screen.getByRole('link', { name: 'Back to tables' }));
  expect(await screen.findByRole('button', { name: 'New table' })).toBeInTheDocument();
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

test('Save goes to the saved record without asking, and leaves no leave prompt behind', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 201, body: saved1 }, 'GET /api/tables/t12/records/l1': { body: saved1 } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await fillLoad(user);
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  const closing = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(closing);
  expect(closing.defaultPrevented).toBe(false);
});

test('a save refused because the form changed offers Reload the form, which keeps what was typed for the fields still on it', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { f_ticket: 'This field is not on this form' } } } } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await fillLoad(user);
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('This form has changed since you opened it. Reload it to carry on; what you typed is kept.');
  const withoutTicket = { ...loadView, form: { ...loadView.form, fields: loadView.form.fields.filter((e) => e.fieldId !== 'f_ticket') } };
  mockApi({ ...base, 'GET /api/forms/fm1': { body: withoutTicket }, 'POST /api/forms/fm1/records': { status: 201, body: saved1 },
    'GET /api/tables/t12/records/l1': { body: saved1 } });
  await user.click(within(alert).getByRole('button', { name: 'Reload the form' }));
  await vi.waitFor(() => expect(screen.queryByLabelText('Ticket')).not.toBeInTheDocument());
  expect(screen.getByLabelText('Gross')).toHaveValue('80000');
  expect(within(screen.getByRole('group', { name: 'Farm unit' })).getByRole('link', { name: 'North 40' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText('Saved');
  expect(bodies('POST')[1]).toEqual({ values: { f_unit: '1', f_truck: '5', f_gross: '80000', f_tare: '30000' } });
  // Ticket was typed, but it left the form, so it is not sent.
  expect(bodies('POST')[1].values).not.toHaveProperty('f_ticket');
});

test('a message under a field the page does not show offers Reload the form and keeps every typed value', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { f_notes: 'Enter text' } } } } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await fillLoad(user);
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(FORM_CHANGED);
  expect(alert).not.toHaveTextContent('Enter text');
  const withNotes = { ...loadView, form: { ...loadView.form, fields: [...loadView.form.fields, entry('f_notes', { default: 'Wet' })] } };
  mockApi({ ...base, 'GET /api/forms/fm1': { body: withNotes } });
  await user.click(within(alert).getByRole('button', { name: 'Reload the form' }));
  // An input newly on the form starts from its default; every typed value is still there.
  expect(await screen.findByLabelText('Notes')).toHaveValue('Wet');
  expect(screen.getByLabelText('Ticket')).toHaveValue('T-101');
  expect(screen.getByLabelText('Gross')).toHaveValue('80000');
  expect(screen.getByLabelText('Tare')).toHaveValue('30000');
  expect(within(screen.getByRole('group', { name: 'Farm unit' })).getByRole('link', { name: 'North 40' })).toBeInTheDocument();
  expect(within(screen.getByRole('group', { name: 'Truck' })).getByRole('link', { name: 'Truck 1' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('a reload of the form that fails says why and keeps the entry', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { f_ticket: 'This field is not on this form' } } } } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await user.type(screen.getByLabelText('Ticket'), 'T-101');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  mockApi({ ...base, 'GET /api/forms/fm1': { status: 503, body: { error: { code: 'busy', message: BUSY } } } });
  await user.click(within(alert).getByRole('button', { name: 'Reload the form' }));
  await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(BUSY));
  expect(screen.getByLabelText('Ticket')).toHaveValue('T-101');
});

test('a save refused the same way twice offers Reload the form', async () => {
  const FORBIDDEN = "You don't have access to this table";
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 403, body: { error: { code: 'forbidden', message: FORBIDDEN } } } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await user.type(screen.getByLabelText('Ticket'), 'T-101');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(FORBIDDEN);
  expect(screen.queryByRole('button', { name: 'Reload the form' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('button', { name: 'Reload the form' })).toBeInTheDocument();
  expect(screen.getByLabelText('Ticket')).toHaveValue('T-101');
  const formGets = () => fetchMock.mock.calls.filter((c) => String(c[0]) === '/api/forms/fm1').length;
  const before = formGets();
  await user.click(screen.getByRole('button', { name: 'Reload the form' }));
  await vi.waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  expect(formGets()).toBe(before + 1);
  expect(screen.getByLabelText('Ticket')).toHaveValue('T-101');
});

test('every entry after Save and add another starts with the values the page gave it again, and is not a change', async () => {
  // Farm unit is not kept here: it comes back because the page gives it, as when adding from a farm unit's own page.
  const notKept = { ...loadEntry, fields: loadEntry.fields.map((e) => (e.fieldId === 'f_unit' ? { ...e, keep: false } : e)) };
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 201, body: saved1 } });
  const create = vi.fn(async (values: Record<string, unknown>) => {
    await fetch('/api/forms/fm1/records', { method: 'POST', body: JSON.stringify({ values }) });
    return saved1;
  });
  renderApp(<FormEntry table={loads} form={notKept} timeZone="America/Los_Angeles" initial={{ f_unit: NORTH }}
    back={{ to: '/', label: 'Back' }} create={create} onSaved={() => {}} />);
  const user = userEvent.setup();
  expect(within(await screen.findByRole('group', { name: 'Farm unit' })).getByRole('link', { name: 'North 40' })).toBeInTheDocument();
  await pick(user, 'Truck', 'Truck 1');
  await user.type(screen.getByLabelText('Ticket'), 'T-101');
  await user.click(screen.getByRole('button', { name: 'Save and add another' }));
  await screen.findByText('Saved T-101');
  expect(within(screen.getByRole('group', { name: 'Farm unit' })).getByRole('link', { name: 'North 40' })).toBeInTheDocument();
  const closing = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(closing);
  expect(closing.defaultPrevented).toBe(false);
  await user.type(screen.getByLabelText('Ticket'), 'T-102');
  await user.click(screen.getByRole('button', { name: 'Save and add another' }));
  await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  expect(create.mock.calls[1]?.[0]).toEqual({ f_unit: '1', f_truck: '5', f_ticket: 'T-102' });
  expect(bodies('POST')[1]).toEqual({ values: { f_unit: '1', f_truck: '5', f_ticket: 'T-102' } });
});

test('a saved entry opens from the save\'s answer: when the fetch of its fresh copy fails, the page still shows it with Saved', async () => {
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (url.pathname === '/api/forms/fm1') return JSON.stringify(loadView);
    if (url.pathname.startsWith('/api/tables/t10/') || url.pathname.startsWith('/api/tables/t11/')) {
      return JSON.stringify(pickerLists[`GET ${url.pathname}` as keyof typeof pickerLists].body);
    }
    if (req.method === 'POST') return { status: 201, body: JSON.stringify(saved1) };
    if (url.pathname === '/api/tables/t12/records/l1') throw new TypeError('Failed to fetch');
    return { status: 404, body: '{}' };
  });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await fillLoad(user);
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]) === '/api/tables/t12/records/l1')).toBe(true));
  // The failed fetch behind the page changes nothing on it.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.getByText('Saved')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Ticket')).toHaveValue('T-101');
  expect(screen.getByLabelText('Gross')).toHaveValue('80000');
});

test('after Save the saved record\'s page puts focus on its heading, and Saved arrives in a status region already there', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 201, body: saved1 }, 'GET /api/tables/t12/records/l1': { body: saved1 } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await fillLoad(user);
  // Each status region as it is first put on the page, with the text it held then.
  const added: string[] = [];
  const watch = new MutationObserver((changes) => {
    for (const change of changes) {
      for (const node of change.addedNodes) {
        if (!(node instanceof Element)) continue;
        for (const el of [node, ...node.querySelectorAll('.saved')]) if (el.classList.contains('saved')) added.push(el.textContent ?? '');
      }
    }
  });
  watch.observe(document.body, { childList: true, subtree: true });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  watch.disconnect();
  expect(added).toEqual(['']);
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Load entry' })).toHaveFocus());
});

describe('a failed save with no message under an input brings its alert, right above the buttons, to the person', () => {
  const failures: [string, { status: number; body: unknown } | 'offline', string][] = [
    ['busy', { status: 503, body: { error: { code: 'busy', message: BUSY } } }, `Not saved. ${BUSY}`],
    ['a lost connection', 'offline', "Not saved. Can't reach Shortline. Check your connection and try again."],
    ['a refusal', { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to add records here." } } }, "You don't have access to add records here."],
    ['a changed form', { status: 409, body: { error: { code: 'conflict', message: 'Changed' } } }, FORM_CHANGED],
    ['a session that ended', { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } }, 'Not saved. Your session ended. Sign in, then try again.'],
  ];
  test.each(failures)('%s', async (_name, answer, text) => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { scrolled.push(this); };
    fetchMock.mockResponse(async (req) => {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/api/me') return JSON.stringify(owner);
      if (url.pathname === '/api/forms/fm1') return JSON.stringify(loadView);
      if (req.method === 'POST') {
        if (answer === 'offline') throw new TypeError('Failed to fetch');
        return { status: answer.status, body: JSON.stringify(answer.body) };
      }
      return { status: 404, body: '{}' };
    });
    renderApp(<App />, '/forms/fm1');
    const user = userEvent.setup();
    await screen.findByRole('heading', { name: 'Load entry' });
    await user.type(screen.getByLabelText('Ticket'), 'T-7');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByText(text, { selector: '[role="alert"] span' });
    const box = alert.closest('[role="alert"]') as HTMLElement;
    // Inside the form, after its fields and right before its buttons.
    expect(box.nextElementSibling).toContainElement(screen.getByRole('button', { name: 'Save' }));
    expect(box.closest('form')).toContainElement(screen.getByLabelText('Ticket'));
    expect(scrolled).toContain(box);
    if (answer !== 'offline' && answer.status === 401) {
      // The dialog over the page keeps focus; the alert is in view once it closes.
      expect(await screen.findByRole('dialog', { name: 'Your session ended' })).toContainElement(document.activeElement as HTMLElement);
    } else {
      await vi.waitFor(() => expect(box).toHaveFocus());
    }
    expect(screen.getByLabelText('Ticket')).toHaveValue('T-7');
  });
});

const ticketBase = { ...base, 'GET /api/forms/fm3': { body: ticketView } };
const UPLOADS_BUSY = 'Too many uploads at once. Try again in a moment.';
const addFiles = (user: ReturnType<typeof userEvent.setup>, label: string, ...files: File[]) => user.upload(screen.getByLabelText(`Add files to ${label}`), files);
/** Whether closing the tab now would be asked about. */
function leavingAsks(): boolean {
  const closing = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(closing);
  return closing.defaultPrevented;
}
/** The names of the files a field holds, in order. */
const filesIn = (label: string) => within(screen.getByRole('group', { name: label })).queryAllByRole('link').map((a) => a.getAttribute('aria-label'));

test('Save waits for the uploads, and a failed upload does not block it; the files that finished are sent as their ids', async () => {
  mockApi({ ...ticketBase, 'POST /api/forms/fm3/records': { status: 201, body: saved1 }, 'GET /api/tables/t12/records/l1': { body: saved1 } });
  renderApp(<App />, '/forms/fm3');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load with ticket' });
  await fillLoad(user);
  await addFiles(user, 'Scale ticket', picked('ticket.jpg'), picked('second.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  expect(sends[0]!.path).toBe('/api/tables/t12/fields/f_scale/files');
  const save = screen.getByRole('button', { name: 'Save' });
  const another = screen.getByRole('button', { name: 'Save and add another' });
  expect([save, another].map((b) => (b as HTMLButtonElement).disabled)).toEqual([true, true]);
  expect(screen.getByText('Wait for the uploads to finish')).toBeInTheDocument();
  fireEvent.submit(document.querySelector('.form-fill')!);
  expect(calls('POST')).toHaveLength(0);
  sends[0]!.finish(fileValue(1, { name: 'ticket.jpg' }));
  sends[1]!.fail(new ApiFailure('busy', UPLOADS_BUSY, undefined, 503));
  await vi.waitFor(() => expect(save).toBeEnabled());
  expect(another).toBeEnabled();
  expect(screen.queryByText('Wait for the uploads to finish')).not.toBeInTheDocument();
  expect(screen.getByText(`Not uploaded. ${UPLOADS_BUSY}`)).toBeInTheDocument();
  await user.click(save);
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(bodies('POST')).toEqual([{ values: { f_unit: '1', f_truck: '5', f_ticket: 'T-101', f_gross: '80000', f_tare: '30000', f_scale: ['file1'] } }]);
});

test('Enter in a text box while a file uploads sends nothing, and the status line, there and empty from the start, says why', async () => {
  mockApi({ ...ticketBase, 'POST /api/forms/fm3/records': { status: 201, body: saved1 }, 'GET /api/tables/t12/records/l1': { body: saved1 } });
  renderApp(<App />, '/forms/fm3');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load with ticket' });
  const hold = document.querySelector('.uploads-hold')!;
  expect(hold).toHaveAttribute('role', 'status');
  expect(hold).toBeEmptyDOMElement();
  await fillLoad(user);
  await addFiles(user, 'Scale ticket', picked('ticket.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  expect(hold).toHaveTextContent('Wait for the uploads to finish');
  await user.type(screen.getByLabelText('Ticket'), '{Enter}');
  expect(calls('POST')).toHaveLength(0);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  sends[0]!.finish(fileValue(1, { name: 'ticket.jpg' }));
  await vi.waitFor(() => expect(hold).toBeEmptyDOMElement());
  await user.type(screen.getByLabelText('Ticket'), '{Enter}');
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(bodies('POST')).toHaveLength(1);
  expect(bodies('POST')[0].values.f_scale).toEqual(['file1']);
});

test('a form with no attachment field never shows the status line\'s text', async () => {
  mockApi(base);
  renderApp(<App />, '/forms/fm1');
  await screen.findByRole('heading', { name: 'Load entry' });
  expect(document.querySelector('.uploads-hold')).toBeEmptyDOMElement();
  expect(screen.queryByText('Wait for the uploads to finish')).not.toBeInTheDocument();
});

test('uploads finishing together all land, in the order they were picked', async () => {
  mockApi(ticketBase);
  renderApp(<App />, '/forms/fm3');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load with ticket' });
  await addFiles(user, 'Scale ticket', picked('a.jpg'), picked('b.jpg'), picked('c.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  sends[1]!.finish(fileValue(2, { name: 'b.jpg' }));
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  act(() => {
    sends[2]!.finish(fileValue(3, { name: 'c.jpg' }));
    sends[0]!.finish(fileValue(1, { name: 'a.jpg' }));
  });
  await vi.waitFor(() => expect(filesIn('Scale ticket')).toHaveLength(3));
  expect(filesIn('Scale ticket')).toEqual(['Open a.jpg', 'Open b.jpg', 'Open c.jpg']);
});

test('a file removed while another uploads stays removed when the other finishes', async () => {
  mockApi(ticketBase);
  renderApp(<App />, '/forms/fm3');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load with ticket' });
  await addFiles(user, 'Scale ticket', picked('a.jpg'), picked('b.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  sends[0]!.finish(fileValue(1, { name: 'a.jpg' }));
  await screen.findByRole('link', { name: 'Open a.jpg' });
  await user.click(screen.getByRole('button', { name: 'Remove a.jpg' }));
  expect(filesIn('Scale ticket')).toEqual([]);
  sends[1]!.finish(fileValue(2, { name: 'b.jpg' }));
  await screen.findByRole('link', { name: 'Open b.jpg' });
  expect(filesIn('Scale ticket')).toEqual(['Open b.jpg']);
});

test('a required attachment field left empty is refused under its input, and the cursor goes to Add files', async () => {
  mockApi({ ...ticketBase, 'POST /api/forms/fm3/records': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { f_scale: 'This field is required' } } } } });
  renderApp(<App />, '/forms/fm3');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load with ticket' });
  await fillLoad(user);
  const ticket = screen.getByRole('group', { name: 'Scale ticket' });
  expect(within(document.querySelector<HTMLElement>('.form-fill [data-field-id="f_scale"]')!).getByText('Required')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(ticket).toHaveAccessibleDescription('Required This field is required'));
  await vi.waitFor(() => expect(within(ticket).getByRole('button', { name: 'Add files' })).toHaveFocus());
  expect(bodies('POST')[0].values).not.toHaveProperty('f_scale');
});

test('a refused save with files held puts the cursor on the first file\'s Remove, and adding a file clears the message', async () => {
  mockApi({ ...ticketBase, 'POST /api/forms/fm3/records': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { f_scale: 'That file is no longer available. Add it again.' } } } } });
  renderApp(<App />, '/forms/fm3');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load with ticket' });
  await addFiles(user, 'Scale ticket', picked('ticket.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  sends[0]!.finish(fileValue(1, { name: 'ticket.jpg' }));
  await screen.findByRole('link', { name: 'Open ticket.jpg' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const ticket = screen.getByRole('group', { name: 'Scale ticket' });
  await vi.waitFor(() => expect(ticket).toHaveAccessibleDescription('Required That file is no longer available. Add it again.'));
  await vi.waitFor(() => expect(within(ticket).getByRole('button', { name: 'Remove ticket.jpg' })).toHaveFocus());
  await addFiles(user, 'Scale ticket', picked('again.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  sends[1]!.finish(fileValue(2, { name: 'again.jpg' }));
  await screen.findByRole('link', { name: 'Open again.jpg' });
  expect(ticket).toHaveAccessibleDescription('Required');
});

test('a failed save keeps the uploaded files, and Try again sends them again without uploading anything twice', async () => {
  mockApi({ ...ticketBase, 'POST /api/forms/fm3/records': { status: 503, body: { error: { code: 'busy', message: BUSY } } } });
  renderApp(<App />, '/forms/fm3');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load with ticket' });
  await fillLoad(user);
  await addFiles(user, 'Scale ticket', picked('ticket.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  sends[0]!.finish(fileValue(1, { name: 'ticket.jpg' }));
  await screen.findByRole('link', { name: 'Open ticket.jpg' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(`Not saved. ${BUSY}`);
  expect(screen.getByRole('link', { name: 'Open ticket.jpg' })).toBeInTheDocument();
  mockApi({ ...ticketBase, 'POST /api/forms/fm3/records': { status: 201, body: saved1 }, 'GET /api/tables/t12/records/l1': { body: saved1 } });
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(bodies('POST')[0].values.f_scale).toEqual(['file1']);
  expect(bodies('POST')[1]).toEqual(bodies('POST')[0]);
  expect(sends).toHaveLength(1);
});

test('a save refused because the form changed keeps the uploaded files through Reload the form', async () => {
  mockApi({ ...ticketBase, 'POST /api/forms/fm3/records': { status: 409, body: { error: { code: 'conflict', message: 'Changed' } } } });
  renderApp(<App />, '/forms/fm3');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load with ticket' });
  await addFiles(user, 'Scale ticket', picked('ticket.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  sends[0]!.finish(fileValue(1, { name: 'ticket.jpg' }));
  await screen.findByRole('link', { name: 'Open ticket.jpg' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(FORM_CHANGED);
  await user.click(screen.getByRole('button', { name: 'Reload the form' }));
  await vi.waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  expect(filesIn('Scale ticket')).toEqual(['Open ticket.jpg']);
  expect(leavingAsks()).toBe(true);
});

test('Save and add another starts the next entry with no files and nothing left of a failed upload', async () => {
  mockApi({ ...ticketBase, 'POST /api/forms/fm3/records': { status: 201, body: saved1 } });
  renderApp(<App />, '/forms/fm3');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load with ticket' });
  await fillLoad(user);
  await addFiles(user, 'Scale ticket', picked('ticket.jpg'), picked('second.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  sends[0]!.finish(fileValue(1, { name: 'ticket.jpg' }));
  sends[1]!.fail(new ApiFailure('busy', UPLOADS_BUSY, undefined, 503));
  await screen.findByText(`Not uploaded. ${UPLOADS_BUSY}`);
  await user.click(screen.getByRole('button', { name: 'Save and add another' }));
  expect(await screen.findByText('Saved T-101')).toBeInTheDocument();
  const ticket = screen.getByRole('group', { name: 'Scale ticket' });
  expect(within(ticket).queryAllByRole('link')).toEqual([]);
  expect(within(ticket).queryByText(/Not uploaded/)).not.toBeInTheDocument();
  expect(bodies('POST')[0].values.f_scale).toEqual(['file1']);
  expect(within(screen.getByRole('group', { name: 'Farm unit' })).getByRole('link', { name: 'North 40' })).toBeInTheDocument();
  expect(leavingAsks()).toBe(false);
});

test('a file added counts as typed for the leave question while it uploads, after it failed, and once it is uploaded', async () => {
  mockApi(ticketBase);
  renderApp(<App />, '/forms/fm3');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load with ticket' });
  expect(leavingAsks()).toBe(false);
  await addFiles(user, 'Scale ticket', picked('ticket.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  await vi.waitFor(() => expect(leavingAsks()).toBe(true));
  sends[0]!.fail(new ApiFailure('busy', UPLOADS_BUSY, undefined, 503));
  await screen.findByText(/Not uploaded/);
  expect(leavingAsks()).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Try again ticket.jpg' }));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  sends[1]!.finish(fileValue(1, { name: 'ticket.jpg' }));
  await screen.findByRole('link', { name: 'Open ticket.jpg' });
  expect(leavingAsks()).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Remove ticket.jpg' }));
  await vi.waitFor(() => expect(leavingAsks()).toBe(false));
});

test('the attachment input takes no change while a save is out', async () => {
  const gate = { release: () => {} };
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (url.pathname === '/api/forms/fm3') return JSON.stringify(ticketView);
    if (req.method === 'POST') {
      await new Promise<void>((resolve) => { gate.release = resolve; });
      return { status: 503, body: JSON.stringify({ error: { code: 'busy', message: BUSY } }) };
    }
    return { status: 404, body: '{}' };
  });
  renderApp(<App />, '/forms/fm3');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load with ticket' });
  await addFiles(user, 'Scale ticket', picked('ticket.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  sends[0]!.finish(fileValue(1, { name: 'ticket.jpg' }));
  await screen.findByRole('link', { name: 'Open ticket.jpg' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'true'));
  const remove = screen.getByRole('button', { name: 'Remove ticket.jpg' });
  expect(remove).toHaveAttribute('aria-disabled', 'true');
  await user.click(remove);
  await addFiles(user, 'Scale ticket', picked('late.jpg'));
  expect(screen.getByRole('link', { name: 'Open ticket.jpg' })).toBeInTheDocument();
  expect(sends).toHaveLength(1);
  gate.release();
  expect(await screen.findByRole('alert')).toHaveTextContent(`Not saved. ${BUSY}`);
  expect(screen.getByRole('link', { name: 'Open ticket.jpg' })).toBeInTheDocument();
});

test('a session that ends during an upload opens the sign-in dialog over the page; once signed in the page is as it was and Try again uploads the file', async () => {
  mockApi({ ...ticketBase, 'POST /api/auth/login': { body: {} } });
  renderApp(<App />, '/forms/fm3');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load with ticket' });
  await fillLoad(user);
  await addFiles(user, 'Scale ticket', picked('first.jpg'), picked('second.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  sends[0]!.finish(fileValue(1, { name: 'first.jpg' }));
  await screen.findByRole('link', { name: 'Open first.jpg' });
  act(() => sends[1]!.fail(answerFailure(401, JSON.stringify({ error: { code: 'unauthenticated', message: 'Sign in to continue' } }), sends[1]!.path)));
  const dialog = await screen.findByRole('dialog', { name: 'Your session ended' });
  await user.type(within(dialog).getByLabelText('Password'), 'correct horse 1');
  await user.click(within(dialog).getByRole('button', { name: 'Sign in' }));
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.getByLabelText('Ticket')).toHaveValue('T-101');
  expect(filesIn('Scale ticket')).toEqual(['Open first.jpg']);
  await user.click(screen.getByRole('button', { name: 'Try again second.jpg' }));
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  sends[2]!.finish(fileValue(2, { name: 'second.jpg' }));
  await screen.findByRole('link', { name: 'Open second.jpg' });
  expect(filesIn('Scale ticket')).toEqual(['Open first.jpg', 'Open second.jpg']);
});

test('a person field on a form is a list of the app\'s people, and its pick is sent as the person\'s id', async () => {
  const saved = load(1, { ...saved1.values, f_driver: { id: 'u-miguel', label: 'Miguel Ortiz' } });
  mockApi({ ...base, 'GET /api/forms/fm4': { body: driverView }, 'GET /api/apps/app1/people': { body: people },
    'POST /api/forms/fm4/records': { status: 201, body: saved }, 'GET /api/tables/t12/records/l1': { body: saved } });
  renderApp(<App />, '/forms/fm4');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load with driver' });
  const driver = screen.getByLabelText('Driver');
  expect(driver).toHaveAttribute('aria-required', 'true');
  await vi.waitFor(() => expect(within(driver).getAllByRole('option').map((o) => o.textContent)).toEqual(['No one', 'Dana Reyes', 'Miguel Ortiz']));
  await fillLoad(user);
  await user.selectOptions(driver, 'Miguel Ortiz');
  expect(driver).toHaveFocus();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(bodies('POST')).toEqual([{ values: { f_unit: '1', f_truck: '5', f_ticket: 'T-101', f_gross: '80000', f_tare: '30000', f_driver: 'u-miguel' } }]);
  expect(screen.getByLabelText('Driver')).toHaveValue('u-miguel');
});

test('a form with two person fields says once that the people could not be read', async () => {
  const view = { ...driverView, table: { ...driverLoads, fields: [...driverLoads.fields, { ...driverLoads.fields.at(-1)!, id: 'f_helper', name: 'Helper', position: 9 }] },
    form: { ...driverEntry, fields: [...driverEntry.fields, entry('f_helper')] } };
  mockApi({ ...base, 'GET /api/forms/fm4': { body: view },
    'GET /api/apps/app1/people': { status: 503, body: { error: { code: 'busy', message: BUSY } } } });
  renderApp(<App />, '/forms/fm4');
  expect(await screen.findByRole('alert')).toHaveTextContent(`The people of this app couldn't be read. ${BUSY}`);
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
  expect(screen.getByLabelText('Helper')).toHaveAttribute('aria-disabled', 'true');
});

describe('a person who holds a role', () => {
  const CREW = { design: false, add: true, change: false, delete: false, export: true, readOnly: ['f_k_text'] };
  const crewEverything = { ...everything, table: { ...everything.table, access: CREW } };

  test('a field the role may not change shows its default as what will be saved, and nothing is sent for it', async () => {
    mockApi({ ...base, 'GET /api/forms/fm2': { body: crewEverything }, 'POST /api/forms/fm2/records': { status: 201, body: saved1 } });
    renderApp(<App />, '/forms/fm2');
    const user = userEvent.setup();
    expect(await screen.findByLabelText('Count')).toHaveValue('12.5');
    // The app gives it its default: shown as a value that can't be changed.
    expect(screen.getByLabelText('Note').tagName).toBe('OUTPUT');
    expect(screen.getByLabelText('Note')).toHaveTextContent('T-');
    expect(screen.queryByRole('textbox', { name: 'Note' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(bodies('POST')).toHaveLength(1));
    expect(Object.keys(bodies('POST')[0].values)).not.toContain('f_k_text');
    expect(bodies('POST')[0].values).toMatchObject({ f_k_num: 12.5, f_k_small: 'M' });
    // The record saved is one this role may not change: its page says it was saved, and what the role can't do.
    expect(await screen.findByText("Your role can't change records in this table.")).toBeInTheDocument();
    expect(await within(screen.getByRole('main')).findByRole('status')).toHaveTextContent('Saved');
    await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Everything' })).toHaveFocus());
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).not.toContain('/api/tables/t13/records/l1');
  });

  test('a field typed in and then made read-only by a reload shows its default, which is what the app saves, never what was typed', async () => {
    const free = { ...everything, table: { ...everything.table, access: { ...CREW, readOnly: [] } } };
    mockApi({ ...base, 'GET /api/forms/fm2': { body: free }, 'POST /api/forms/fm2/records': { status: 422, body: { error: { code: 'invalid',
      message: 'Some fields need attention', fields: { f_k_text: 'This field is not on this form' } } } } });
    renderApp(<App />, '/forms/fm2');
    const user = userEvent.setup();
    const note = await screen.findByRole('textbox', { name: 'Note' });
    await user.type(note, '9');
    expect(note).toHaveValue('T-9');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    // Read again, the role now makes Note read-only.
    mockApi({ ...base, 'GET /api/forms/fm2': { body: crewEverything }, 'POST /api/forms/fm2/records': { status: 201, body: saved1 } });
    await user.click(within(alert).getByRole('button', { name: 'Reload the form' }));
    await vi.waitFor(() => expect(screen.getByLabelText('Note').tagName).toBe('OUTPUT'));
    expect(screen.getByLabelText('Note')).toHaveTextContent(/^T-$/);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(bodies('POST')).toHaveLength(2));
    expect(Object.keys(bodies('POST')[1].values)).not.toContain('f_k_text');
  });

  test('a read-only link the app fills with a record the role cannot see shows it by its number, as the server names it, and is not sent', async () => {
    const view = { ...crewEverything, table: { ...everything.table, access: { ...CREW, readOnly: ['f_k_link'] } },
      form: { ...everything.form, fields: everything.form.fields.map((e) => (e.fieldId === 'f_k_link' ? { ...e, default: { id: '3', label: 'Record 3' } } : e)) } };
    mockApi({ ...base, 'GET /api/forms/fm2': { body: view }, 'POST /api/forms/fm2/records': { status: 201, body: saved1 } });
    renderApp(<App />, '/forms/fm2');
    const user = userEvent.setup();
    expect(await screen.findByLabelText('Unit')).toHaveTextContent('Record 3');
    expect(screen.getByLabelText('Unit').tagName).toBe('OUTPUT');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(bodies('POST')).toHaveLength(1));
    expect(Object.keys(bodies('POST')[0].values)).not.toContain('f_k_link');
  });

  test('a read-only field with no default on the form is left out of a new entry; a date given as today shows today', async () => {
    const access = { ...CREW, readOnly: ['f_k_big', 'f_k_date'] };
    mockApi({ ...base, 'GET /api/forms/fm2': { body: { ...crewEverything, table: { ...everything.table, access } } } });
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-07T20:00:00Z') });
    try {
      renderApp(<App />, '/forms/fm2');
      expect(await screen.findByLabelText('Count')).toHaveValue('12.5');
      // Today in the account's time zone (Kiritimati, a day ahead of UTC here).
      expect(screen.getByLabelText('Day')).toHaveTextContent(/2026-12-08|Dec 8, 2026/);
      expect(screen.queryByLabelText('Colour')).toBeNull();
      expect(screen.queryByRole('group', { name: 'Colour' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test('a role that may add but makes every input of the form read-only is told there is nothing to fill in, with no Save', async () => {
    const allReadOnly = ['f_k_text', 'f_k_num', 'f_k_date', 'f_k_check', 'f_k_small', 'f_k_big', 'f_k_link', 'f_k_due'];
    mockApi({ ...base, 'GET /api/forms/fm2': { body: { ...crewEverything, table: { ...everything.table, access: { ...CREW, readOnly: allReadOnly } } } } });
    renderApp(<App />, '/forms/fm2');
    expect(await screen.findByText('Your role lets you fill in nothing on this form.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Everything' })).toBeInTheDocument();
    expect([screen.queryByRole('button', { name: 'Save' }), screen.queryByRole('button', { name: 'Save and add another' })]).toEqual([null, null]);
    expect(calls('POST')).toEqual([]);
  });

  test('Reload the form after a refusal, once the role no longer adds records: the page says so and its heading takes focus', async () => {
    const refused = { status: 403, body: { error: { code: 'forbidden', message: "Your role can't add records to this table." } } };
    mockApi({ ...base, 'GET /api/forms/fm2': { body: crewEverything }, 'POST /api/forms/fm2/records': refused });
    renderApp(<App />, '/forms/fm2');
    const user = userEvent.setup();
    await screen.findByLabelText('Count');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const reload = await screen.findByRole('button', { name: 'Reload the form' });
    mockApi({ ...base, 'GET /api/forms/fm2': { body: { ...crewEverything, table: { ...everything.table, access: { ...CREW, add: false } } } } });
    await user.click(reload);
    expect(await screen.findByText("Your role can't add records to this table.")).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Everything' })).toHaveFocus());
  });

  test('a new entry without the right to add says so instead of the form and sends nothing', async () => {
    mockApi({ ...base, 'GET /api/forms/fm2': { body: { ...crewEverything, table: { ...everything.table, access: { ...CREW, add: false, change: true } } } } });
    renderApp(<App />, '/forms/fm2');
    expect(await screen.findByText("Your role can't add records to this table.")).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Everything' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to tables' })).toHaveAttribute('href', '/apps/app1');
    expect([screen.queryByRole('button', { name: 'Save' }), screen.queryByLabelText('Count')]).toEqual([null, null]);
    expect(calls('POST')).toEqual([]);
  });
});

describe('a paused account', () => {
  const FROZEN = { design: false, add: false, change: false, delete: false, export: true, readOnly: [] };
  const NOT_OWNER = "This account is paused, so nothing can be added or changed. Ask Dana Reyes, the account's owner, about it; everything is still here.";
  const OWNER_UNPAID = 'This account is paused because a payment failed, so nothing can be added or changed. Update the payment details on the Account page to carry on; everything is still here.';
  const paused = (isOwner: boolean) => ({ ...base, 'GET /api/me': { body: { ...owner, isOwner } },
    'GET /api/forms/fm1': { body: { ...loadView, table: { ...loadView.table, access: FROZEN } } },
    'GET /api/account/standing': { body: standing({ state: 'paused', isOwner, usage: null, pausedWhy: isOwner ? 'unpaid' : null }) } });

  test('a new entry: the page says it is paused, and who can restore it, in place of the form, before anything is typed', async () => {
    for (const [isOwner, words] of [[false, NOT_OWNER], [true, OWNER_UNPAID]] as const) {
      mockApi(paused(isOwner));
      const page = renderApp(<App />, '/forms/fm1');
      expect(await screen.findByText(words)).toBeVisible();
      expect(screen.getByRole('heading', { level: 1, name: 'Load entry' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Back to tables' })).toHaveAttribute('href', '/apps/app1');
      expect(screen.queryByText("Your role can't add records to this table.")).toBeNull();
      expect([screen.queryByRole('button', { name: 'Save' }), screen.queryByRole('textbox')]).toEqual([null, null]);
      page.unmount();
    }
    expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'POST')).toBe(false);
  });

  test('a save refused because the account was paused meanwhile keeps what was typed; Reload the form says why in its place, and its heading takes focus', async () => {
    const routes: Record<string, { status?: number; body?: unknown }> = { ...base, 'GET /api/account/standing': { body: standing() },
      'POST /api/forms/fm1/records': { status: 403, body: { error: { code: 'forbidden', message: OWNER_UNPAID } } } };
    mockApi(routes);
    renderApp(<App />, '/forms/fm1');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Ticket'), 'T-88');
    Object.assign(routes, paused(true));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(OWNER_UNPAID);
    expect(within(alert).queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByLabelText('Ticket')).toHaveValue('T-88');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await user.click(await screen.findByRole('button', { name: 'Reload the form' }));
    expect(await screen.findByText(OWNER_UNPAID)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Load entry' })).toHaveFocus());
  });
});
