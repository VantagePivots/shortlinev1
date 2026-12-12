import { act, fireEvent, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { QueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useParams } from 'react-router-dom';
import type { RecordDto, TableDef } from '@tabulary/shared';
import { RecordGrid } from './RecordGrid';
import { recordKey } from './useRecords';
import { mockApi, mockApiGated, owner, renderApp } from '../test-utils';
import { fileValue } from '../files/fakeSends';
import { ASSIGNED_ID, field, job, jobs, linkTable, machine, machines, NAME_ID, order, people, record, table, withPerson, workOrder, YEAR_ID } from './fixtures';

const CONFLICT = 'Someone else changed this record. Reload to see their changes.';
/** The grid's alert for records locked by a version conflict, naming them. */
const lockedAlert = (names: string, several = false) => `${names} ${several ? 'were' : 'was'} changed by someone else. Reload shows the saved values; what you typed in ${several ? 'those records' : 'that record'} will be replaced.`;

function patches() {
  return fetchMock.mock.calls.filter((c) => c[1]?.method === 'PATCH');
}

function listCalls() {
  // Reads of the list, not of one record (a refused save reads its record again).
  return fetchMock.mock.calls.filter((c) => c[1]?.method === 'GET').map((c) => String(c[0])).filter((u) => u.includes('/records') && !/\/records\/[^/?]+$/.test(u));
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
  expect(alert).toHaveTextContent(lockedAlert('Tractor 1'));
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

function answerLists(extra: (req: Request) => Response | undefined | Promise<Response | undefined>) {
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    const custom = await extra(req);
    if (custom !== undefined) return custom as never;
    return JSON.stringify({ items: [record(1), record(2)], nextCursor: null });
  });
}

const json = (status: number, body: unknown) => ({ status, body: JSON.stringify(body) });

test('a failed save keeps its cell marked and the alert up when another cell saves', async () => {
  answerLists((req) => {
    if (req.method !== 'PATCH') return undefined;
    if (req.url.endsWith('/r1')) return failed500() as never;
    return json(200, { ...record(2, { f_name: 'Tractor 2', [YEAR_ID]: 2030 }), version: 2 }) as never;
  });
  renderApp(<RecordGrid table={table} />);
  const user = userEvent.setup();
  const first = await screen.findByLabelText('Year for record 1');
  await user.clear(first);
  await user.type(first, '1999{Enter}');
  await screen.findByText('Not saved');
  expect(first).toHaveAccessibleDescription('Not saved');

  const second = screen.getByLabelText('Year for record 2');
  await user.clear(second);
  await user.type(second, '2030{Enter}');
  // Leaving the failed cell tried it again (and it failed again); then record 2 was sent.
  await vi.waitFor(() => expect(patches()).toHaveLength(3));
  await vi.waitFor(() => expect(second).toHaveValue('2030'));
  expect(screen.getByText('Not saved')).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong. Try again.');
  expect(first).toHaveValue('1999');

  // Saving the failed cell clears its mark and the alert.
  answerLists(() => json(200, { ...record(1, { f_name: 'Tractor 1', [YEAR_ID]: 1999 }), version: 2 }) as never);
  await user.click(first);
  await user.tab();
  await vi.waitFor(() => expect(screen.queryByText('Not saved')).not.toBeInTheDocument());
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('after a network failure blurring the cell sends again; after a conflict it does not', async () => {
  let failures = 0;
  answerLists((req) => {
    if (req.method !== 'PATCH') return undefined;
    failures += 1;
    return failures === 1 ? (Promise.reject(new Error('offline')) as never) : (json(409, { error: { code: 'conflict', message: CONFLICT } }) as never);
  });
  renderApp(<RecordGrid table={table} />);
  const user = userEvent.setup();
  const input = await screen.findByLabelText('Year for record 1');
  await user.clear(input);
  await user.type(input, '1999{Enter}');
  await screen.findByText('Not saved');
  expect(patches()).toHaveLength(1);

  await user.tab(); // away: sends again
  await vi.waitFor(() => expect(patches()).toHaveLength(2));
  await screen.findByText(lockedAlert('Tractor 1'));

  await user.click(input);
  await user.tab();
  await user.click(input);
  await user.keyboard('{Enter}');
  expect(patches()).toHaveLength(2);
});

test('two cells of one record edited before the first answer wait their turn and carry the new version', async () => {
  let release: (r: unknown) => void = () => {};
  let seen = 0;
  answerLists((req) => {
    if (req.method !== 'PATCH') return undefined;
    seen += 1;
    if (seen === 1) return new Promise((resolve) => { release = resolve; }) as never;
    return json(200, { ...record(1), version: 3 }) as never;
  });
  renderApp(<RecordGrid table={table} />);
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Name for record 1');
  await user.clear(name);
  await user.type(name, 'A');
  await user.tab(); // first PATCH is sent and held open
  const year = screen.getByLabelText('Year for record 1');
  await user.clear(year);
  await user.type(year, '1999{Enter}');
  await vi.waitFor(() => expect(patches()).toHaveLength(1));
  expect(patches()).toHaveLength(1);

  release(json(200, { ...record(1, { f_name: 'A', [YEAR_ID]: 2001 }), version: 2 }));
  await vi.waitFor(() => expect(patches()).toHaveLength(2));
  expect(JSON.parse(String(patches()[1]?.[1]?.body))).toEqual({ version: 2, values: { [YEAR_ID]: '1999' } });
  await new Promise((r) => setTimeout(r, 50));
  expect(patches()).toHaveLength(2);
});

test('at desktop width the fields stay in position order whatever names the records', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items: [record(1)], nextCursor: null } } });
  renderApp(<RecordGrid table={{ ...table, labelFieldId: YEAR_ID }} />);
  await screen.findByLabelText('Name for record 1');
  const sorts = screen.getAllByRole('button', { name: /^Sort by/ }).map((b) => b.textContent);
  expect(sorts).toEqual(['Name', 'Year']);
  const inputs = within(screen.getAllByRole('row')[1]!).getAllByRole('textbox');
  expect(inputs[0]).toHaveAccessibleName('Name for record 1');
});

describe('on a phone', () => {
  const original = window.matchMedia;
  beforeEach(() => {
    window.matchMedia = ((query: string) => ({
      matches: query === '(max-width: 639px)', media: query, addEventListener: () => {}, removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
  });
  afterEach(() => {
    window.matchMedia = original;
  });

  test('the pinned cell shows a formula record name', async () => {
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t6/records': { body: { items: [
      order(1, { f_name6: 'JD 8245R', f_last: '2020-01-01', f_due: '2020-06-29', f_overdue: true })], nextCursor: null } } });
    renderApp(<RecordGrid table={{ ...machines, labelFieldId: 'f_due' }} />);
    expect(await screen.findByRole('link', { name: 'Open record 1' })).toHaveTextContent(/^2020-06-29$/);
  });

  test('cells are plain text and each row is one link to its record', async () => {
    const withCheck = { ...table, fields: [...table.fields, { id: 'f_done', tableId: 't1', name: 'Done', type: 'checkbox' as const, required: false, position: 2, options: null, config: null }] };
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items: [record(1, { f_name: 'Tractor 1', [YEAR_ID]: 2001, f_done: true }), record(2, { f_name: 'Tractor 2' })], nextCursor: null } } });
    renderApp(<RecordGrid table={withCheck} />);
    const link = await screen.findByRole('link', { name: 'Open record 1' });
    expect(link).toHaveAttribute('href', '/tables/t1/records/r1');
    expect(screen.getByRole('link', { name: 'Open record 2' })).toBeInTheDocument();
    const rows = screen.getAllByRole('row');
    // The name is split into words so it wraps only at spaces; it reads as one text.
    expect(within(rows[1]!).getByRole('link')).toHaveTextContent(/^Tractor 1$/);
    expect(within(rows[1]!).getByText('Yes')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('No')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).queryByRole('textbox')).not.toBeInTheDocument();
    // The only tick boxes are the selection's, never a cell's own.
    expect(within(screen.getByRole('table')).getAllByRole('checkbox').map((c) => c.getAttribute('aria-label'))).toEqual(['Select all records shown', 'Select Tractor 1', 'Select Tractor 2']);
    // Sorting still works.
    expect(screen.getByRole('button', { name: 'Sort by Year' })).toBeInTheDocument();
  });

  test('the first cell holds the link, showing the first field or Open when it is blank', async () => {
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items: [record(1), record(2, { [NAME_ID]: null, [YEAR_ID]: 2002 })], nextCursor: null } } });
    renderApp(<RecordGrid table={table} />);
    const first = await screen.findByRole('link', { name: 'Open record 1' });
    expect(first).toHaveTextContent('Tractor 1');
    expect(first.closest('td')).toHaveClass('pin');
    const second = screen.getByRole('link', { name: 'Open record 2' });
    expect(second).toHaveTextContent(/^Open$/);
    expect(second).toHaveAttribute('href', '/tables/t1/records/r2');
    // One link per record, and nothing laid over the rows.
    expect(within(screen.getByRole('table')).getAllByRole('link')).toHaveLength(2);
    expect(document.querySelector('.row-link-col')).toBeNull();
  });

  test('the pinned cell and its header are the record-name field when another field is chosen', async () => {
    const named: TableDef = { ...table, labelFieldId: YEAR_ID };
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items: [record(1)], nextCursor: null } } });
    renderApp(<RecordGrid table={named} />);
    const link = await screen.findByRole('link', { name: 'Open record 1' });
    expect(link).toHaveTextContent(/^2001$/);
    expect(link.closest('td')).toHaveClass('pin');
    // The tick box is the first column; the record name follows it, pinned.
    const headers = screen.getAllByRole('columnheader').slice(1);
    expect(headers.map((h) => within(h).getByRole('button', { name: /^Sort by/ }).textContent)).toEqual(['Year', 'Name']);
    expect(headers[0]).toHaveClass('pin');
    const cells = within(screen.getAllByRole('row')[1]!).getAllByRole('cell').slice(1);
    expect(cells.map((c) => c.textContent)).toEqual(['2001', 'Tractor 1']);
  });

  test("the pinned field's menu opens above the grid, not inside its sticky header cell", async () => {
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items: [record(1)], nextCursor: null } } });
    renderApp(<RecordGrid table={table} editing />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Field options for Name' }));
    const dialog = screen.getByRole('dialog', { name: 'Field options for Name' });
    expect(dialog.closest('th')).toBeNull();
    expect(dialog.parentElement?.parentElement).toBe(document.body);
  });

  test('tapping anywhere in a row opens that record', async () => {
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items: [record(1), record(2)], nextCursor: null } } });
    const user = userEvent.setup();
    renderApp(
      <Routes>
        <Route path="/tables/t1" element={<RecordGrid table={table} />} />
        <Route path="/tables/t1/records/:recordId" element={<RecordShown />} />
      </Routes>,
      '/tables/t1',
    );
    await screen.findByRole('link', { name: 'Open record 2' });
    await user.click(within(screen.getAllByRole('row')[2]!).getByText('2002'));
    expect(await screen.findByText('Showing r2')).toBeInTheDocument();
  });

  test('tapping a header button sorts and does not open a record', async () => {
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items: [record(1)], nextCursor: null } } });
    const user = userEvent.setup();
    renderApp(
      <Routes>
        <Route path="/tables/t1" element={<RecordGrid table={table} />} />
        <Route path="/tables/t1/records/:recordId" element={<RecordShown />} />
      </Routes>,
      '/tables/t1',
    );
    await screen.findByRole('link', { name: 'Open record 1' });
    await user.click(screen.getByRole('button', { name: 'Sort by Year' }));
    expect(screen.queryByText(/^Showing/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open record 1' })).toBeInTheDocument();
  });
});

function RecordShown() {
  const { recordId } = useParams();
  return <p>Showing {recordId}</p>;
}

test('a link cell saves the record id; lookups and rollups are plain text', async () => {
  mockApi({ 'GET /api/me': { body: owner },
    'GET /api/tables/t2/records': { body: { items: [workOrder(1, null)], nextCursor: null } },
    'GET /api/tables/t1/records': { body: { items: [machine('7', 'JD 8245R')], nextCursor: null } },
    'PATCH /api/tables/t2/records/w1': { body: { ...workOrder(1, { id: '7', label: 'JD 8245R' }), version: 2 } } });
  renderApp(<RecordGrid table={linkTable} />);
  const user = userEvent.setup();
  await user.type(await screen.findByRole('searchbox', { name: 'Search for Equipment for record 1' }), 'jd');
  await user.click(await screen.findByRole('button', { name: 'JD 8245R' }));
  await vi.waitFor(() => expect(patches()).toHaveLength(1));
  expect(JSON.parse(String(patches()[0]?.[1]?.body))).toEqual({ version: 1, values: { f_link: '7' } });
  expect(await screen.findByRole('link', { name: 'JD 8245R' })).toHaveAttribute('href', '/tables/t1/records/7');
  expect(screen.getByRole('cell', { name: 'S-1' })).toBeInTheDocument();
  expect(screen.queryByLabelText('Serial for record 1')).not.toBeInTheDocument();
});

