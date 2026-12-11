import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import type { RecordDto } from '@tabulary/shared';
import { RECORD_CHANGED_BY_AUTOMATION } from '@tabulary/shared/forms';
import { App } from '../App';
import { RECORD_CHANGED } from '../tables/saveFailure';
import { recordKey } from '../tables/useRecords';
import { mockApi, mockApiHolding, owner, renderApp } from '../test-utils';
import { standing } from '../account/fixtures';
import { entry, load, loadView, pickerLists, saved1, ticketView } from './fixtures';
import { ApiFailure } from '../api/client';
import { fileValue, gateSends, picked, type Send } from '../files/fakeSends';

vi.mock('../files/transport', async (original) => ({ ...(await original<typeof import('../files/transport')>()), sendFile: vi.fn() }));

let sends: Send[];
beforeEach(() => { sends = gateSends(); });

const CONFLICT = 'Someone else changed this record. Reload to see their changes.';
const base = { 'GET /api/me': { body: owner }, 'GET /api/apps/app1/forms': { body: [] }, 'GET /api/forms/fm1': { body: loadView }, 'GET /api/tables/t12/records/l1': { body: saved1 }, ...pickerLists };
const patches = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'PATCH').map((c) => [String(c[0]), JSON.parse(String(c[1]?.body))]);
const gets = (path: string) => fetchMock.mock.calls.filter((c) => (c[1]?.method ?? 'GET') === 'GET' && String(c[0]) === path);

test('a record opened through a form shows its inputs and calculated lines, and Save sends only what changed', async () => {
  const after = { ...load(1, { ...saved1.values, f_gross: 81000, f_net: 51000 }), version: 2 };
  mockApi({ ...base, 'PATCH /api/forms/fm1/records/l1': { body: after } });
  renderApp(<App />, '/forms/fm1/records/l1');
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  expect(gross).toHaveValue('80000');
  expect(screen.getByLabelText('Net weight')).toHaveTextContent('50000');
  expect(screen.queryByText('Saved')).not.toBeInTheDocument();
  await user.clear(gross);
  await user.type(gross, '81000');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(screen.getByLabelText('Net weight')).toHaveTextContent('51000');
  expect(patches()).toEqual([['/api/forms/fm1/records/l1', { version: 1, values: { f_gross: '81000' } }]]);
});

