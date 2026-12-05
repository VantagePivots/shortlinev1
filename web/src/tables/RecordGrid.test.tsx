import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RecordDto } from '@shortline/shared';
import { RecordGrid } from './RecordGrid';
import { mockApi, owner, renderApp } from '../test-utils';
import { record, table, YEAR_ID } from './fixtures';

const CONFLICT = 'Someone else changed this record. Reload to see their changes.';

function patches() {
  return fetchMock.mock.calls.filter((c) => c[1]?.method === 'PATCH');
}

function listCalls() {
  return fetchMock.mock.calls.filter((c) => c[1]?.method === 'GET').map((c) => String(c[0])).filter((u) => u.includes('/records'));
}

const listOne = { 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items: [record(1), record(2)], nextCursor: null } } };

async function editYear(text: string) {
  const user = userEvent.setup();
  const input = await screen.findByLabelText('Year for record 1');
  await user.clear(input);
  await user.type(input, `${text}{Enter}`);
  return { user, input };
}

test('a server field error shows under the cell and keeps what was typed', async () => {
  mockApi({
    ...listOne,
    'PATCH /api/tables/t1/records/r1': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { [YEAR_ID]: 'Enter a number' } } } },
  });
  renderApp(<RecordGrid table={table} />);
  const { input } = await editYear('abc');
  const message = await screen.findByText('Enter a number');
  expect(input).toHaveValue('abc');
  expect(input).toHaveAccessibleDescription('Enter a number');
  expect(message.id).toBe(input.getAttribute('aria-describedby'));
  expect(JSON.parse(String(patches()[0]?.[1]?.body))).toEqual({ version: 1, values: { [YEAR_ID]: 'abc' } });
});

test('the next successful save of a cell clears its error and uses the returned record', async () => {
  let attempt = 0;
  fetchMock.mockResponse((req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return Promise.resolve(JSON.stringify(owner));
    if (req.method === 'GET') return Promise.resolve(JSON.stringify({ items: [record(1)], nextCursor: null }));
    attempt += 1;
    if (attempt === 1) return Promise.resolve({ status: 422, body: JSON.stringify({ error: { code: 'invalid', message: 'x', fields: { [YEAR_ID]: 'Enter a number' } } }) });
    return Promise.resolve(JSON.stringify({ ...record(1, { f_name: 'Tractor 1', [YEAR_ID]: 2020 }), version: 2 }));
  });
  renderApp(<RecordGrid table={table} />);
  const { user, input } = await editYear('abc');
  await screen.findByText('Enter a number');
  await user.clear(input);
  await user.type(input, '2020{Enter}');
  await vi.waitFor(() => expect(screen.queryByText('Enter a number')).not.toBeInTheDocument());
  expect(input).toHaveValue('2020');
  expect(listCalls()).toHaveLength(1);
  // A further edit carries the version the server returned.
  await user.clear(input);
  await user.type(input, '2021{Enter}');
  await vi.waitFor(() => expect(patches()).toHaveLength(3));
  expect(JSON.parse(String(patches()[2]?.[1]?.body)).version).toBe(2);
});

test('a conflict shows the message and a Reload button, and does not resend', async () => {
  mockApi({
    ...listOne,
    'PATCH /api/tables/t1/records/r1': { status: 409, body: { error: { code: 'conflict', message: CONFLICT } } },
  });
  renderApp(<RecordGrid table={table} />);
  const { user } = await editYear('2020');
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(CONFLICT);
  await user.tab();
  expect(patches()).toHaveLength(1);

  mockApi({ ...listOne, 'GET /api/tables/t1/records': { body: { items: [record(1, { f_name: 'Tractor 1', [YEAR_ID]: 1999 })], nextCursor: null } } });
  await user.click(within(alert).getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(screen.getByLabelText('Year for record 1')).toHaveValue('1999'));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('any other failure shows its message above the grid', async () => {
  mockApi({
    ...listOne,
    'PATCH /api/tables/t1/records/r1': { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this app" } } },
  });
  renderApp(<RecordGrid table={table} />);
  await editYear('2020');
  expect(await screen.findByRole('alert')).toHaveTextContent("You don't have access to this app");
  expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
});

test('the grid asks for 50 and loads the next page on demand', async () => {
  const page = (from: number, nextCursor: string | null) => ({ items: Array.from({ length: 50 }, (_, i) => record(from + i)) as RecordDto[], nextCursor });
  fetchMock.mockResponse((req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return Promise.resolve(JSON.stringify(owner));
    return Promise.resolve(JSON.stringify(url.searchParams.get('cursor') === 'c1' ? page(51, null) : page(1, 'c1')));
  });
  renderApp(<RecordGrid table={table} />);
  const user = userEvent.setup();
  await screen.findByLabelText('Name for record 50');
  expect(screen.getAllByRole('row')).toHaveLength(51); // header + 50
  expect(listCalls()).toHaveLength(1);
  expect(listCalls()[0]).toContain('limit=50');

  await user.click(screen.getByRole('button', { name: 'Load more' }));
  await screen.findByLabelText('Name for record 100');
  expect(screen.getAllByRole('row')).toHaveLength(101);
  expect(listCalls()[1]).toContain('limit=50');
  expect(listCalls()[1]).toContain('cursor=c1');
  expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
});

test('tapping a header sorts by it, tapping again reverses, and each change starts from the first page', async () => {
  mockApi(listOne);
  renderApp(<RecordGrid table={table} />);
  const user = userEvent.setup();
  await screen.findByLabelText('Year for record 1');
  const header = () => screen.getByRole('columnheader', { name: /Year/ });
  expect(header()).not.toHaveAttribute('aria-sort');

  await user.click(screen.getByRole('button', { name: 'Sort by Year' }));
  await vi.waitFor(() => expect(header()).toHaveAttribute('aria-sort', 'ascending'));
  await user.click(screen.getByRole('button', { name: 'Sort by Year' }));
  await vi.waitFor(() => expect(header()).toHaveAttribute('aria-sort', 'descending'));
  const urls = listCalls();
  expect(urls.at(-2)).toContain(`sort=${YEAR_ID}&dir=asc`);
  expect(urls.at(-1)).toContain(`sort=${YEAR_ID}&dir=desc`);
  expect(urls.every((u) => !u.includes('cursor='))).toBe(true);
});

test('each record has an Open link to its page', async () => {
  mockApi(listOne);
  renderApp(<RecordGrid table={table} />);
  await screen.findAllByRole('link', { name: 'Open' });
  expect(within(screen.getAllByRole('row')[1]!).getByRole('link', { name: 'Open' })).toHaveAttribute('href', '/tables/t1/records/r1');
});