test('a failed link save stays marked Not saved and can be tried again', async () => {
  let attempt = 0;
  fetchMock.mockResponse((req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return Promise.resolve(JSON.stringify(owner));
    if (req.method === 'PATCH') {
      attempt += 1;
      return attempt === 1
        ? Promise.resolve({ status: 500, body: JSON.stringify({ error: { code: 'internal', message: 'Server trouble' } }) })
        : Promise.resolve(JSON.stringify({ ...workOrder(1, { id: '7', label: 'JD 8245R' }), version: 2 }));
    }
    if (url.pathname === '/api/tables/t1/records') return Promise.resolve(JSON.stringify({ items: [machine('7', 'JD 8245R')], nextCursor: null }));
    return Promise.resolve(JSON.stringify({ items: [workOrder(1, null)], nextCursor: null }));
  });
  renderApp(<RecordGrid table={linkTable} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('searchbox', { name: 'Search for Equipment for record 1' }));
  await user.click(await screen.findByRole('button', { name: 'JD 8245R' }));
  expect(await screen.findByText('Not saved')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Try saving again' }));
  await vi.waitFor(() => expect(patches()).toHaveLength(2));
  await vi.waitFor(() => expect(screen.queryByText('Not saved')).not.toBeInTheDocument());
});

test('two quick picks in one link cell: a failed second save keeps the second pick, and retry sends it', async () => {
  const bodies: { version: number; values: { f_link: string | null } }[] = [];
  const firstGate: { release: () => void } = { release: () => {} };
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (req.method === 'PATCH') {
      const body = JSON.parse(await req.text());
      bodies.push(body);
      if (bodies.length === 1) {
        await new Promise<void>((resolve) => { firstGate.release = resolve; });
        return JSON.stringify({ ...workOrder(1, { id: '7', label: 'JD 8245R' }), version: 2 });
      }
      if (bodies.length === 2) return { status: 500, body: JSON.stringify({ error: { code: 'internal', message: 'Server trouble' } }) };
      return JSON.stringify({ ...workOrder(1, { id: '8', label: 'Baler' }), version: 3 });
    }
    if (url.pathname === '/api/tables/t1/records') return JSON.stringify({ items: [machine('7', 'JD 8245R'), machine('8', 'Baler')], nextCursor: null });
    return JSON.stringify({ items: [workOrder(1, null)], nextCursor: null });
  });
  renderApp(<RecordGrid table={linkTable} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('searchbox', { name: 'Search for Equipment for record 1' }));
  await user.click(await screen.findByRole('button', { name: 'JD 8245R' }));
  await user.click(screen.getByRole('button', { name: 'Change' }));
  await user.click(await screen.findByRole('button', { name: 'Baler' }));
  await vi.waitFor(() => expect(bodies).toHaveLength(1));
  firstGate.release();
  expect(await screen.findByText('Not saved')).toBeInTheDocument();
  const group = screen.getByRole('group', { name: 'Equipment for record 1' });
  expect(within(group).getByRole('link', { name: 'Baler' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Try saving again' }));
  await vi.waitFor(() => expect(bodies).toHaveLength(3));
  expect(bodies[2]?.values).toEqual({ f_link: '8' });
  await vi.waitFor(() => expect(screen.queryByText('Not saved')).not.toBeInTheDocument());
  expect(within(screen.getByRole('group', { name: 'Equipment for record 1' })).getByRole('link', { name: 'Baler' })).toBeInTheDocument();
});

const JD = { id: '7', label: 'JD 8245R' };
const BALER = { id: '8', label: 'Baler' };

/** A link cell whose saves answer in turn: the first PATCH waits for `release`, then each answer comes from `answers`. */
function linkCell(start: typeof JD | null, answers: ('ok' | 'fail')[]) {
  const bodies: { version: number; values: { f_link: string | null } }[] = [];
  const gate: { release: () => void } = { release: () => {} };
  const pickedFrom = (id: string | null) => (id === '7' ? JD : id === '8' ? BALER : null);
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (req.method === 'PATCH') {
      const body = JSON.parse(await req.text());
      bodies.push(body);
      const index = bodies.length - 1;
      if (index === 0) await new Promise<void>((resolve) => { gate.release = resolve; });
      if (answers[index] === 'fail') return { status: 500, body: JSON.stringify({ error: { code: 'internal', message: 'Server trouble' } }) };
      return JSON.stringify({ ...workOrder(1, pickedFrom(body.values.f_link)), version: index + 2 });
    }
    if (url.pathname === '/api/tables/t1/records') return JSON.stringify({ items: [machine('7', JD.label), machine('8', BALER.label)], nextCursor: null });
    return JSON.stringify({ items: [workOrder(1, start)], nextCursor: null });
  });
  return { bodies, gate };
}

const picker = () => screen.getByRole('group', { name: 'Equipment for record 1' });

test('saved as B, pick A then B again: a failed second save keeps B, and retry sends B', async () => {
  const { bodies, gate } = linkCell(BALER, ['ok', 'fail', 'ok']);
  renderApp(<RecordGrid table={linkTable} />);
  const user = userEvent.setup();
  await within(await screen.findByRole('group', { name: 'Equipment for record 1' })).findByRole('link', { name: 'Baler' });
  await user.click(screen.getByRole('button', { name: 'Change' }));
  await user.click(await screen.findByRole('button', { name: 'JD 8245R' }));
  await user.click(screen.getByRole('button', { name: 'Change' }));
  await user.click(await screen.findByRole('button', { name: 'Baler' }));
  await vi.waitFor(() => expect(bodies).toHaveLength(1));
  gate.release();
  expect(await screen.findByText('Not saved')).toBeInTheDocument();
  expect(within(picker()).getByRole('link', { name: 'Baler' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Try saving again' }));
  await vi.waitFor(() => expect(bodies).toHaveLength(3));
  expect(bodies[2]?.values).toEqual({ f_link: '8' });
  await vi.waitFor(() => expect(screen.queryByText('Not saved')).not.toBeInTheDocument());
  expect(within(picker()).getByRole('link', { name: 'Baler' })).toBeInTheDocument();
});

test('empty cell, pick A then Clear: a failed second save keeps it empty, and retry sends null', async () => {
  const { bodies, gate } = linkCell(null, ['ok', 'fail', 'ok']);
  renderApp(<RecordGrid table={linkTable} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('searchbox', { name: 'Search for Equipment for record 1' }));
  await user.click(await screen.findByRole('button', { name: 'JD 8245R' }));
  await user.click(screen.getByRole('button', { name: 'Clear' }));
  await vi.waitFor(() => expect(bodies).toHaveLength(1));
  gate.release();
  expect(await screen.findByText('Not saved')).toBeInTheDocument();
  expect(within(picker()).queryByRole('link')).not.toBeInTheDocument();
  expect(within(picker()).getByRole('searchbox')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Try saving again' }));
  await vi.waitFor(() => expect(bodies).toHaveLength(3));
  expect(bodies[2]?.values).toEqual({ f_link: null });
  await vi.waitFor(() => expect(screen.queryByText('Not saved')).not.toBeInTheDocument());
  expect(within(picker()).queryByRole('link')).not.toBeInTheDocument();
});

test('a link changed outside the grid is shown when nothing in the cell is unsaved', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t2/records': { body: { items: [workOrder(1, JD)], nextCursor: null } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderApp(<RecordGrid table={linkTable} />, '/', client);
  await within(await screen.findByRole('group', { name: 'Equipment for record 1' })).findByRole('link', { name: 'JD 8245R' });
  act(() => {
    client.setQueryData(['records', 't2', 'id', 'asc'], { pages: [{ items: [workOrder(1, BALER)], nextCursor: null }], pageParams: [null] });
  });
  expect(await within(picker()).findByRole('link', { name: 'Baler' })).toBeInTheDocument();
});

/** PATCH bodies in the order sent; each answer comes from `answer`, which may wait. */
function patchesAnswered(answer: (index: number, body: { version: number; values: Record<string, unknown> }) => Promise<Response | { status: number; body: string } | string> | Response | { status: number; body: string } | string) {
  const bodies: { version: number; values: Record<string, unknown> }[] = [];
  answerLists(async (req) => {
    if (req.method !== 'PATCH') return undefined;
    const body = JSON.parse(await req.text());
    bodies.push(body);
    return (await answer(bodies.length - 1, body)) as never;
  });
  return bodies;
}

const failed500 = () => json(500, { error: { code: 'internal', message: 'Server trouble' } });

test('typing on in a cell while its save is out keeps what is typed when the save returns', async () => {
  const gate = { release: () => {} };
  patchesAnswered(async () => {
    await new Promise<void>((resolve) => { gate.release = resolve; });
    return JSON.stringify({ ...record(1, { [NAME_ID]: 'Tractor 1', [YEAR_ID]: 5 }), version: 2 });
  });
  renderApp(<RecordGrid table={table} />);
  const { user, input } = await editYear('5');
  await vi.waitFor(() => expect(patches()).toHaveLength(1));
  await user.type(input, '7');
  gate.release();
  await new Promise((r) => setTimeout(r, 50));
  expect(input).toHaveValue('57');
  expect(input).toHaveFocus();
  expect(patches()).toHaveLength(1);
});

test('5 then 7 with the second save failing: the cell keeps 7 marked Not saved, and leaving it resends 7', async () => {
  const gate = { release: () => {} };
  const bodies = patchesAnswered(async (index, body) => {
    if (index === 0) await new Promise<void>((resolve) => { gate.release = resolve; });
    if (index === 1) return failed500();
    return JSON.stringify({ ...record(1, { [NAME_ID]: 'Tractor 1', [YEAR_ID]: Number(body.values[YEAR_ID]) }), version: index + 2 });
  });
  renderApp(<RecordGrid table={table} />);
  const { user, input } = await editYear('5');
  await user.clear(input);
  await user.type(input, '7{Enter}');
  await vi.waitFor(() => expect(bodies).toHaveLength(1));
  gate.release();
  await screen.findByText('Not saved');
  expect(bodies).toHaveLength(2);
  expect(input).toHaveValue('7');
  expect(input).toHaveAccessibleDescription('Not saved');

  await user.tab();
  await vi.waitFor(() => expect(bodies).toHaveLength(3));
  expect(bodies[2]?.values).toEqual({ [YEAR_ID]: '7' });
  await vi.waitFor(() => expect(screen.queryByText('Not saved')).not.toBeInTheDocument());
  expect(input).toHaveValue('7');
  await new Promise((r) => setTimeout(r, 20));
  expect(bodies).toHaveLength(3);
});

const checks: TableDef = {
  ...table,
  fields: [
    ...table.fields,
    { id: 'f_done', tableId: 't1', name: 'Done', type: 'checkbox', required: false, position: 2, options: null, config: null },
    { id: 'f_kind', tableId: 't1', name: 'Kind', type: 'choice', required: false, position: 3, options: ['Red', 'Green'], config: null },
  ],
};

test('a checkbox and a choice show the new value while the save is out and after it fails, and Try saving again resends it', async () => {
  const gate = { release: () => {} };
  const held = new Promise<void>((resolve) => { gate.release = resolve; });
  let failing = true;
  const bodies = patchesAnswered(async (_index, body) => {
    await held;
    if (failing) return failed500();
    return JSON.stringify({ ...record(1, { [NAME_ID]: 'Tractor 1', [YEAR_ID]: 2001, f_done: true, f_kind: 'Green', ...body.values }), version: 5 });
  });
  renderApp(<RecordGrid table={checks} />);
  const user = userEvent.setup();
  const done = await screen.findByRole('checkbox', { name: 'Done for record 1' });
  const kind = screen.getByRole('combobox', { name: 'Kind for record 1' });
  await user.click(done);
  await user.selectOptions(kind, 'Green');
  expect(done).toBeChecked();
  expect(kind).toHaveValue('Green');
  await vi.waitFor(() => expect(bodies).toHaveLength(1));

  gate.release();
  await vi.waitFor(() => expect(screen.getAllByText('Not saved')).toHaveLength(2));
  expect(done).toBeChecked();
  expect(kind).toHaveValue('Green');

  failing = false;
  const doneCell = done.closest('td')!;
  await user.click(within(doneCell).getByRole('button', { name: 'Try saving again' }));
  await vi.waitFor(() => expect(bodies).toHaveLength(3));
  expect(bodies[2]?.values).toEqual({ f_done: true });
  await vi.waitFor(() => expect(screen.getAllByText('Not saved')).toHaveLength(1));
  expect(done).toBeChecked();
});

test('a person cell lists the app\'s people and saves the one picked by id', async () => {
  mockApi({
    'GET /api/me': { body: owner },
    'GET /api/tables/t1/records': { body: { items: [record(1)], nextCursor: null } },
    'GET /api/apps/app1/people': { body: people },
    // The answer carries the person's name as the server has it.
    'PATCH /api/tables/t1/records/r1': { body: { ...record(1, { [NAME_ID]: 'Tractor 1', [YEAR_ID]: 2001, [ASSIGNED_ID]: { id: 'u-miguel', label: 'Miguel O.' } }), version: 2 } },
  });
  renderApp(<RecordGrid table={withPerson} />);
  const user = userEvent.setup();
  const cell = await screen.findByRole('combobox', { name: 'Assigned To for record 1' });
  await vi.waitFor(() => expect(within(cell).getAllByRole('option').map((o) => o.textContent)).toEqual(['No one', 'Dana Reyes', 'Miguel Ortiz']));
  await user.selectOptions(cell, 'Miguel Ortiz');
  await vi.waitFor(() => expect(patches()).toHaveLength(1));
  expect(JSON.parse(String(patches()[0]?.[1]?.body))).toEqual({ version: 1, values: { [ASSIGNED_ID]: 'u-miguel' } });
  await vi.waitFor(() => expect(within(cell).getByRole('option', { selected: true })).toHaveTextContent('Miguel O.'));
  expect(cell).toHaveValue('u-miguel');
  expect(cell).toHaveFocus();
});

test('one of two people with the same name is picked by their bracketed line and shown by their plain name, before and after the save', async () => {
  const namesakes = [{ userId: 'u-dana', name: 'Dana Reyes (dana@example.com)' }, { userId: 'u-dana2', name: 'Dana Reyes (dana.r@example.com)' }, people[1]!];
  const PATCH = 'PATCH /api/tables/t1/records/r1';
  const gate = mockApiGated({
    'GET /api/me': { body: owner },
    'GET /api/tables/t1/records': { body: { items: [record(1)], nextCursor: null } },
    'GET /api/apps/app1/people': { body: namesakes },
    [PATCH]: { body: { ...record(1, { [NAME_ID]: 'Tractor 1', [YEAR_ID]: 2001, [ASSIGNED_ID]: { id: 'u-dana2', label: 'Dana Reyes' } }), version: 2 } },
  }, [PATCH]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderApp(<RecordGrid table={withPerson} />, '/', client);
  const user = userEvent.setup();
  const cell = await screen.findByRole('combobox', { name: 'Assigned To for record 1' });
  await vi.waitFor(() => expect(within(cell).getAllByRole('option').map((o) => o.textContent))
    .toEqual(['No one', 'Dana Reyes (dana@example.com)', 'Dana Reyes (dana.r@example.com)', 'Miguel Ortiz']));
  await user.selectOptions(cell, 'Dana Reyes (dana.r@example.com)');
  // At once, while the save is out, the cell names her as the saved record will.
  expect(within(cell).getByRole('option', { selected: true })).toHaveTextContent(/^Dana Reyes$/);
  await vi.waitFor(() => expect(patches()).toHaveLength(1));
  expect(JSON.parse(String(patches()[0]?.[1]?.body))).toEqual({ version: 1, values: { [ASSIGNED_ID]: 'u-dana2' } });
  gate(PATCH).release();
  await vi.waitFor(() => expect(client.getQueryData<RecordDto>(recordKey('t1', 'r1'))?.version).toBe(2));
  expect(cell).toHaveValue('u-dana2');
  expect(within(cell).getByRole('option', { selected: true })).toHaveTextContent(/^Dana Reyes$/);
  // The other Dana keeps the line that tells her apart.
  expect(within(cell).getByRole('option', { name: 'Dana Reyes (dana@example.com)' })).toBeInTheDocument();
});

test('a person cell whose save failed is marked, Escape puts it back, and Try saving again resends; after a conflict it takes no pick until Reload', async () => {
  const bodies: unknown[] = [];
  let answer: 'busy' | 'conflict' = 'busy';
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (url.pathname === '/api/apps/app1/people') return JSON.stringify(people);
    if (req.method === 'PATCH') {
      bodies.push(JSON.parse(await req.text()));
      return answer === 'busy' ? failed500() : json(409, { error: { code: 'conflict', message: CONFLICT } });
    }
    return JSON.stringify({ items: [record(1)], nextCursor: null });
  });
  renderApp(<RecordGrid table={withPerson} />);
  const user = userEvent.setup();
  const cell = await screen.findByRole('combobox', { name: 'Assigned To for record 1' });
  await within(cell).findByRole('option', { name: 'Dana Reyes' });
  await user.selectOptions(cell, 'Dana Reyes');
  await vi.waitFor(() => expect(cell).toHaveAccessibleDescription('Not saved'));
  expect(cell).toHaveValue('u-dana');
  // Escape goes back to the saved value.
  await user.keyboard('{Escape}');
  await vi.waitFor(() => expect(cell).toHaveValue(''));
  expect(cell).not.toHaveAccessibleDescription('Not saved');
  await user.selectOptions(cell, 'Dana Reyes');
  await vi.waitFor(() => expect(cell).toHaveAccessibleDescription('Not saved'));
  answer = 'conflict';
  await user.click(within(cell.closest('td')!).getByRole('button', { name: 'Try saving again' }));
  await screen.findByText(lockedAlert('Tractor 1'));
  expect(bodies).toEqual(Array.from({ length: 3 }, () => ({ version: 1, values: { [ASSIGNED_ID]: 'u-dana' } })));
  expect(cell).toBeDisabled();
  expect(cell).toHaveValue('u-dana');
  expect(within(cell.closest('td')!).queryByRole('button', { name: 'Try saving again' })).not.toBeInTheDocument();
});

const PEOPLE = 'GET /api/apps/app1/people';
const BUSY_PEOPLE = { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } };
const peopleReads = () => fetchMock.mock.calls.filter((c) => new URL(String(c[0]), 'http://localhost').pathname === '/api/apps/app1/people').length;
const threeRecords = { 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items: [record(1), record(2), record(3)], nextCursor: null } } };
const personCells = () => [1, 2, 3].map((n) => screen.getByRole('combobox', { name: `Assigned To for record ${n}` }));