test('the same number typed again is no change, a cleared input sends null, and Save after a save sends nothing new', async () => {
  const after = { ...load(1, { ...saved1.values, f_tare: null, f_net: null }), version: 2 };
  mockApi({ ...base, 'PATCH /api/forms/fm1/records/l1': { body: after } });
  renderApp(<App />, '/forms/fm1/records/l1');
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  await user.clear(gross);
  await user.type(gross, '80000');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(patches()).toEqual([]);
  await user.clear(screen.getByLabelText('Tare'));
  expect(screen.queryByText('Saved')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(patches()).toEqual([['/api/forms/fm1/records/l1', { version: 1, values: { f_tare: null } }]]);
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(patches()).toHaveLength(1);
});

test('a version conflict locks the form until Reload brings the current record', async () => {
  mockApi({ ...base, 'PATCH /api/forms/fm1/records/l1': { status: 409, body: { error: { code: 'conflict', message: CONFLICT } } } });
  renderApp(<App />, '/forms/fm1/records/l1');
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  await user.clear(gross);
  await user.type(gross, '1');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(RECORD_CHANGED);
  expect(screen.getByLabelText('Gross')).toBeDisabled();
  expect(screen.getByLabelText('Gross')).toHaveValue('1');
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  mockApi({ ...base, 'GET /api/tables/t12/records/l1': { body: { ...load(1, { ...saved1.values, f_gross: 90000 }), version: 3 } } });
  await user.click(screen.getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(screen.getByLabelText('Gross')).toHaveValue('90000'));
  expect(screen.getByLabelText('Gross')).toBeEnabled();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('a fresh copy of the record fetched in the background never replaces what is being typed', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockApi(base);
  renderApp(<App />, '/forms/fm1/records/l1', client);
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  await user.clear(gross);
  await user.type(gross, '85000');
  mockApi({ ...base, 'GET /api/tables/t12/records/l1': { body: { ...load(1, { ...saved1.values, f_gross: 90000 }), version: 2 } } });
  const before = gets('/api/tables/t12/records/l1').length;
  await act(() => client.invalidateQueries({ queryKey: recordKey('t12', 'l1') }));
  // The query tells the page of new data on a zero-delay timer; one turn of the timer queue lets the page draw it first.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(gets('/api/tables/t12/records/l1').length).toBe(before + 1);
  expect(client.getQueryData<{ version: number }>(recordKey('t12', 'l1'))?.version).toBe(2);
  expect(screen.getByLabelText('Gross')).toHaveValue('85000');
});

test('a record that is not there, or not in the form\'s table, says so', async () => {
  mockApi({ ...base, 'GET /api/tables/t12/records/l9': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<App />, '/forms/fm1/records/l9');
  expect(await screen.findByText("This record doesn't exist or you don't have access to it.")).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to tables' })).toHaveAttribute('href', '/apps/app1');
});

test('a form that is not there says so', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/forms/fm9': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<App />, '/forms/fm9');
  expect(await screen.findByText("This form doesn't exist or you don't have access to it.")).toBeInTheDocument();
});

test('a record that vanishes while it is open keeps the edit, and Save then says why it was not saved', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockApi(base);
  renderApp(<App />, '/forms/fm1/records/l1', client);
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  await user.clear(gross);
  await user.type(gross, '85000');
  const gone = { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } };
  mockApi({ ...base, 'GET /api/tables/t12/records/l1': gone, 'PATCH /api/forms/fm1/records/l1': gone });
  await act(() => client.invalidateQueries({ queryKey: recordKey('t12', 'l1') }));
  // The query tells the page of the failed refetch on a zero-delay timer; one turn of the timer queue lets the page draw it first.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(client.getQueryState(recordKey('t12', 'l1'))?.status).toBe('error');
  expect(screen.queryByText("This record doesn't exist or you don't have access to it.")).not.toBeInTheDocument();
  expect(screen.getByLabelText('Gross')).toHaveValue('85000');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Not found');
  expect(screen.getByLabelText('Gross')).toHaveValue('85000');
});

test('a record id that is not a plain id is asked for inside the form\'s table, and is not found', async () => {
  mockApi(base);
  renderApp(<App />, '/forms/fm1/records/..%2F..%2Fme');
  expect(await screen.findByText("This record doesn't exist or you don't have access to it.")).toBeInTheDocument();
  const asked = fetchMock.mock.calls.map((c) => new URL(String(c[0]), 'http://localhost').pathname).filter((p) => p !== '/api/me' && p !== '/api/account/standing');
  expect(asked).toEqual(['/api/forms/fm1', '/api/tables/t12/records/..%2F..%2Fme']);
});

