import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import { App } from '../App';
import { RECORD_CHANGED } from '../tables/saveFailure';
import { recordKey } from '../tables/useRecords';
import { mockApi, owner, renderApp } from '../test-utils';
import { load, loadView, pickerLists, saved1 } from './fixtures';

const CONFLICT = 'Someone else changed this record. Reload to see their changes.';
const base = { 'GET /api/me': { body: owner }, 'GET /api/forms/fm1': { body: loadView }, 'GET /api/tables/t12/records/l1': { body: saved1 }, ...pickerLists };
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
  expect(patches()).toEqual([['/api/forms/fm1/records/l1', { version: 1, values: { f_gross: 81000 } }]]);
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
  const asked = fetchMock.mock.calls.map((c) => new URL(String(c[0]), 'http://localhost').pathname).filter((p) => p !== '/api/me');
  expect(asked).toEqual(['/api/forms/fm1', '/api/tables/t12/records/..%2F..%2Fme']);
});