test('the grid says once, not in every person cell, while the people are read and when they could not be; Try again reads them once', async () => {
  const gate = mockApiGated({ ...threeRecords, [PEOPLE]: BUSY_PEOPLE }, [PEOPLE]);
  renderApp(<RecordGrid table={withPerson} />);
  const user = userEvent.setup();
  await screen.findByRole('combobox', { name: 'Assigned To for record 3' });
  // While they are read: one status for the grid, and each cell holds its value and takes no pick.
  expect(screen.getAllByText('Loading people...')).toHaveLength(1);
  expect(screen.getAllByText('Loading people...')[0]).toHaveAttribute('role', 'status');
  for (const cell of personCells()) {
    expect(cell).toHaveAttribute('aria-disabled', 'true');
    expect(within(cell).getAllByRole('option').map((o) => o.textContent)).toEqual(['No one']);
  }
  gate(PEOPLE).release();
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent("The people of this app couldn't be read. Someone else is changing this app. Try again.");
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
  expect(screen.queryByText('Loading people...')).not.toBeInTheDocument();
  const again = screen.getByRole('button', { name: 'Try again' });

  // A failed retry is said again, by a new alert.
  await user.click(again);
  expect([again.getAttribute('aria-disabled'), document.activeElement]).toEqual(['true', again]);
  gate(PEOPLE).release();
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(again).toHaveFocus();
  expect(peopleReads()).toBe(2);

  gate(PEOPLE).after = { body: people };
  await user.click(again);
  expect(again).toHaveAttribute('aria-disabled', 'true');
  gate(PEOPLE).release();
  await vi.waitFor(() => expect(within(personCells()[0]!).getAllByRole('option').map((o) => o.textContent)).toEqual(['No one', 'Dana Reyes', 'Miguel Ortiz']));
  expect(peopleReads()).toBe(3);
  expect(screen.queryByRole('alert')).toBeNull();
  for (const cell of personCells()) expect(cell).not.toHaveAttribute('aria-disabled');
  await vi.waitFor(() => expect(personCells()[0]).toHaveFocus());
});

test('the people are read once for every person cell of the grid, and not again when the grid is drawn again soon after', async () => {
  mockApi({ ...threeRecords, [PEOPLE]: { body: people } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { unmount } = renderApp(<RecordGrid table={withPerson} />, '/', client);
  await vi.waitFor(() => expect(within(screen.getByRole('combobox', { name: 'Assigned To for record 3' })).getAllByRole('option')).toHaveLength(3));
  expect(peopleReads()).toBe(1);
  unmount();
  renderApp(<RecordGrid table={withPerson} />, '/', client);
  await vi.waitFor(() => expect(within(screen.getByRole('combobox', { name: 'Assigned To for record 3' })).getAllByRole('option')).toHaveLength(3));
  expect(peopleReads()).toBe(1);
});

test('after a version conflict the cell takes no input until Reload', async () => {
  answerLists((req) => (req.method === 'PATCH' ? (json(409, { error: { code: 'conflict', message: CONFLICT } }) as never) : undefined));
  renderApp(<RecordGrid table={table} />);
  const { user, input } = await editYear('2020');
  await screen.findByText(lockedAlert('Tractor 1'));
  expect(input).toBeDisabled();
  expect(input).toHaveValue('2020');
  await user.type(input, '9');
  expect(input).toHaveValue('2020');

  await user.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(screen.getByLabelText('Year for record 1')).toBeEnabled());
  expect(screen.getByLabelText('Year for record 1')).toHaveValue('2001');
});

test('after a version conflict a link cell cannot be changed or cleared until Reload', async () => {
  const bodies: unknown[] = [];
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (req.method === 'PATCH') {
      bodies.push(JSON.parse(await req.text()));
      return { status: 409, body: JSON.stringify({ error: { code: 'conflict', message: CONFLICT } }) };
    }
    if (url.pathname === '/api/tables/t1/records') return JSON.stringify({ items: [machine('7', JD.label), machine('8', BALER.label)], nextCursor: null });
    return JSON.stringify({ items: [workOrder(1, JD)], nextCursor: null });
  });
  renderApp(<RecordGrid table={linkTable} />);
  const user = userEvent.setup();
  await within(await screen.findByRole('group', { name: 'Equipment for record 1' })).findByRole('link', { name: 'JD 8245R' });
  await user.click(screen.getByRole('button', { name: 'Change' }));
  await user.click(await screen.findByRole('button', { name: 'Baler' }));
  await screen.findByText(lockedAlert('Job 1'));
  expect(within(picker()).getByRole('link', { name: 'Baler' })).toBeInTheDocument();
  expect(within(picker()).getByRole('button', { name: 'Change' })).toBeDisabled();
  expect(within(picker()).getByRole('button', { name: 'Clear' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Try saving again' })).not.toBeInTheDocument();
  expect(bodies).toHaveLength(1);
});

test('formula cells are read-only text: numbers, Yes/No, and nothing for blank', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t6/records': { body: { items: [
    order(1, { f_name6: 'JD 8245R', f_last: '2020-01-01', f_due: '2020-06-29', f_overdue: true }),
    order(2, { f_name6: 'Kubota M7', f_last: null, f_due: null, f_overdue: null }),
  ], nextCursor: null } } });
  renderApp(<RecordGrid table={machines} />);
  expect(await screen.findByRole('cell', { name: '2020-06-29' })).toBeInTheDocument();
  expect(screen.getByRole('cell', { name: 'Yes' })).toBeInTheDocument();
  expect(screen.queryByLabelText('Service due for record 1')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Overdue for record 2')).not.toBeInTheDocument();
  expect(screen.queryByText('No')).not.toBeInTheDocument();
});