test('leaving a record with typed changes asks first; once saved it leaves without asking', async () => {
  const after = { ...load(1, { ...saved1.values, f_gross: 81000, f_net: 51000 }), version: 2 };
  mockApi({ ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/apps/app1/tables': { body: [] }, 'PATCH /api/forms/fm1/records/l1': { body: after } });
  renderApp(<App />, '/forms/fm1/records/l1');
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  const untouched = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(untouched);
  expect(untouched.defaultPrevented).toBe(false);
  await user.clear(gross);
  await user.type(gross, '81000');
  const closing = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(closing);
  expect(closing.defaultPrevented).toBe(true);
  await user.click(screen.getByRole('link', { name: 'Back to tables' }));
  const ask = await screen.findByRole('alertdialog', { name: 'Leave this form? What you typed or added will be lost.' });
  await user.click(within(ask).getByRole('button', { name: 'Stay' }));
  expect(screen.getByLabelText('Gross')).toHaveValue('81000');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  const saved = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(saved);
  expect(saved.defaultPrevented).toBe(false);
  await user.click(screen.getByRole('link', { name: 'Back to tables' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Shop' })).toBeInTheDocument();
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

test('the same value typed back over a change is no change, and leaves without asking', async () => {
  mockApi(base);
  renderApp(<App />, '/forms/fm1/records/l1');
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  await user.clear(gross);
  await user.type(gross, '80000');
  const closing = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(closing);
  expect(closing.defaultPrevented).toBe(false);
});

test('a save refused the same way twice offers Reload, which fetches the form and record again and keeps what was typed', async () => {
  const FORBIDDEN = "You don't have access to this table";
  mockApi({ ...base, 'PATCH /api/forms/fm1/records/l1': { status: 403, body: { error: { code: 'forbidden', message: FORBIDDEN } } } });
  renderApp(<App />, '/forms/fm1/records/l1');
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  await user.clear(gross);
  await user.type(gross, '81000');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(FORBIDDEN);
  expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const reload = await screen.findByRole('button', { name: 'Reload' });
  const fresh = { ...load(1, { ...saved1.values, f_tare: 31000 }), version: 3 };
  const after = { ...load(1, { ...fresh.values, f_gross: 81000 }), version: 4 };
  mockApi({ ...base, 'GET /api/tables/t12/records/l1': { body: fresh }, 'PATCH /api/forms/fm1/records/l1': { body: after } });
  const formsBefore = gets('/api/forms/fm1').length;
  const recordsBefore = gets('/api/tables/t12/records/l1').length;
  await user.click(reload);
  await vi.waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  expect(gets('/api/forms/fm1').length).toBe(formsBefore + 1);
  expect(gets('/api/tables/t12/records/l1').length).toBe(recordsBefore + 1);
  // What was typed stays; what was not shows the fresh record.
  expect(screen.getByLabelText('Gross')).toHaveValue('81000');
  expect(screen.getByLabelText('Tare')).toHaveValue('31000');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(patches().at(-1)).toEqual(['/api/forms/fm1/records/l1', { version: 3, values: { f_gross: '81000' } }]);
});

test('a version conflict\'s alert, with Reload, sits right above Save and has focus', async () => {
  mockApi({ ...base, 'PATCH /api/forms/fm1/records/l1': { status: 409, body: { error: { code: 'conflict', message: CONFLICT } } } });
  renderApp(<App />, '/forms/fm1/records/l1');
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  await user.clear(gross);
  await user.type(gross, '1');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(RECORD_CHANGED);
  await vi.waitFor(() => expect(alert).toHaveFocus());
  expect(alert.nextElementSibling).toBe(screen.getByRole('button', { name: 'Save' }));
  expect(within(alert).getByRole('button', { name: 'Reload' })).toBeEnabled();
});

test('when Try again goes through, focus moves from the removed alert to the status line that says Saved', async () => {
  mockApi({ ...base, 'PATCH /api/forms/fm1/records/l1': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<App />, '/forms/fm1/records/l1');
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  await user.clear(gross);
  await user.type(gross, '81000');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  await vi.waitFor(() => expect(alert).toHaveFocus());
  mockApi({ ...base, 'PATCH /api/forms/fm1/records/l1': { body: { ...load(1, { ...saved1.values, f_gross: 81000 }), version: 2 } } });
  await user.click(within(alert).getByRole('button', { name: 'Try again' }));
  const status = await screen.findByText('Saved');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(status).toHaveAttribute('role', 'status');
  await vi.waitFor(() => expect(status).toHaveFocus());
});

test('an ordinary save, with no alert shown, leaves focus where it was', async () => {
  const gate = mockApiHolding({ ...base, 'PATCH /api/forms/fm1/records/l1': { body: { ...load(1, { ...saved1.values, f_gross: 81000 }), version: 2 } } },
    'PATCH /api/forms/fm1/records/l1');
  renderApp(<App />, '/forms/fm1/records/l1');
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  await user.clear(gross);
  await user.type(gross, '81000');
  const save = screen.getByRole('button', { name: 'Save' });
  await user.click(save);
  await vi.waitFor(() => expect(patches()).toHaveLength(1));
  // While the save is out the button is held, not disabled, so it keeps focus; a second press sends nothing.
  await vi.waitFor(() => expect(save).toHaveAttribute('aria-disabled', 'true'));
  expect(save).toBeEnabled();
  expect(save).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(patches()).toHaveLength(1);
  gate.release();
  const status = await screen.findByText('Saved');
  expect(status).not.toHaveFocus();
  expect(save).toHaveFocus();
  expect(save).not.toHaveAttribute('aria-disabled');
});

test('Try again takes its alert away while its save is out, leaving focus on the status line; Reload is held while it reads, with focus kept on it', async () => {
  mockApi({ ...base, 'PATCH /api/forms/fm1/records/l1': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<App />, '/forms/fm1/records/l1');
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  await user.clear(gross);
  await user.type(gross, '81000');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const tryAgain = within(await screen.findByRole('alert')).getByRole('button', { name: 'Try again' });
  const retried = mockApiHolding({ ...base, 'PATCH /api/forms/fm1/records/l1': { status: 409, body: { error: { code: 'conflict', message: CONFLICT } } } },
    'PATCH /api/forms/fm1/records/l1');
  await user.click(tryAgain);
  await vi.waitFor(() => expect(patches()).toHaveLength(2));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await vi.waitFor(() => expect(document.activeElement).toHaveAttribute('role', 'status'));
  await user.keyboard('{Enter}');
  expect(patches()).toHaveLength(2);
  retried.release();
  await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(RECORD_CHANGED));
  const reloadButton = within(screen.getByRole('alert')).getByRole('button', { name: 'Reload' });
  const reading = mockApiHolding(base, 'GET /api/tables/t12/records/l1');
  const before = gets('/api/tables/t12/records/l1').length;
  await user.click(reloadButton);
  await vi.waitFor(() => expect(gets('/api/tables/t12/records/l1')).toHaveLength(before + 1));
  expect(reloadButton).toHaveAttribute('aria-disabled', 'true');
  expect(reloadButton).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(gets('/api/tables/t12/records/l1')).toHaveLength(before + 1);
  reading.release();
  await vi.waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
});

/** Whether closing the tab now would be asked about. */
function leavingAsks(): boolean {
  const closing = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(closing);
  return closing.defaultPrevented;
}

test('a record through a form shows its files; removing one and adding one sends the ids that are left and the new one', async () => {
  const [ticket, back, added] = [fileValue(1, { name: 'ticket.jpg' }), fileValue(2, { name: 'back.jpg' }), fileValue(3, { name: 'new.jpg' })];
  const after = { ...load(1, { ...saved1.values, f_scale: [back, added] }), version: 2 };
  mockApi({ ...base, 'GET /api/forms/fm3': { body: ticketView }, 'GET /api/tables/t12/records/l1': { body: load(1, { ...saved1.values, f_scale: [ticket, back] }) },
    'PATCH /api/forms/fm3/records/l1': { body: after } });
  renderApp(<App />, '/forms/fm3/records/l1');
  const user = userEvent.setup();
  const files = () => within(screen.getByRole('group', { name: 'Scale ticket' })).queryAllByRole('link').map((a) => a.getAttribute('aria-label'));
  await screen.findByRole('group', { name: 'Scale ticket' });
  expect(files()).toEqual(['Open ticket.jpg', 'Open back.jpg']);
  await user.click(screen.getByRole('button', { name: 'Remove ticket.jpg' }));
  await user.upload(screen.getByLabelText('Add files to Scale ticket'), picked('new.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  expect(screen.getByText('Wait for the uploads to finish')).toBeInTheDocument();
  sends[0]!.finish(added);
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(patches()).toEqual([['/api/forms/fm3/records/l1', { version: 1, values: { f_scale: ['file2', 'file3'] } }]]);
  expect(files()).toEqual(['Open back.jpg', 'Open new.jpg']);
});

test('once saved, the files saved are the starting point: leaving does not ask, and the next save does not send them again', async () => {
  const added = fileValue(3, { name: 'new.jpg' });
  const first = { ...load(1, { ...saved1.values, f_scale: [added] }), version: 2 };
  const second = { ...load(1, { ...saved1.values, f_scale: [added], f_gross: 81000 }), version: 3 };
  let answers = 0;
  mockApi({ ...base, 'GET /api/forms/fm3': { body: ticketView }, 'GET /api/tables/t12/records/l1': { body: load(1, { ...saved1.values, f_scale: [] }) } });
  const answered = fetchMock.getMockImplementation()!;
  fetchMock.mockResponse(async (req) => (req.method === 'PATCH' ? JSON.stringify(answers++ === 0 ? first : second) : answered(req)));
  renderApp(<App />, '/forms/fm3/records/l1');
  const user = userEvent.setup();
  await screen.findByRole('group', { name: 'Scale ticket' });
  // The status line comes after Save, there and empty from the start.
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save.nextElementSibling).toHaveAttribute('role', 'status');
  expect(save.nextElementSibling).toBeEmptyDOMElement();
  await user.upload(screen.getByLabelText('Add files to Scale ticket'), picked('new.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  expect(save.nextElementSibling).toHaveTextContent('Wait for the uploads to finish');
  sends[0]!.finish(added);
  await screen.findByRole('link', { name: 'Open new.jpg' });
  expect(leavingAsks()).toBe(true);
  await user.click(save);
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(leavingAsks()).toBe(false);
  const gross = screen.getByLabelText('Gross');
  await user.clear(gross);
  await user.type(gross, '81000');
  await user.click(save);
  await vi.waitFor(() => expect(patches()).toHaveLength(2));
  expect(patches().map(([, body]) => body)).toEqual([{ version: 1, values: { f_scale: ['file3'] } }, { version: 2, values: { f_gross: '81000' } }]);
});

test('removing every file sends an empty list', async () => {
  const ticket = fileValue(1, { name: 'ticket.jpg' });
  mockApi({ ...base, 'GET /api/forms/fm3': { body: ticketView }, 'GET /api/tables/t12/records/l1': { body: load(1, { ...saved1.values, f_scale: [ticket] }) },
    'PATCH /api/forms/fm3/records/l1': { body: { ...load(1, { ...saved1.values, f_scale: [] }), version: 2 } } });
  renderApp(<App />, '/forms/fm3/records/l1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Remove ticket.jpg' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(patches()).toEqual([['/api/forms/fm3/records/l1', { version: 1, values: { f_scale: [] } }]]);
});

const UPLOADS_BUSY = 'Too many uploads at once. Try again in a moment.';
const BUSY = 'Someone else is changing this app. Try again.';
const ticketRecord = (files: ReturnType<typeof fileValue>[]) => ({ ...base, 'GET /api/forms/fm3': { body: ticketView },
  'GET /api/tables/t12/records/l1': { body: load(1, { ...saved1.values, f_scale: files }) } });
const ticketFiles = () => within(screen.getByRole('group', { name: 'Scale ticket' })).queryAllByRole('link').map((a) => a.getAttribute('aria-label'));

test('uploads finishing together on a record through a form all land, in the order they were picked', async () => {
  mockApi(ticketRecord([fileValue(1, { name: 'ticket.jpg' })]));
  renderApp(<App />, '/forms/fm3/records/l1');
  const user = userEvent.setup();
  await screen.findByRole('group', { name: 'Scale ticket' });
  await user.upload(screen.getByLabelText('Add files to Scale ticket'), [picked('a.jpg'), picked('b.jpg'), picked('c.jpg')]);
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  sends[1]!.finish(fileValue(3, { name: 'b.jpg' }));
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  act(() => {
    sends[2]!.finish(fileValue(4, { name: 'c.jpg' }));
    sends[0]!.finish(fileValue(2, { name: 'a.jpg' }));
  });
  await vi.waitFor(() => expect(ticketFiles()).toHaveLength(4));
  expect(ticketFiles()).toEqual(['Open ticket.jpg', 'Open a.jpg', 'Open b.jpg', 'Open c.jpg']);
});

test('on a record through a form, leaving asks while a file uploads and after it failed, with every value as saved', async () => {
  mockApi(ticketRecord([]));
  renderApp(<App />, '/forms/fm3/records/l1');
  const user = userEvent.setup();
  await screen.findByRole('group', { name: 'Scale ticket' });
  expect(leavingAsks()).toBe(false);
  await user.upload(screen.getByLabelText('Add files to Scale ticket'), picked('ticket.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  await vi.waitFor(() => expect(leavingAsks()).toBe(true));
  sends[0]!.fail(new ApiFailure('busy', UPLOADS_BUSY, undefined, 503));
  await screen.findByText(`Not uploaded. ${UPLOADS_BUSY}`);
  expect(leavingAsks()).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Remove ticket.jpg' }));
  await vi.waitFor(() => expect(leavingAsks()).toBe(false));
});

test('Try again on a failed save, pressed while a file uploads, sends nothing; once the upload is done it sends the file too', async () => {
  mockApi({ ...ticketRecord([]), 'PATCH /api/forms/fm3/records/l1': { status: 503, body: { error: { code: 'busy', message: BUSY } } } });
  renderApp(<App />, '/forms/fm3/records/l1');
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  await user.clear(gross);
  await user.type(gross, '81000');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(`Not saved. ${BUSY}`);
  expect(patches()).toHaveLength(1);
  await user.upload(screen.getByLabelText('Add files to Scale ticket'), picked('ticket.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  const tryAgain = screen.getByRole('button', { name: 'Try again' });
  expect(tryAgain).toBeEnabled();
  await user.click(tryAgain);
  // The form's own submit, as an Enter would make it, is held the same way.
  fireEvent.submit(document.querySelector('.form-fill')!);
  expect(patches()).toHaveLength(1);
  expect(screen.getByText('Wait for the uploads to finish')).toBeInTheDocument();
  sends[0]!.finish(fileValue(1, { name: 'ticket.jpg' }));
  await screen.findByRole('link', { name: 'Open ticket.jpg' });
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await vi.waitFor(() => expect(patches()).toHaveLength(2));
  expect(patches()[1]).toEqual(['/api/forms/fm3/records/l1', { version: 1, values: { f_gross: '81000', f_scale: ['file1'] } }]);
});

describe('a person who holds a role', () => {
  const CREW = { design: false, add: true, change: true, delete: false, export: true, readOnly: ['f_ticket'] };
  const asCrew = (access: typeof CREW, view = loadView) => ({ ...view, table: { ...view.table, access } });

  test('a field the role may not change is a line on a saved record\'s form and is left out of a new entry', async () => {
    const after = { ...load(1, { ...saved1.values, f_gross: 81000, f_net: 51000 }), version: 2 };
    mockApi({ ...base, 'GET /api/forms/fm1': { body: asCrew(CREW) }, 'PATCH /api/forms/fm1/records/l1': { body: after } });
    const first = renderApp(<App />, '/forms/fm1/records/l1');
    const user = userEvent.setup();
    const gross = await screen.findByLabelText('Gross');
    const ticket = screen.getByLabelText('Ticket');
    expect([ticket.tagName, ticket.textContent]).toEqual(['OUTPUT', 'T-101']);
    await user.clear(gross);
    await user.type(gross, '81000');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(patches()).toEqual([['/api/forms/fm1/records/l1', { version: 1, values: { f_gross: '81000' } }]]);
    first.unmount();

    mockApi({ ...base, 'GET /api/forms/fm1': { body: asCrew(CREW) } });
    renderApp(<App />, '/forms/fm1');
    expect(await screen.findByLabelText('Gross')).toBeInTheDocument();
    expect(screen.queryByLabelText('Ticket')).toBeNull();
    expect([...document.querySelectorAll('.form-fill [data-field-id]')].map((el) => el.getAttribute('data-field-id'))).toEqual(['f_unit', 'f_truck', 'f_gross', 'f_tare']);
  });

  test('a field the table requires and the role makes read-only is shown without Required, and a save does not ask it', async () => {
    // A field made required after the role was saved still reads `required: true`; the form's entry may too.
    const view = asCrew(CREW);
    const required = { ...view, form: { ...view.form, fields: view.form.fields.map((e) => (e.fieldId === 'f_ticket' ? { ...e, required: true } : e)) },
      table: { ...view.table, fields: view.table.fields.map((f) => (f.id === 'f_ticket' ? { ...f, required: true } : f)) } };
    const after = { ...load(1, { ...saved1.values, f_gross: 81000, f_net: 51000 }), version: 2 };
    mockApi({ ...base, 'GET /api/forms/fm1': { body: required }, 'PATCH /api/forms/fm1/records/l1': { body: after } });
    renderApp(<App />, '/forms/fm1/records/l1');
    const user = userEvent.setup();
    const gross = await screen.findByLabelText('Gross');
    const line = document.querySelector('[data-field-id="f_ticket"]')!;
    expect([screen.getByLabelText('Ticket').tagName, line.textContent]).toEqual(['OUTPUT', 'TicketT-101']);
    await user.clear(gross);
    await user.type(gross, '81000');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(patches()).toEqual([['/api/forms/fm1/records/l1', { version: 1, values: { f_gross: '81000' } }]]);
  });

  test('a read-only attachment line still opens each of its files, and nothing can be added or removed', async () => {
    const withFiles = { ...saved1, values: { ...saved1.values, f_scale: [fileValue(1), fileValue(2, { name: 'back.jpg' })] } };
    mockApi({ ...base, 'GET /api/forms/fm3': { body: asCrew({ ...CREW, readOnly: ['f_scale'] }, ticketView) }, 'GET /api/tables/t12/records/l1': { body: withFiles } });
    renderApp(<App />, '/forms/fm3/records/l1');
    const scale = await screen.findByRole('group', { name: 'Scale ticket' });
    expect(within(scale).getByRole('link', { name: 'Open photo1.jpg' })).toHaveAttribute('href', '/api/files/file1');
    expect(within(scale).getByRole('link', { name: 'Open back.jpg' })).toHaveAttribute('href', '/api/files/file2');
    expect(within(scale).queryAllByRole('button')).toEqual([]);
    expect(screen.getByLabelText('Gross')).toHaveValue('80000');
  });

  test('with every field on the form read-only, there is nothing to save and the page says so', async () => {
    mockApi({ ...base, 'GET /api/forms/fm1': { body: asCrew({ ...CREW, readOnly: ['f_unit', 'f_truck', 'f_ticket', 'f_gross', 'f_tare'] }) } });
    renderApp(<App />, '/forms/fm1/records/l1');
    expect(await screen.findByText('Your role can view this record but not change it.')).toBeInTheDocument();
    expect(screen.getByLabelText('Gross').tagName).toBe('OUTPUT');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  test('without the right to change, a record opened through a form says so instead of the form, and reads nothing more', async () => {
    mockApi({ ...base, 'GET /api/forms/fm1': { body: asCrew({ ...CREW, change: false }) } });
    renderApp(<App />, '/forms/fm1/records/l1');
    expect(await screen.findByText("Your role can't change records in this table.")).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Load entry' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to tables' })).toHaveAttribute('href', '/apps/app1');
    expect([screen.queryByRole('button', { name: 'Save' }), screen.queryByLabelText('Gross')]).toEqual([null, null]);
    expect(gets('/api/tables/t12/records/l1')).toEqual([]);
  });
});

test('an owner on a form with no field to fill in keeps Save and is told nothing about a role', async () => {
  const calculatedOnly = { ...loadView, form: { ...loadView.form, fields: [entry('f_net'), entry('f_date', { hidden: true, default: 'today' })] },
    table: { ...loadView.table, fields: loadView.table.fields.map((f) => ({ ...f, required: false })) } };
  mockApi({ ...base, 'GET /api/forms/fm1': { body: calculatedOnly } });
  renderApp(<App />, '/forms/fm1/records/l1');
  expect(await screen.findByLabelText('Net weight')).toHaveTextContent('50000');
  expect(screen.queryByText('Your role can view this record but not change it.')).toBeNull();
  expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
});

describe('a save through a form after an automation changed the record', () => {
  /**
   * Load T-101 as the page opens it at version 1. Once the page has read it, an automation changes `changes` and raises its
   * version; a save under an older version is refused with the automation's words.
   */
  function serveLoad(changes: Record<string, unknown>) {
    let stored: RecordDto = saved1;
    let opened = false;
    fetchMock.mockResponse(async (req) => {
      const key = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
      if (key === 'GET /api/tables/t12/records/l1') {
        const now = JSON.stringify(stored);
        if (!opened) {
          opened = true;
          stored = { ...stored, version: 2, values: { ...stored.values, ...changes } as RecordDto['values'] };
        }
        return now;
      }
      if (key === 'PATCH /api/forms/fm1/records/l1') {
        const body = JSON.parse(await req.text()) as { version: number; values: Record<string, unknown> };
        if (body.version !== stored.version) return { status: 409, body: JSON.stringify({ error: { code: 'conflict', message: RECORD_CHANGED_BY_AUTOMATION } }) };
        const values = { ...stored.values, ...body.values, f_gross: Number(body.values.f_gross ?? stored.values.f_gross) } as RecordDto['values'];
        stored = { ...stored, version: stored.version + 1, values };
        return JSON.stringify(stored);
      }
      const route = (base as Record<string, { body: unknown } | undefined>)[key];
      if (route) return JSON.stringify(route.body);
      return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${key}` } }) };
    });
  }

  test('a gross typed on a load whose notes an automation filled after it was opened lands under the new version', async () => {
    serveLoad({ f_notes: 'Weighed at the north scale' });
    renderApp(<App />, '/forms/fm1/records/l1');
    const user = userEvent.setup();
    const gross = await screen.findByLabelText('Gross');
    await user.clear(gross);
    await user.type(gross, '81000');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(patches()).toEqual([
      ['/api/forms/fm1/records/l1', { version: 1, values: { f_gross: '81000' } }],
      ['/api/forms/fm1/records/l1', { version: 2, values: { f_gross: '81000' } }],
    ]);
    expect(gets('/api/tables/t12/records/l1')).toHaveLength(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Gross')).toHaveValue('81000');
  });

  test("when the automation changed the very field typed in, the server's words and Reload stand, and what was typed stays", async () => {
    serveLoad({ f_tare: 31000 });
    renderApp(<App />, '/forms/fm1/records/l1');
    const user = userEvent.setup();
    const tare = await screen.findByLabelText('Tare');
    await user.clear(tare);
    await user.type(tare, '29500');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(`${RECORD_CHANGED_BY_AUTOMATION} Reload shows the saved record; what you typed or added will be replaced.`);
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(patches()).toHaveLength(1);
    expect(gets('/api/tables/t12/records/l1')).toHaveLength(2);
    expect(screen.getByLabelText('Tare')).toHaveValue('29500');
  });
});

describe('a paused account', () => {
  const FROZEN = { design: false, add: false, change: false, delete: false, export: true, readOnly: [] };
  const NOT_OWNER = "This account is paused, so nothing can be added or changed. Ask Dana Reyes, the account's owner, about it; everything is still here.";
  const OWNER_UNPAID = 'This account is paused because a payment failed, so nothing can be added or changed. Update the payment details on the Account page to carry on; everything is still here.';
  const paused = (isOwner: boolean) => ({ ...base, 'GET /api/me': { body: { ...owner, isOwner } },
    'GET /api/forms/fm1': { body: { ...loadView, table: { ...loadView.table, access: FROZEN } } },
    'GET /api/account/standing': { body: standing({ state: 'paused', isOwner, usage: null, pausedWhy: isOwner ? 'unpaid' : null }) } });

  test('a saved record through a form: the page says it is paused, and who can restore it, in place of the form, and reads nothing more', async () => {
    for (const [isOwner, words] of [[false, NOT_OWNER], [true, OWNER_UNPAID]] as const) {
      mockApi(paused(isOwner));
      const page = renderApp(<App />, '/forms/fm1/records/l1');
      expect(await screen.findByText(words)).toBeVisible();
      expect(screen.getByRole('heading', { level: 1, name: 'Load entry' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Back to tables' })).toHaveAttribute('href', '/apps/app1');
      expect(screen.queryByText("Your role can't change records in this table.")).toBeNull();
      expect([screen.queryByRole('button', { name: 'Save' }), screen.queryByLabelText('Gross')]).toEqual([null, null]);
      page.unmount();
    }
    expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'PATCH')).toBe(false);
    expect(fetchMock.mock.calls.some((c) => String(c[0]) === '/api/tables/t12/records/l1')).toBe(false);
  });
});