test('a yes/no formula shows Yes, No, or an empty cell when the value is blank or missing', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t6/records': { body: { items: [
    order(1, { f_name6: 'A', f_overdue: true }),
    order(2, { f_name6: 'B', f_overdue: false }),
    order(3, { f_name6: 'C', f_overdue: null }),
    order(4, { f_name6: 'D' }),
  ], nextCursor: null } } });
  renderApp(<RecordGrid table={machines} />);
  await screen.findByLabelText('Name for record 1');
  const overdue = machines.fields.findIndex((f) => f.id === 'f_overdue') + 2; // the first cell of a row is its tick box, then Open
  const rows = screen.getAllByRole('row').slice(1);
  expect(rows).toHaveLength(4);
  expect(rows.map((r) => r.querySelectorAll('td')[overdue]?.textContent)).toEqual(['Yes', 'No', '', '']);
});

const BUSY = 'Someone else is changing this app. Try again.';

test('a busy answer leaves the cell editable and marked Not saved, with Try saving again and no Reload', async () => {
  const bodies = patchesAnswered((index, body) => (index === 0
    ? json(503, { error: { code: 'busy', message: BUSY } })
    : JSON.stringify({ ...record(1, { [NAME_ID]: 'Tractor 1', [YEAR_ID]: Number(body.values[YEAR_ID]) }), version: 2 })));
  renderApp(<RecordGrid table={table} />);
  const { user, input } = await editYear('2020');
  expect(await screen.findByRole('alert')).toHaveTextContent(BUSY);
  expect(input).toBeEnabled();
  expect(input).toHaveAccessibleDescription('Not saved');
  expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Try saving again' }));
  await vi.waitFor(() => expect(bodies).toHaveLength(2));
  expect(bodies[1]?.values).toEqual({ [YEAR_ID]: '2020' });
  await vi.waitFor(() => expect(screen.queryByText('Not saved')).not.toBeInTheDocument());
});

test('after a version conflict every cell of that record is locked until Reload, and no other record is', async () => {
  answerLists((req) => (req.method === 'PATCH' ? (json(409, { error: { code: 'conflict', message: CONFLICT } }) as never) : undefined));
  renderApp(<RecordGrid table={table} />);
  const { user } = await editYear('2020');
  await screen.findByText(lockedAlert('Tractor 1'));
  expect(screen.getByLabelText('Year for record 1')).toBeDisabled();
  expect(screen.getByLabelText('Name for record 1')).toBeDisabled();
  expect(screen.getByLabelText('Name for record 2')).toBeEnabled();
  expect(screen.getByLabelText('Year for record 2')).toBeEnabled();
  await user.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(screen.getByLabelText('Name for record 1')).toBeEnabled());
});

test('a save refused the same way twice stops offering Try saving again and offers Reload with the message', async () => {
  const FORBIDDEN = "You don't have access to this app";
  answerLists((req) => (req.method === 'PATCH' ? (json(403, { error: { code: 'forbidden', message: FORBIDDEN } }) as never) : undefined));
  renderApp(<RecordGrid table={table} />);
  const { user } = await editYear('2020');
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(FORBIDDEN);
  expect(within(alert).queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Try saving again' }));
  await vi.waitFor(() => expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Reload' })).toBeInTheDocument());
  expect(screen.getByRole('alert')).toHaveTextContent(FORBIDDEN);
  expect(screen.queryByRole('button', { name: 'Try saving again' })).not.toBeInTheDocument();
  await user.click(screen.getByLabelText('Year for record 1'));
  await user.tab();
  expect(patches()).toHaveLength(2);
});

test('a 422 with no message for the cell counts as refused: twice the same way offers Reload', async () => {
  answerLists((req) => (req.method === 'PATCH'
    ? (json(422, { error: { code: 'invalid', message: 'Some fields need attention', fields: { f_gone: 'Unknown field' } } }) as never)
    : undefined));
  renderApp(<RecordGrid table={table} />);
  const { user } = await editYear('2020');
  expect(await screen.findByRole('alert')).toHaveTextContent('Unknown field');
  await user.click(screen.getByRole('button', { name: 'Try saving again' }));
  await vi.waitFor(() => expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Reload' })).toBeInTheDocument());
});

test('busy, then a lost connection, then a success: the last typed value is saved and no mark is left', async () => {
  const bodies = patchesAnswered((index, body) => {
    if (index === 0) return json(503, { error: { code: 'busy', message: BUSY } });
    if (index === 1) return Promise.reject(new Error('offline'));
    return JSON.stringify({ ...record(1, { [NAME_ID]: 'Tractor 1', [YEAR_ID]: Number(body.values[YEAR_ID]) }), version: 2 });
  });
  renderApp(<RecordGrid table={table} />);
  const { user, input } = await editYear('2020');
  expect(await screen.findByRole('alert')).toHaveTextContent(BUSY);
  await user.clear(input);
  await user.type(input, '2021{Enter}');
  await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("Can't reach Tabulary"));
  expect(input).toHaveValue('2021');
  expect(input).toHaveAccessibleDescription('Not saved');
  await user.click(screen.getByRole('button', { name: 'Try saving again' }));
  await vi.waitFor(() => expect(bodies).toHaveLength(3));
  expect(bodies.map((b) => b.values)).toEqual([{ [YEAR_ID]: '2020' }, { [YEAR_ID]: '2021' }, { [YEAR_ID]: '2021' }]);
  await vi.waitFor(() => expect(screen.queryByText('Not saved')).not.toBeInTheDocument());
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(input).toHaveValue('2021');
});

test('a refusal is stuck only when the same value is refused the same way again; a new value starts the count again', async () => {
  const FORBIDDEN = "You don't have access to this app";
  answerLists((req) => (req.method === 'PATCH' ? (json(403, { error: { code: 'forbidden', message: FORBIDDEN } }) as never) : undefined));
  renderApp(<RecordGrid table={table} />);
  const { user, input } = await editYear('2020');
  await screen.findByRole('alert');
  await user.clear(input);
  await user.type(input, '2021{Enter}');
  await vi.waitFor(() => expect(patches()).toHaveLength(2));
  await screen.findByRole('button', { name: 'Try saving again' });
  expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
});

test('a conflict on one cell keeps the record\'s other unsaved value on screen and marked until Reload, and sends nothing more', async () => {
  const gate = { release: () => {} };
  const bodies = patchesAnswered(async (index) => {
    if (index === 0) await new Promise<void>((resolve) => { gate.release = resolve; });
    return json(409, { error: { code: 'conflict', message: CONFLICT } });
  });
  renderApp(<RecordGrid table={table} />);
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Name for record 1');
  await user.clear(name);
  await user.type(name, 'Mine');
  await user.tab(); // first save is held open
  const year = screen.getByLabelText('Year for record 1');
  await user.clear(year);
  await user.type(year, '1999{Enter}'); // waits its turn behind the first
  await vi.waitFor(() => expect(bodies).toHaveLength(1));
  gate.release();
  await screen.findByText(lockedAlert('Tractor 1'));
  await new Promise((r) => setTimeout(r, 20));
  expect(bodies).toHaveLength(1);
  expect(name).toHaveValue('Mine');
  expect(year).toHaveValue('1999');
  expect(name).toHaveAccessibleDescription('Not saved');
  expect(year).toHaveAccessibleDescription('Not saved');
  expect(year).toBeDisabled();
});

test('Reload after a conflict refetches and replaces only the locked record; another record keeps its typed value, mark and retry', async () => {
  answerLists((req) => {
    if (req.method !== 'PATCH') return undefined;
    return (req.url.endsWith('/r1') ? json(409, { error: { code: 'conflict', message: CONFLICT } }) : json(503, { error: { code: 'busy', message: BUSY } })) as never;
  });
  renderApp(<RecordGrid table={table} />);
  const { user } = await editYear('1999');
  await screen.findByText(lockedAlert('Tractor 1'));
  const second = screen.getByLabelText('Year for record 2');
  await user.clear(second);
  await user.type(second, '2222{Enter}');
  await screen.findByText(BUSY);
  const busyAlert = screen.getByText(BUSY).closest('[role="alert"]')!;
  expect(within(busyAlert as HTMLElement).queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
  const lists = listCalls().length;

  await user.click(within(screen.getByText(lockedAlert('Tractor 1')).closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(listCalls().length).toBeGreaterThan(lists));
  // The replaced cell starts again from the server's value.
  await vi.waitFor(() => expect(screen.getByLabelText('Year for record 1')).toBeEnabled());
  expect(screen.getByLabelText('Year for record 1')).toHaveValue('2001');
  expect(screen.queryByText(lockedAlert('Tractor 1'))).not.toBeInTheDocument();
  expect(screen.getByLabelText('Year for record 2')).toHaveValue('2222');
  expect(screen.getByLabelText('Year for record 2')).toHaveAccessibleDescription('Not saved');
  expect(screen.getByRole('button', { name: 'Try saving again' })).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(BUSY);
});

test('one alert names every locked record: the first three, then how many more', async () => {
  const four = { items: [record(1), record(2), record(3), record(4)], nextCursor: null };
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (req.method === 'PATCH') return { status: 409, body: JSON.stringify({ error: { code: 'conflict', message: CONFLICT } }) };
    return JSON.stringify(four);
  });
  renderApp(<RecordGrid table={table} />);
  const user = userEvent.setup();
  await screen.findByLabelText('Year for record 4');
  await user.clear(screen.getByLabelText('Year for record 1'));
  await user.type(screen.getByLabelText('Year for record 1'), '1{Enter}');
  await screen.findByText(lockedAlert('Tractor 1'));
  await user.clear(screen.getByLabelText('Year for record 2'));
  await user.type(screen.getByLabelText('Year for record 2'), '2{Enter}');
  await screen.findByText(lockedAlert('Tractor 1 and Tractor 2', true));
  await user.clear(screen.getByLabelText('Year for record 3'));
  await user.type(screen.getByLabelText('Year for record 3'), '3{Enter}');
  await screen.findByText(lockedAlert('Tractor 1, Tractor 2 and Tractor 3', true));
  await user.clear(screen.getByLabelText('Year for record 4'));
  await user.type(screen.getByLabelText('Year for record 4'), '4{Enter}');
  await screen.findByText(lockedAlert('Tractor 1, Tractor 2, Tractor 3 and 1 more', true));
  expect(screen.getAllByRole('alert')).toHaveLength(1);
});

test('a cell being typed in when its record locks keeps the typed text, marked Not saved, sends nothing, and Reload replaces it', async () => {
  const gate = { release: () => {} };
  const bodies = patchesAnswered(async () => {
    await new Promise<void>((resolve) => { gate.release = resolve; });
    return json(409, { error: { code: 'conflict', message: CONFLICT } });
  });
  renderApp(<RecordGrid table={table} />);
  const { user } = await editYear('1999');
  await vi.waitFor(() => expect(bodies).toHaveLength(1));
  const name = screen.getByLabelText('Name for record 1');
  await user.clear(name);
  await user.type(name, 'Mine');
  gate.release();
  await screen.findByText(lockedAlert('Tractor 1'));
  expect(name).toBeDisabled();
  expect(name).toHaveValue('Mine');
  expect(name).toHaveAccessibleDescription('Not saved');
  await new Promise((r) => setTimeout(r, 20));
  expect(bodies).toHaveLength(1);
  await user.click(screen.getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(screen.getByLabelText('Name for record 1')).toHaveValue('Tractor 1'));
  expect(screen.getByLabelText('Name for record 1')).toBeEnabled();
  expect(screen.queryByText('Not saved')).not.toBeInTheDocument();
});

test('Reload after a refusal seen twice says which values it replaces and replaces only those', async () => {
  const FORBIDDEN = "You don't have access to this app";
  answerLists((req) => {
    if (req.method !== 'PATCH') return undefined;
    return (req.url.endsWith('/r1') ? json(403, { error: { code: 'forbidden', message: FORBIDDEN } }) : json(503, { error: { code: 'busy', message: BUSY } })) as never;
  });
  renderApp(<RecordGrid table={table} />);
  const { user } = await editYear('1999');
  await user.click(await screen.findByRole('button', { name: 'Try saving again' }));
  const stuck = `${FORBIDDEN} Reload shows the saved value of Year in Tractor 1; what you typed there will be replaced.`;
  await screen.findByText(stuck);
  const second = screen.getByLabelText('Name for record 2');
  await user.clear(second);
  await user.type(second, 'Theirs{Enter}');
  await screen.findByText(BUSY);
  await user.click(within(screen.getByText(stuck).closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(screen.getByLabelText('Year for record 1')).toHaveValue('2001'));
  expect(screen.queryByText(stuck)).not.toBeInTheDocument();
  expect(screen.getByLabelText('Name for record 2')).toHaveValue('Theirs');
  expect(screen.getByLabelText('Name for record 2')).toHaveAccessibleDescription('Not saved');
});

/**
 * Record 1 answers a conflict, so its alert offers Reload; record 2's save and the list fetched by Reload are each held
 * until released, so a test can choose which answers first.
 */
function raceSaveAndRefetch(listAfterReload: () => RecordDto[] = () => [record(1), record(2)]) {
  const held = { save: () => {}, list: () => {} };
  const bodies: { url: string; body: { version: number; values: Record<string, unknown> } }[] = [];
  let lists = 0;
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (req.method === 'PATCH') {
      const body = JSON.parse(await req.text());
      bodies.push({ url: url.pathname, body });
      if (url.pathname.endsWith('/r1')) return { status: 409, body: JSON.stringify({ error: { code: 'conflict', message: CONFLICT } }) };
      if (bodies.filter((b) => b.url.endsWith('/r2')).length === 1) await new Promise<void>((resolve) => { held.save = resolve; });
      return JSON.stringify({ ...record(2, { [NAME_ID]: 'Tractor 2', [YEAR_ID]: Number(body.values[YEAR_ID]) }), version: body.version + 1 });
    }
    // The refused record read again: as it was read, so the refusal stands.
    if (url.pathname.endsWith('/records/r1')) return JSON.stringify(record(1));
    lists += 1;
    if (lists === 1) return JSON.stringify({ items: [record(1), record(2)], nextCursor: null });
    await new Promise<void>((resolve) => { held.list = resolve; });
    return JSON.stringify({ items: listAfterReload(), nextCursor: null });
  });
  return { held, bodies };
}

async function conflictThenSaveRecord2() {
  const { user } = await editYear('1999');
  await screen.findByText(lockedAlert('Tractor 1'));
  const second = screen.getByLabelText('Year for record 2');
  await user.clear(second);
  await user.type(second, '2222{Enter}');
  await user.click(screen.getByRole('button', { name: 'Reload' }));
  return user;
}

test.each([['the save', 'save', 'list'], ['the refetch', 'list', 'save']] as const)(
  'a save answered while Reload refetches is never replaced by an older copy of its record (%s answers first)',
  async (_name, first, second) => {
    const { held, bodies } = raceSaveAndRefetch();
    renderApp(<RecordGrid table={table} />);
    const user = await conflictThenSaveRecord2();
    await vi.waitFor(() => expect(listCalls()).toHaveLength(2));
    held[first]();
    await new Promise((r) => setTimeout(r, 20));
    held[second]();
    await vi.waitFor(() => expect(screen.getByLabelText('Year for record 1')).toBeEnabled());
    await new Promise((r) => setTimeout(r, 20));
    const year2 = screen.getByLabelText('Year for record 2');
    expect(year2).toHaveValue('2222');
    expect(screen.queryByText('Not saved')).not.toBeInTheDocument();
    await user.clear(year2);
    await user.type(year2, '2223{Enter}');
    await vi.waitFor(() => expect(bodies.filter((b) => b.url.endsWith('/r2'))).toHaveLength(2));
    expect(bodies.filter((b) => b.url.endsWith('/r2'))[1]?.body).toEqual({ version: 2, values: { [YEAR_ID]: '2223' } });
  },
);

test('a record that is not in the list a refresh brings back loses its alerts and typed values, and the grid says so once', async () => {
  const items = [record(1), record(2), record(3)];
  let lists = 0;
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (req.method === 'PATCH') {
      return url.pathname.endsWith('/r1')
        ? { status: 409, body: JSON.stringify({ error: { code: 'conflict', message: CONFLICT } }) }
        : { status: 503, body: JSON.stringify({ error: { code: 'busy', message: BUSY } }) };
    }
    lists += 1;
    return JSON.stringify({ items: lists === 1 ? items : [record(1), record(2)], nextCursor: null });
  });
  renderApp(<RecordGrid table={table} />);
  const { user } = await editYear('1999');
  await screen.findByText(lockedAlert('Tractor 1'));
  const third = screen.getByLabelText('Year for record 3');
  await user.clear(third);
  await user.type(third, '3333{Enter}');
  await screen.findByText(BUSY);
  await user.click(within(screen.getByText(lockedAlert('Tractor 1')).closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'Reload' }));
  await screen.findByText('A record you were changing is no longer in this list.');
  expect(screen.queryByText(BUSY)).not.toBeInTheDocument();
  expect(screen.queryByText(/Record 0/)).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Year for record 3')).not.toBeInTheDocument();
  expect(screen.getAllByText('A record you were changing is no longer in this list.')).toHaveLength(1);
});

test('Escape after a refused value goes back to the saved value, clears the message, and the cell follows outside changes again', async () => {
  mockApi({ ...listOne, 'PATCH /api/tables/t1/records/r1': { status: 422,
    body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { [YEAR_ID]: 'Enter a number' } } } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderApp(<RecordGrid table={table} />, '/', client);
  const { user, input } = await editYear('abc');
  await screen.findByText('Enter a number');
  await user.keyboard('{Escape}');
  expect(input).toHaveValue('2001');
  expect(screen.queryByText('Enter a number')).not.toBeInTheDocument();
  expect(input).not.toHaveAttribute('aria-invalid');
  act(() => {
    client.setQueryData(['records', 't1', 'id', 'asc'], {
      pages: [{ items: [record(1, { [NAME_ID]: 'Tractor 1', [YEAR_ID]: 1999 }), record(2)], nextCursor: null }], pageParams: [null] });
  });
  await vi.waitFor(() => expect(input).toHaveValue('1999'));
});

test('Escape after a Not saved value goes back to the saved value and drops the mark', async () => {
  answerLists((req) => (req.method === 'PATCH' ? (failed500() as never) : undefined));
  renderApp(<RecordGrid table={table} />);
  const { user, input } = await editYear('1999');
  await screen.findByText('Not saved');
  await user.keyboard('{Escape}');
  expect(input).toHaveValue('2001');
  expect(screen.queryByText('Not saved')).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('Try saving again is disabled and says Saving... while a newer save of the cell is out', async () => {
  const gate = { release: () => {} };
  const bodies = patchesAnswered(async (index, body) => {
    if (index === 0) return failed500();
    if (index === 1) await new Promise<void>((resolve) => { gate.release = resolve; });
    return JSON.stringify({ ...record(1, { [NAME_ID]: 'Tractor 1', [YEAR_ID]: Number(body.values[YEAR_ID]) }), version: 2 });
  });
  renderApp(<RecordGrid table={table} />);
  const { user, input } = await editYear('5');
  await screen.findByText('Not saved');
  await user.clear(input);
  await user.type(input, '7{Enter}');
  await vi.waitFor(() => expect(bodies).toHaveLength(2));
  expect(screen.getByRole('button', { name: 'Try saving again' })).toBeDisabled();
  expect(input.closest('td')).toHaveTextContent('Saving...');
  gate.release();
  await vi.waitFor(() => expect(screen.queryByText('Not saved')).not.toBeInTheDocument());
  expect(screen.queryByText('Saving...')).not.toBeInTheDocument();
  expect(bodies).toHaveLength(2);
});

test('Escape while a save of the cell is out puts the draft back and keeps the unsaved value and its mark', async () => {
  const gate = { release: () => {} };
  const bodies = patchesAnswered(async (index) => {
    if (index === 1) await new Promise<void>((resolve) => { gate.release = resolve; });
    return failed500();
  });
  renderApp(<RecordGrid table={table} />);
  const { user, input } = await editYear('5');
  await screen.findByText('Not saved');
  await user.clear(input);
  await user.type(input, '7{Enter}');
  await vi.waitFor(() => expect(bodies).toHaveLength(2));
  await user.type(input, '8');
  await user.keyboard('{Escape}');
  expect(input).toHaveValue('7');
  expect(input).toHaveAccessibleDescription('Not saved');
  gate.release();
  await vi.waitFor(() => expect(screen.queryByText('Saving...')).not.toBeInTheDocument());
  expect(input).toHaveValue('7');
  expect(input).toHaveAccessibleDescription('Not saved');
  expect(screen.getByRole('button', { name: 'Try saving again' })).toBeEnabled();
});

test('a link cell says Saving... and disables Try saving again while a newer pick is being saved', async () => {
  const bodies: unknown[] = [];
  const gate = { release: () => {} };
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (req.method === 'PATCH') {
      bodies.push(JSON.parse(await req.text()));
      if (bodies.length === 1) return { status: 500, body: JSON.stringify({ error: { code: 'internal', message: 'Server trouble' } }) };
      await new Promise<void>((resolve) => { gate.release = resolve; });
      return JSON.stringify({ ...workOrder(1, BALER), version: 2 });
    }
    if (url.pathname === '/api/tables/t1/records') return JSON.stringify({ items: [machine('7', JD.label), machine('8', BALER.label)], nextCursor: null });
    return JSON.stringify({ items: [workOrder(1, null)], nextCursor: null });
  });
  renderApp(<RecordGrid table={linkTable} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('searchbox', { name: 'Search for Equipment for record 1' }));
  await user.click(await screen.findByRole('button', { name: 'JD 8245R' }));
  await screen.findByText('Not saved');
  await user.click(screen.getByRole('button', { name: 'Change' }));
  await user.click(await screen.findByRole('button', { name: 'Baler' }));
  await vi.waitFor(() => expect(bodies).toHaveLength(2));
  const cell = picker().closest('td')!;
  expect(within(cell).getByRole('button', { name: 'Try saving again' })).toBeDisabled();
  expect(cell).toHaveTextContent('Saving...');
  gate.release();
  await vi.waitFor(() => expect(screen.queryByText('Not saved')).not.toBeInTheDocument());
  expect(screen.queryByText('Saving...')).not.toBeInTheDocument();
  expect(within(picker()).getByRole('link', { name: 'Baler' })).toBeInTheDocument();
  expect(bodies).toHaveLength(2);
});

const FORBIDDEN_APP = "You don't have access to this app";
const stuckYear1 = `${FORBIDDEN_APP} Reload shows the saved value of Year in Tractor 1; what you typed there will be replaced.`;

/**
 * Year in record 1 is refused twice, then a new value is typed and Reload pressed: the click sends the new value, which is
 * held until `gate.release`, and answered by `late`. Saves after it are answered by `after` in turn.
 */
async function reloadWithSaveOut(late: 'refused' | 'saved', after: ('fail' | 'ok' | 'held')[] = []) {
  const gate = { release: () => {}, next: () => {} };
  const bodies = patchesAnswered(async (index, body) => {
    const saved = () => JSON.stringify({ ...record(1, { [NAME_ID]: 'Tractor 1', [YEAR_ID]: Number(body.values[YEAR_ID]) }), version: index });
    if (index < 2) return json(403, { error: { code: 'forbidden', message: FORBIDDEN_APP } });
    if (index === 2) {
      await new Promise<void>((resolve) => { gate.release = resolve; });
      return late === 'refused' ? json(403, { error: { code: 'forbidden', message: FORBIDDEN_APP } }) : saved();
    }
    const then = after[index - 3];
    if (then === 'held') await new Promise<void>((resolve) => { gate.next = resolve; });
    return then === 'fail' ? failed500() : saved();
  });
  renderApp(<RecordGrid table={table} />);
  const { user, input } = await editYear('1999');
  await user.click(await screen.findByRole('button', { name: 'Try saving again' }));
  await screen.findByText(stuckYear1);
  await user.clear(input);
  await user.type(input, '2020');
  await user.click(within(screen.getByText(stuckYear1).closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(bodies).toHaveLength(3));
  expect(bodies[2]?.values).toEqual({ [YEAR_ID]: '2020' });
  await vi.waitFor(() => expect(screen.queryByText(stuckYear1)).not.toBeInTheDocument());
  await vi.waitFor(() => expect(screen.getByLabelText('Year for record 1')).toHaveValue('2001'));
  return { user, gate, bodies };
}

test('a save sent as Reload was pressed and refused afterwards changes nothing in the cell Reload replaced', async () => {
  const { gate } = await reloadWithSaveOut('refused');
  gate.release();
  await new Promise((r) => setTimeout(r, 50));
  const year = screen.getByLabelText('Year for record 1');
  expect(year).toHaveValue('2001');
  expect(screen.queryByText('Not saved')).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Try saving again' })).not.toBeInTheDocument();
  expect(year).toBeEnabled();
});

test('a save sent as Reload was pressed that succeeds afterwards shows what was saved, with no mark', async () => {
  const { gate } = await reloadWithSaveOut('saved');
  gate.release();
  await vi.waitFor(() => expect(screen.getByLabelText('Year for record 1')).toHaveValue('2020'));
  expect(screen.queryByText('Not saved')).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('saves of a replaced cell sent after Reload are counted on their own: a late answer from before neither hides nor clears them', async () => {
  const { user, gate, bodies } = await reloadWithSaveOut('refused', ['fail', 'held']);
  const year = screen.getByLabelText('Year for record 1');
  await user.clear(year);
  await user.type(year, '2030{Enter}'); // waits behind the save still out from before Reload
  gate.release();
  await screen.findByText('Not saved');
  expect(bodies).toHaveLength(4);
  expect(year).toHaveValue('2030');
  await user.clear(year);
  await user.type(year, '2031{Enter}');
  await vi.waitFor(() => expect(bodies).toHaveLength(5));
  expect(screen.getByRole('button', { name: 'Try saving again' })).toBeDisabled();
  expect(year.closest('td')).toHaveTextContent('Saving...');
  gate.next();
  await vi.waitFor(() => expect(screen.queryByText('Not saved')).not.toBeInTheDocument());
  expect(screen.queryByText('Saving...')).not.toBeInTheDocument();
  expect(year).toHaveValue('2031');
});

test('a save of a record Reload did not replace still marks its cell when it fails after the Reload', async () => {
  const gate = { release: () => {} };
  answerLists(async (req) => {
    if (req.method !== 'PATCH') return undefined;
    if (req.url.endsWith('/r1')) return json(409, { error: { code: 'conflict', message: CONFLICT } }) as never;
    await new Promise<void>((resolve) => { gate.release = resolve; });
    return failed500() as never;
  });
  renderApp(<RecordGrid table={table} />);
  const user = userEvent.setup();
  const second = await screen.findByLabelText('Year for record 2');
  await user.clear(second);
  await user.type(second, '1999{Enter}');
  await vi.waitFor(() => expect(patches()).toHaveLength(1));
  await editYear('2020');
  await screen.findByText(lockedAlert('Tractor 1'));
  await user.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(screen.getByLabelText('Year for record 1')).toBeEnabled());
  gate.release();
  await screen.findByText('Not saved');
  expect(screen.getByLabelText('Year for record 2')).toHaveValue('1999');
  expect(screen.getByLabelText('Year for record 2')).toHaveAccessibleDescription('Not saved');
  expect(screen.getByLabelText('Year for record 1')).toHaveValue('2001');
});

/** Record 3 drops out of the list that Reload brings back while it holds a typed value; record 2 saves when `ok` is set. */
function recordGoesAway() {
  const state = { ok: false };
  let lists = 0;
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (req.method === 'PATCH') {
      const body = JSON.parse(await req.text());
      if (url.pathname.endsWith('/r1')) return { status: 409, body: JSON.stringify({ error: { code: 'conflict', message: CONFLICT } }) };
      if (url.pathname.endsWith('/r2') && state.ok) return JSON.stringify({ ...record(2, { [NAME_ID]: 'Tractor 2', [YEAR_ID]: body.values[YEAR_ID] }), version: 2 });
      return { status: 503, body: JSON.stringify({ error: { code: 'busy', message: BUSY } }) };
    }
    lists += 1;
    return JSON.stringify({ items: lists === 1 ? [record(1), record(2), record(3)] : [record(1), record(2)], nextCursor: null });
  });
  return state;
}

const GONE = 'A record you were changing is no longer in this list.';

async function loseRecord3() {
  const { user } = await editYear('1999');
  await screen.findByText(lockedAlert('Tractor 1'));
  const third = screen.getByLabelText('Year for record 3');
  await user.clear(third);
  await user.type(third, '3333{Enter}');
  await screen.findByText(BUSY);
  await user.click(within(screen.getByText(lockedAlert('Tractor 1')).closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'Reload' }));
  await screen.findByText(GONE);
  return user;
}

test('the note that a record is no longer in the list can be dismissed', async () => {
  recordGoesAway();
  renderApp(<RecordGrid table={table} />);
  const user = await loseRecord3();
  await user.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByText(GONE)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument();
});

test('the note that a record is no longer in the list goes at the next successful save in the grid', async () => {
  const state = recordGoesAway();
  renderApp(<RecordGrid table={table} />);
  const user = await loseRecord3();
  state.ok = true;
  const second = screen.getByLabelText('Year for record 2');
  await user.clear(second);
  await user.type(second, '2222{Enter}');
  await vi.waitFor(() => expect(screen.queryByText(GONE)).not.toBeInTheDocument());
  expect(second).toHaveValue('2222');
});

function TableSwitch() {
  const [tableId, setTableId] = useState('t1');
  return (
    <>
      <button type="button" onClick={() => setTableId('t9')}>Other table</button>
      <RecordGrid table={{ ...table, id: tableId }} />
    </>
  );
}

test('a saved record kept for one table is never shown in place of a record with the same id in another table', async () => {
  answerLists((req) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'PATCH') return json(200, { ...record(1, { [NAME_ID]: 'Tractor 1', [YEAR_ID]: 1999 }), version: 2 }) as never;
    if (url.pathname === '/api/tables/t9/records') return JSON.stringify({ items: [record(1, { [NAME_ID]: 'Other 1', [YEAR_ID]: 1500 })], nextCursor: null }) as never;
    return undefined;
  });
  renderApp(<TableSwitch />);
  const { user, input } = await editYear('1999');
  await vi.waitFor(() => expect(patches()).toHaveLength(1));
  await vi.waitFor(() => expect(input).toHaveValue('1999'));
  await user.click(screen.getByRole('button', { name: 'Other table' }));
  await vi.waitFor(() => expect(screen.getByLabelText('Name for record 1')).toHaveValue('Other 1'));
  expect(screen.getByLabelText('Year for record 1')).toHaveValue('1500');
});

const busy503 = () => json(503, { error: { code: 'busy', message: BUSY } });

test('Escape in a checkbox cell marked Not saved after a busy answer shows the saved value, sends nothing, and follows outside changes again', async () => {
  answerLists((req) => (req.method === 'PATCH' ? (busy503() as never) : undefined));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderApp(<RecordGrid table={checks} />, '/', client);
  const user = userEvent.setup();
  const done = await screen.findByRole('checkbox', { name: 'Done for record 1' });
  await user.click(done);
  await screen.findByText('Not saved');
  expect(done).toBeChecked();
  done.focus();
  await user.keyboard('{Escape}');
  expect(done).not.toBeChecked();
  expect(screen.queryByText('Not saved')).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Try saving again' })).not.toBeInTheDocument();
  await new Promise((r) => setTimeout(r, 20));
  expect(patches()).toHaveLength(1);
  act(() => {
    client.setQueryData(['records', 't1', 'id', 'asc'], {
      pages: [{ items: [record(1, { [NAME_ID]: 'Tractor 1', [YEAR_ID]: 2001, f_done: true }), record(2)], nextCursor: null }], pageParams: [null] });
  });
  await vi.waitFor(() => expect(done).toBeChecked());
});

test('Escape in a choice cell marked Not saved after a busy answer shows the saved value and sends nothing', async () => {
  answerLists((req) => (req.method === 'PATCH' ? (busy503() as never) : undefined));
  renderApp(<RecordGrid table={checks} />);
  const user = userEvent.setup();
  const kind = await screen.findByRole('combobox', { name: 'Kind for record 1' });
  await user.selectOptions(kind, 'Green');
  await screen.findByText('Not saved');
  kind.focus();
  await user.keyboard('{Escape}');
  expect(kind).toHaveValue('');
  expect(screen.queryByText('Not saved')).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await new Promise((r) => setTimeout(r, 20));
  expect(patches()).toHaveLength(1);
});

test('Escape while a save of a checkbox cell is out drops nothing', async () => {
  const gate = { release: () => {} };
  const bodies = patchesAnswered(async (index) => {
    if (index === 1) await new Promise<void>((resolve) => { gate.release = resolve; });
    return busy503();
  });
  renderApp(<RecordGrid table={checks} />);
  const user = userEvent.setup();
  const done = await screen.findByRole('checkbox', { name: 'Done for record 1' });
  await user.click(done);
  await screen.findByText('Not saved');
  await user.click(screen.getByRole('button', { name: 'Try saving again' }));
  await vi.waitFor(() => expect(bodies).toHaveLength(2));
  done.focus();
  await user.keyboard('{Escape}');
  expect(done).toBeChecked();
  expect(done).toHaveAccessibleDescription('Not saved');
  gate.release();
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Try saving again' })).toBeEnabled());
  expect(done).toBeChecked();
  expect(done).toHaveAccessibleDescription('Not saved');
  expect(bodies).toHaveLength(2);
});

/** A link cell starting at `start` whose saves are all answered busy. */
function busyLinkCell(start: typeof JD | null) {
  const bodies: unknown[] = [];
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (req.method === 'PATCH') {
      bodies.push(JSON.parse(await req.text()));
      return { status: 503, body: JSON.stringify({ error: { code: 'busy', message: BUSY } }) };
    }
    if (url.pathname === '/api/tables/t1/records') return JSON.stringify({ items: [machine('7', JD.label), machine('8', BALER.label)], nextCursor: null });
    return JSON.stringify({ items: [workOrder(1, start)], nextCursor: null });
  });
  return bodies;
}

test('Escape in a link cell whose pick is Not saved after a busy answer shows the saved value and sends nothing', async () => {
  const bodies = busyLinkCell(null);
  renderApp(<RecordGrid table={linkTable} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('searchbox', { name: 'Search for Equipment for record 1' }));
  await user.click(await screen.findByRole('button', { name: 'JD 8245R' }));
  await screen.findByText('Not saved');
  await vi.waitFor(() => expect(within(picker()).getByRole('button', { name: 'Change' })).toHaveFocus());
  await user.keyboard('{Escape}');
  expect(within(picker()).queryByRole('link')).not.toBeInTheDocument();
  expect(within(picker()).getByRole('searchbox')).toHaveFocus();
  expect(screen.queryByText('Searching...')).not.toBeInTheDocument();
  expect(screen.queryByText('Not saved')).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await new Promise((r) => setTimeout(r, 20));
  expect(bodies).toHaveLength(1);
});

test('in a link cell with its search open the first Escape closes the search and the second drops the unsaved pick', async () => {
  const bodies = busyLinkCell(BALER);
  renderApp(<RecordGrid table={linkTable} />);
  const user = userEvent.setup();
  await within(await screen.findByRole('group', { name: 'Equipment for record 1' })).findByRole('link', { name: 'Baler' });
  await user.click(screen.getByRole('button', { name: 'Change' }));
  await user.click(await screen.findByRole('button', { name: 'JD 8245R' }));
  await screen.findByText('Not saved');
  await user.click(within(picker()).getByRole('button', { name: 'Change' }));
  await screen.findByRole('button', { name: 'Baler' });
  await user.keyboard('{Escape}');
  expect(within(picker()).getByRole('link', { name: 'JD 8245R' })).toBeInTheDocument();
  expect(within(picker()).queryByRole('searchbox')).not.toBeInTheDocument();
  expect(screen.getByText('Not saved')).toBeInTheDocument();
  await user.keyboard('{Escape}');
  expect(within(picker()).getByRole('link', { name: 'Baler' })).toBeInTheDocument();
  expect(screen.queryByText('Not saved')).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await new Promise((r) => setTimeout(r, 20));
  expect(bodies).toHaveLength(1);
});

test('Saving... is in a status region so it is announced without moving focus', async () => {
  const gate = { release: () => {} };
  patchesAnswered(async (index) => {
    if (index === 1) await new Promise<void>((resolve) => { gate.release = resolve; });
    return failed500();
  });
  renderApp(<RecordGrid table={table} />);
  const { user, input } = await editYear('5');
  await screen.findByText('Not saved');
  await user.clear(input);
  await user.type(input, '7{Enter}');
  const status = await within(input.closest('td')!).findByRole('status');
  expect(status).toHaveTextContent('Saving...');
  expect(input).toHaveFocus();
  gate.release();
  await vi.waitFor(() => expect(screen.queryByText('Saving...')).not.toBeInTheDocument());
});

test('Escape in a link cell while a save of it is out drops nothing and moves no focus when the answer comes later', async () => {
  const bodies: unknown[] = [];
  const gate = { release: () => {} };
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (req.method === 'PATCH') {
      bodies.push(JSON.parse(await req.text()));
      if (bodies.length === 2) await new Promise<void>((resolve) => { gate.release = resolve; });
      return { status: 503, body: JSON.stringify({ error: { code: 'busy', message: BUSY } }) };
    }
    if (url.pathname === '/api/tables/t1/records') return JSON.stringify({ items: [machine('7', JD.label), machine('8', BALER.label)], nextCursor: null });
    return JSON.stringify({ items: [workOrder(1, null)], nextCursor: null });
  });
  renderApp(<RecordGrid table={linkTable} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('searchbox', { name: 'Search for Equipment for record 1' }));
  await user.click(await screen.findByRole('button', { name: 'JD 8245R' }));
  await screen.findByText('Not saved');
  await user.click(screen.getByRole('button', { name: 'Try saving again' }));
  await vi.waitFor(() => expect(bodies).toHaveLength(2));
  within(picker()).getByRole('button', { name: 'Change' }).focus();
  await user.keyboard('{Escape}');
  expect(within(picker()).getByRole('link', { name: 'JD 8245R' })).toBeInTheDocument();
  (document.activeElement as HTMLElement).blur();
  expect(document.body).toHaveFocus();
  gate.release();
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Try saving again' })).toBeEnabled());
  await new Promise((r) => setTimeout(r, 20));
  expect(document.body).toHaveFocus();
  expect(screen.getByText('Not saved')).toBeInTheDocument();
});

test('Escape in a link cell of a record locked by a conflict moves no focus, then or after Reload', async () => {
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (req.method === 'PATCH') return { status: 409, body: JSON.stringify({ error: { code: 'conflict', message: CONFLICT } }) };
    if (url.pathname === '/api/tables/t1/records') return JSON.stringify({ items: [machine('7', JD.label), machine('8', BALER.label)], nextCursor: null });
    return JSON.stringify({ items: [workOrder(1, BALER)], nextCursor: null });
  });
  renderApp(<RecordGrid table={linkTable} />);
  const user = userEvent.setup();
  await within(await screen.findByRole('group', { name: 'Equipment for record 1' })).findByRole('link', { name: 'Baler' });
  await user.click(screen.getByRole('button', { name: 'Change' }));
  await user.click(await screen.findByRole('button', { name: 'JD 8245R' }));
  await screen.findByText(lockedAlert('Job 1'));
  const name = within(picker()).getByRole('link', { name: 'JD 8245R' });
  name.focus();
  await user.keyboard('{Escape}');
  expect(name).toHaveFocus();
  expect(within(picker()).getByRole('link', { name: 'JD 8245R' })).toBeInTheDocument();
  const reload = screen.getByRole('button', { name: 'Reload' });
  reload.focus();
  await user.keyboard('{Enter}');
  await within(await screen.findByRole('group', { name: 'Equipment for record 1' })).findByRole('link', { name: 'Baler' });
  await new Promise((r) => setTimeout(r, 20));
  expect(picker()).not.toContainElement(document.activeElement as HTMLElement);
});

const jobList = { 'GET /api/me': { body: owner }, 'GET /api/tables/t8/records': { body: { items: [
  job(1, [fileValue(1), fileValue(2, { name: 'invoice.pdf', contentType: 'application/pdf', hasThumb: false }), fileValue(3)]), job(2), job(3, [fileValue(4)])], nextCursor: null } } };

test('an attachment cell shows the first two files and the count, opens the record, and is neither edited nor sorted by', async () => {
  mockApi(jobList);
  renderApp(<RecordGrid table={jobs} editing />);
  const cell = await screen.findByRole('link', { name: 'Photos for record 1: 3 files' });
  expect(cell).toHaveAttribute('href', '/tables/t8/records/j1');
  expect([...cell.querySelectorAll('img')].map((img) => img.getAttribute('src'))).toEqual(['/api/files/file1/thumb']);
  expect(cell).toHaveTextContent('PDF');
  expect(cell).toHaveTextContent('3 files');
  expect(screen.getByRole('link', { name: 'Photos for record 3: 1 file' })).toHaveAttribute('href', '/tables/t8/records/j3');
  expect(screen.queryByRole('link', { name: /Photos for record 2/ })).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Photos for record 1')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Title for record 1')).toHaveValue('Job 1');
  expect(screen.queryByRole('button', { name: 'Sort by Photos' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Sort by Title' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Field options for Photos' })).toBeInTheDocument();
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method && c[1].method !== 'GET')).toEqual([]);
});

test('an attachment cell holds only its link: the third file is not drawn, a file without a thumbnail asks for none, and an empty cell is empty', async () => {
  mockApi(jobList);
  renderApp(<RecordGrid table={jobs} />);
  const cell = (await screen.findByRole('link', { name: 'Photos for record 1: 3 files' })).closest('td')!;
  // Only the record's link: no editor, no other control and no link to a file.
  expect(within(cell).getAllByRole('link')).toHaveLength(1);
  expect(cell.querySelectorAll('input, select, textarea, button')).toHaveLength(0);
  expect(cell.querySelectorAll('.file-thumb')).toHaveLength(2);
  const empty = within(screen.getAllByRole('row')[2]!).getAllByRole('cell').at(-1)!;
  expect(empty).toBeEmptyDOMElement();
  expect(document.querySelectorAll('img[src="/api/files/file2/thumb"], img[src="/api/files/file3/thumb"]')).toHaveLength(0);
});

test('keys on an attachment cell do what they do on a calculated cell: typing changes nothing, and Enter follows the link as Open does', async () => {
  mockApi(jobList);
  const user = userEvent.setup();
  renderApp(
    <Routes>
      <Route path="/tables/t8" element={<RecordGrid table={jobs} />} />
      <Route path="/tables/t8/records/:recordId" element={<RecordShown />} />
    </Routes>,
    '/tables/t8',
  );
  const title = await screen.findByLabelText('Title for record 1');
  await user.click(title);
  await user.tab();
  const cell = screen.getByRole('link', { name: 'Photos for record 1: 3 files' });
  expect(cell).toHaveFocus();
  await user.keyboard('abc{ArrowDown}{ArrowRight}{Backspace}{Delete}');
  expect(cell).toHaveFocus();
  expect(cell).toHaveTextContent('3 files');
  expect(screen.queryByRole('textbox', { name: /Photos/ })).not.toBeInTheDocument();
  await user.keyboard('{Enter}');
  expect(await screen.findByText('Showing j1')).toBeInTheDocument();
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method && c[1].method !== 'GET')).toEqual([]);
});

test('sorting by another field still works beside an attachment field, and its files come with the sorted records', async () => {
  mockApi(jobList);
  renderApp(<RecordGrid table={jobs} />);
  const user = userEvent.setup();
  await screen.findByRole('link', { name: 'Photos for record 1: 3 files' });
  await user.click(screen.getByRole('button', { name: 'Sort by Title' }));
  await vi.waitFor(() => expect(screen.getByRole('columnheader', { name: /Title/ })).toHaveAttribute('aria-sort', 'ascending'));
  expect(listCalls().at(-1)).toContain('sort=f_jtitle&dir=asc');
  expect(screen.getByRole('link', { name: 'Photos for record 1: 3 files' })).toBeInTheDocument();
  expect(screen.getByRole('columnheader', { name: /Photos/ })).not.toHaveAttribute('aria-sort');
});

describe('attachments on a phone', () => {
  const original = window.matchMedia;
  beforeEach(() => {
    window.matchMedia = ((query: string) => ({
      matches: query === '(max-width: 639px)', media: query, addEventListener: () => {}, removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
  });
  afterEach(() => {
    window.matchMedia = original;
  });

  test('the cell shows the files and the count with no link of its own: the row opens the record', async () => {
    mockApi(jobList);
    renderApp(<RecordGrid table={jobs} />);
    const row = (await screen.findByRole('link', { name: 'Open record 1' })).closest('tr')!;
    expect(within(row).getAllByRole('link')).toHaveLength(1);
    expect(row).toHaveTextContent('3 files');
    expect(row.querySelectorAll('img')).toHaveLength(1);
  });

  test('a tap on the files opens the record, and the field\'s head has its menu but no sort', async () => {
    mockApi(jobList);
    const user = userEvent.setup();
    renderApp(
      <Routes>
        <Route path="/tables/t8" element={<RecordGrid table={jobs} editing />} />
        <Route path="/tables/t8/records/:recordId" element={<RecordShown />} />
      </Routes>,
      '/tables/t8',
    );
    const row = (await screen.findByRole('link', { name: 'Open record 3' })).closest('tr')!;
    expect(screen.queryByRole('button', { name: 'Sort by Photos' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Field options for Photos' })).toBeInTheDocument();
    await user.click(within(row).getByText('1 file'));
    expect(await screen.findByText('Showing j3')).toBeInTheDocument();
  });
});

describe('a save after an automation changed the record', () => {
  const AUTOMATION_CHANGED = 'An automation changed this record after you opened it.';
  const workOrdersDone: TableDef = {
    id: 't1', appId: 'app1', name: 'Work Orders', labelFieldId: null,
    fields: [
      field('f_title', 't1', 'Title', 'text', null, 0),
      { ...field('f_status', 't1', 'Status', 'choice', null, 1), options: ['Open', 'Done'] },
      field('f_hours', 't1', 'Hours', 'number', null, 2),
      field('f_closed', 't1', 'Closed on', 'date', null, 3),
      field('f_notes', 't1', 'Notes', 'text', null, 4),
    ],
  };

  /**
   * The server for one work order: a save that marks it Done is answered, and then an automation closes it (Closed on and
   * Notes), raising its version once more. A save under an older version is refused with the automation's words.
   */
  function serveWorkOrder() {
    let stored: RecordDto = {
      id: 'r1', version: 1, label: 'Hydraulic leak', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
      values: { f_title: 'Hydraulic leak', f_status: 'Open', f_hours: null, f_closed: null, f_notes: null },
    };
    fetchMock.mockResponse(async (req) => {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/api/me') return JSON.stringify(owner);
      if (req.method === 'GET' && url.pathname === '/api/tables/t1/records') return JSON.stringify({ items: [stored], nextCursor: null });
      if (req.method === 'GET' && url.pathname === '/api/tables/t1/records/r1') return JSON.stringify(stored);
      if (req.method === 'PATCH' && url.pathname === '/api/tables/t1/records/r1') {
        const body = JSON.parse(await req.text()) as { version: number; values: Record<string, unknown> };
        if (body.version !== stored.version) return json(409, { error: { code: 'conflict', message: AUTOMATION_CHANGED } }) as never;
        const typed = Object.fromEntries(Object.entries(body.values).map(([id, v]) => [id, id === 'f_hours' && v !== null ? Number(v) : v]));
        const answer = { ...stored, version: stored.version + 1, values: { ...stored.values, ...typed } as RecordDto['values'] };
        stored = body.values.f_status === 'Done'
          ? { ...answer, version: answer.version + 1, values: { ...answer.values, f_closed: '2026-12-08', f_notes: 'Closed by the office' } }
          : answer;
        return JSON.stringify(answer);
      }
      return json(404, { error: { code: 'not_found', message: 'Not found' } }) as never;
    });
  }

  const sentBodies = () => patches().map((c) => JSON.parse(String(c[1]?.body)) as unknown);

  test('a work order marked Done, then hours typed on its line: both saves land, and the line shows the date the automation filled', async () => {
    serveWorkOrder();
    renderApp(<RecordGrid table={workOrdersDone} />);
    const user = userEvent.setup();
    await user.selectOptions(await screen.findByLabelText('Status for record 1'), 'Done');
    await vi.waitFor(() => expect(patches()).toHaveLength(1));
    const hours = screen.getByLabelText('Hours for record 1');
    await user.type(hours, '3.5{Enter}');
    await vi.waitFor(() => expect(patches()).toHaveLength(3));
    expect(sentBodies()).toEqual([
      { version: 1, values: { f_status: 'Done' } },
      { version: 2, values: { f_hours: '3.5' } },
      { version: 3, values: { f_hours: '3.5' } },
    ]);
    await vi.waitFor(() => expect(screen.getByLabelText('Closed on for record 1')).toHaveValue('2026-12-08'));
    expect(hours).toHaveValue('3.5');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('Not saved')).not.toBeInTheDocument();
    // The next edit goes under the version the second send returned.
    await user.clear(hours);
    await user.type(hours, '4{Enter}');
    await vi.waitFor(() => expect(patches()).toHaveLength(4));
    expect(sentBodies()[3]).toEqual({ version: 4, values: { f_hours: '4' } });
  });

  test('when the automation changed the very field typed in, the server\'s words and Reload stand, with what was typed still in the box', async () => {
    serveWorkOrder();
    renderApp(<RecordGrid table={workOrdersDone} />);
    const user = userEvent.setup();
    await user.selectOptions(await screen.findByLabelText('Status for record 1'), 'Done');
    await vi.waitFor(() => expect(patches()).toHaveLength(1));
    const notes = screen.getByLabelText('Notes for record 1');
    await user.type(notes, 'Seal replaced{Enter}');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(`Hydraulic leak: ${AUTOMATION_CHANGED} Reload shows the saved values; what you typed in that record will be replaced.`);
    expect(within(alert).getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    // Sent once only: the record was read again, and Notes no longer held what the page had read.
    expect(patches()).toHaveLength(2);
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/tables/t1/records/r1') && (c[1]?.method ?? 'GET') === 'GET')).toHaveLength(1);
    expect(notes).toHaveValue('Seal replaced');
  });
});

describe('the grid sends nothing over a change the person has not seen, whichever cell they left first', () => {
  const AUTOMATION_CHANGED = 'An automation changed this record after you opened it.';
  const lockedByAutomation = `Hydraulic leak: ${AUTOMATION_CHANGED} Reload shows the saved values; what you typed in that record will be replaced.`;
  const lockedByOthers = 'Hydraulic leak was changed by someone else. Reload shows the saved values; what you typed in that record will be replaced.';
  const closing: TableDef = {
    id: 't1', appId: 'app1', name: 'Work Orders', labelFieldId: null,
    fields: [
      field('f_title', 't1', 'Title', 'text', null, 0),
      { ...field('f_status', 't1', 'Status', 'choice', null, 1), options: ['Open', 'Done'] },
      field('f_hours', 't1', 'Hours', 'number', null, 2),
      field('f_notes', 't1', 'Notes', 'text', null, 3),
    ],
  };

  /**
   * One work order. Marked Done, it is answered, and an automation then writes Notes, raising its version once more. A save
   * under an older version is refused with the automation's words. `wait(n)` may hold the nth PATCH; a PATCH whose values
   * `offline` picks is lost on the way.
   */
  function serve({ wait = () => undefined, offline = () => false }: { wait?(n: number): Promise<void> | void; offline?(values: Record<string, unknown>): boolean } = {}) {
    let patched = 0;
    let stored: RecordDto = {
      id: 'r1', version: 1, label: 'Hydraulic leak', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
      values: { f_title: 'Hydraulic leak', f_status: 'Open', f_hours: null, f_notes: null },
    };
    fetchMock.mockResponse(async (req) => {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/api/me') return JSON.stringify(owner);
      if (req.method === 'GET' && url.pathname === '/api/tables/t1/records') return JSON.stringify({ items: [stored], nextCursor: null });
      if (req.method === 'GET' && url.pathname === '/api/tables/t1/records/r1') return JSON.stringify(stored);
      if (req.method === 'PATCH' && url.pathname === '/api/tables/t1/records/r1') {
        patched += 1;
        const n = patched;
        await wait(n);
        const body = JSON.parse(await req.text()) as { version: number; values: Record<string, unknown> };
        if (offline(body.values)) return Promise.reject(new Error('offline')) as never;
        if (body.version !== stored.version) return json(409, { error: { code: 'conflict', message: AUTOMATION_CHANGED } }) as never;
        const typed = Object.fromEntries(Object.entries(body.values).map(([id, v]) => [id, id === 'f_hours' && v !== null ? Number(v) : v]));
        const answer = { ...stored, version: stored.version + 1, values: { ...stored.values, ...typed } as RecordDto['values'] };
        stored = body.values.f_status === 'Done'
          ? { ...answer, version: answer.version + 1, values: { ...answer.values, f_notes: 'Closed by the office' } }
          : answer;
        return JSON.stringify(answer);
      }
      return json(404, { error: { code: 'not_found', message: 'Not found' } }) as never;
    });
    return { stored: () => stored };
  }

  function gate() {
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    return { held, release: () => release() };
  }
  const sentValues = () => patches().map((c) => (JSON.parse(String(c[1]?.body)) as { values: unknown }).values);

  async function markDone(user: ReturnType<typeof userEvent.setup>) {
    await user.selectOptions(await screen.findByLabelText('Status for record 1'), 'Done');
    await vi.waitFor(() => expect(patches()).toHaveLength(1));
    await vi.waitFor(() => expect(screen.getByLabelText('Status for record 1')).toHaveValue('Done'));
  }

  test('Done, then Hours, then Notes typed before the Hours retry is answered: the line locks and Notes is never sent', async () => {
    const resend = gate();
    const server = serve({ wait: (n) => (n === 3 ? resend.held : undefined) });
    renderApp(<RecordGrid table={closing} />);
    const user = userEvent.setup();
    await markDone(user);
    await user.type(screen.getByLabelText('Hours for record 1'), '3.5{Enter}');
    // The refusal was met, the record read again (Hours untouched there), and Hours is sent again and held.
    await vi.waitFor(() => expect(patches()).toHaveLength(3));
    const notes = screen.getByLabelText('Notes for record 1');
    await user.type(notes, 'Seal replaced');
    resend.release();
    await vi.waitFor(() => expect(screen.getByLabelText('Hours for record 1')).toHaveValue('3.5'));
    await user.keyboard('{Enter}');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(lockedByAutomation);
    expect(within(alert).getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(sentValues()).toEqual([{ f_status: 'Done' }, { f_hours: '3.5' }, { f_hours: '3.5' }]);
    expect(notes).toHaveValue('Seal replaced');
    expect(notes).toHaveAccessibleDescription('Not saved');
    expect(server.stored().values.f_notes).toBe('Closed by the office');
  });

  test('Notes being typed while the refused Hours is read again: the line locks and nothing more is sent', async () => {
    const first = gate();
    const server = serve({ wait: (n) => (n === 2 ? first.held : undefined) });
    renderApp(<RecordGrid table={closing} />);
    const user = userEvent.setup();
    await markDone(user);
    await user.type(screen.getByLabelText('Hours for record 1'), '3.5{Enter}');
    await vi.waitFor(() => expect(patches()).toHaveLength(2));
    const notes = screen.getByLabelText('Notes for record 1');
    await user.type(notes, 'Seal replaced');
    first.release();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(lockedByAutomation);
    expect(patches()).toHaveLength(2);
    expect(notes).toHaveValue('Seal replaced');
    await vi.waitFor(() => expect(notes).toHaveAccessibleDescription('Not saved'));
    expect(screen.getByLabelText('Hours for record 1')).toHaveAccessibleDescription('Not saved');
    expect(server.stored().values).toMatchObject({ f_hours: null, f_notes: 'Closed by the office' });
  });

  test('Notes left while the refused Hours is still out waits its turn, and the line locks with neither sent again', async () => {
    const first = gate();
    const server = serve({ wait: (n) => (n === 2 ? first.held : undefined) });
    renderApp(<RecordGrid table={closing} />);
    const user = userEvent.setup();
    await markDone(user);
    await user.type(screen.getByLabelText('Hours for record 1'), '3.5{Enter}');
    await vi.waitFor(() => expect(patches()).toHaveLength(2));
    await user.type(screen.getByLabelText('Notes for record 1'), 'Seal replaced{Enter}');
    first.release();
    expect(await screen.findByRole('alert')).toHaveTextContent(lockedByAutomation);
    expect(patches()).toHaveLength(2);
    expect(server.stored().values.f_notes).toBe('Closed by the office');
  });

  test('a Notes left Not saved by a lost connection keeps Hours\' refusal standing once the automation has written Notes', async () => {
    // Every save of Notes is lost, so leaving the cell (which sends it again) leaves it Not saved.
    const server = serve({ offline: (values) => 'f_notes' in values });
    renderApp(<RecordGrid table={closing} />);
    const user = userEvent.setup();
    const notes = await screen.findByLabelText('Notes for record 1');
    await user.type(notes, 'Seal replaced{Enter}');
    await vi.waitFor(() => expect(notes).toHaveAccessibleDescription('Not saved'));
    await user.selectOptions(screen.getByLabelText('Status for record 1'), 'Done');
    await vi.waitFor(() => expect(sentValues()).toContainEqual({ f_status: 'Done' }));
    await vi.waitFor(() => expect(screen.getByLabelText('Status for record 1')).toHaveValue('Done'));
    await vi.waitFor(() => expect(notes).toHaveAccessibleDescription('Not saved'));
    await user.type(screen.getByLabelText('Hours for record 1'), '3.5{Enter}');
    await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(lockedByAutomation));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    // After Done, Hours was sent once, and nothing more: neither Hours again nor Notes.
    expect(sentValues().slice(sentValues().findIndex((v) => JSON.stringify(v) === JSON.stringify({ f_status: 'Done' })))).toEqual([{ f_status: 'Done' }, { f_hours: '3.5' }]);
    expect(notes).toHaveValue('Seal replaced');
    expect(server.stored().values.f_notes).toBe('Closed by the office');
  });

  test('Try saving again on a Notes left Not saved, after the list showed someone else\'s Notes, locks the line and sends nothing', async () => {
    const server = serve({ offline: () => true });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderApp(<RecordGrid table={closing} />, '/', client);
    const user = userEvent.setup();
    const notes = await screen.findByLabelText('Notes for record 1');
    await user.type(notes, 'Seal replaced{Enter}');
    await vi.waitFor(() => expect(notes).toHaveAccessibleDescription('Not saved'));
    // Someone else writes Notes; the list is read again, and the cell still shows what was typed.
    const before = server.stored();
    fetchMock.mockResponse(async (req) => {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/api/me') return JSON.stringify(owner);
      const now = { ...before, version: 2, values: { ...before.values, f_notes: 'Ordered a seal' } };
      if (req.method === 'GET' && url.pathname === '/api/tables/t1/records') return JSON.stringify({ items: [now], nextCursor: null });
      return JSON.stringify({ ...now, version: 3, values: { ...now.values, f_notes: 'Seal replaced' } });
    });
    await act(() => client.invalidateQueries({ queryKey: ['records', 't1'] }));
    await vi.waitFor(() => expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/tables/t1/records?'))).toHaveLength(2));
    expect(notes).toHaveValue('Seal replaced');
    await user.click(screen.getByRole('button', { name: 'Try saving again' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(lockedByOthers);
    expect(patches()).toHaveLength(1);
    expect(notes).toHaveValue('Seal replaced');
  });
});

test('once the newest failed cell is saved, the alert left for an older failure is not said again', async () => {
  let second = 0;
  answerLists((req) => {
    if (req.method !== 'PATCH') return undefined;
    if (req.url.endsWith('/r1')) return failed500() as never;
    second += 1;
    return second === 1 ? (failed500() as never) : (json(200, { ...record(2, { f_name: 'Tractor 2', [YEAR_ID]: 2030 }), version: 2 }) as never);
  });
  renderApp(<RecordGrid table={table} />);
  await editYear('2020');
  const first = await screen.findByRole('alert');
  const cell = screen.getByLabelText('Year for record 2');
  fireEvent.change(cell, { target: { value: '2030' } });
  fireEvent.keyDown(cell, { key: 'Enter' });
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  const newest = screen.getByRole('alert');
  // Enter in the failed cell sends it again; it is saved, and the first cell's failure is still to be told.
  fireEvent.keyDown(cell, { key: 'Enter' });
  await vi.waitFor(() => expect(patches()).toHaveLength(3));
  await vi.waitFor(() => expect(cell).not.toHaveAccessibleDescription('Not saved'));
  expect(screen.getByRole('alert')).toBe(newest);
  expect(newest).toHaveTextContent('Something went wrong. Try again.');
});

test('the same words for a second cell\'s failure are a fresh alert, said again', async () => {
  answerLists((req) => (req.method === 'PATCH' ? (failed500() as never) : undefined));
  renderApp(<RecordGrid table={table} />);
  await editYear('2020');
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent('Something went wrong. Try again.');
  // Typed in without leaving the first cell, so only the second is sent.
  const second = screen.getByLabelText('Year for record 2');
  fireEvent.change(second, { target: { value: '2030' } });
  fireEvent.keyDown(second, { key: 'Enter' });
  await vi.waitFor(() => expect(patches()).toHaveLength(2));
  expect(String(patches()[1]?.[0])).toContain('/records/r2');
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong. Try again.');
});
