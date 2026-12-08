import { useState } from 'react';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LinkPicker } from './LinkPicker';
import { mockApi, owner, renderApp } from '../test-utils';
import type { LinkRef, LinkValue } from '@shortline/shared';
import { linkTable, machine } from './fixtures';

const link = linkTable.fields.find((f) => f.id === 'f_link')!;

/** The picker shows its value; like the grid and the record form, this holds the last pick. */
function Held({ start }: { start: LinkValue | null }) {
  const [value, setValue] = useState(start);
  return <LinkPicker field={link} value={value} label="Equipment" onCommit={setValue} />;
}

test('typing searches the target table and picking commits the record', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items: [machine('7', 'JD 8245R')], nextCursor: null } } });
  const onCommit = vi.fn();
  renderApp(<LinkPicker field={link} value={null} label="Equipment" onCommit={onCommit} />);
  const user = userEvent.setup();
  await user.type(screen.getByRole('searchbox', { name: 'Search for Equipment' }), 'jd');
  await user.click(await screen.findByRole('button', { name: 'JD 8245R' }));
  expect(onCommit).toHaveBeenCalledWith({ id: '7', label: 'JD 8245R' });
  const urls = fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith('/api/tables/t1/records'));
  expect(urls.at(-1)).toBe('/api/tables/t1/records?limit=20&sort=id&dir=asc&search=jd');
});

test('a required picker marks its search box aria-required, and one that is not required does not', () => {
  mockApi({ 'GET /api/me': { body: owner } });
  const { unmount } = renderApp(<LinkPicker field={link} value={null} label="Equipment" required onCommit={vi.fn()} />);
  expect(screen.getByRole('searchbox', { name: 'Search for Equipment' })).toHaveAttribute('aria-required', 'true');
  unmount();
  renderApp(<LinkPicker field={link} value={null} label="Equipment" onCommit={vi.fn()} />);
  expect(screen.getByRole('searchbox', { name: 'Search for Equipment' })).not.toHaveAttribute('aria-required');
});

test('a read-only picker stays as it is: its search box opens no search, and Change and Clear do nothing', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items: [machine('7', 'JD 8245R')], nextCursor: null } } });
  const onCommit = vi.fn();
  const user = userEvent.setup();
  const { unmount } = renderApp(<LinkPicker field={link} value={null} label="Equipment" readOnly onCommit={onCommit} />);
  const search = screen.getByRole('searchbox', { name: 'Search for Equipment' });
  expect(search).toHaveAttribute('aria-disabled', 'true');
  await user.click(search);
  expect(search).toHaveFocus();
  await user.type(search, 'jd');
  expect(search).toHaveValue('');
  expect(screen.queryByRole('button', { name: 'JD 8245R' })).not.toBeInTheDocument();
  expect(fetchMock.mock.calls.filter((c) => String(c[0]).startsWith('/api/tables/t1/records'))).toHaveLength(0);
  unmount();

  renderApp(<LinkPicker field={link} value={{ id: '7', label: 'JD 8245R' }} label="Equipment" readOnly onCommit={onCommit} />);
  for (const name of ['Change', 'Clear']) {
    const button = screen.getByRole('button', { name });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await user.click(button);
  }
  expect(screen.getByRole('link', { name: 'JD 8245R' })).toBeInTheDocument();
  expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  expect(onCommit).not.toHaveBeenCalled();
});

test('a saved link shows its label as a link to that record, and Clear commits null', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  const onCommit = vi.fn();
  renderApp(<LinkPicker field={link} value={{ id: '7', label: 'JD 8245R' }} label="Equipment" onCommit={onCommit} />);
  const group = screen.getByRole('group', { name: 'Equipment' });
  expect(within(group).getByRole('link', { name: 'JD 8245R' })).toHaveAttribute('href', '/tables/t1/records/7');
  await userEvent.setup().click(within(group).getByRole('button', { name: 'Clear' }));
  expect(onCommit).toHaveBeenCalledWith(null);
});

test('a search with no results says so', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items: [], nextCursor: null } } });
  renderApp(<LinkPicker field={link} value={null} label="Equipment" onCommit={vi.fn()} />);
  await userEvent.setup().type(screen.getByRole('searchbox', { name: 'Search for Equipment' }), 'zz');
  expect(await screen.findByText('No matching records')).toBeInTheDocument();
});

test('a slow answer to an older search does not replace the newer results', async () => {
  const slow: { resolve: (body: string) => void } = { resolve: () => {} };
  fetchMock.mockResponse((req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return Promise.resolve(JSON.stringify(owner));
    if (url.searchParams.get('search') === 'a') return new Promise((resolve) => { slow.resolve = resolve; });
    return Promise.resolve(JSON.stringify({ items: [machine('2', 'Newer result')], nextCursor: null }));
  });
  renderApp(<LinkPicker field={link} value={null} label="Equipment" onCommit={vi.fn()} />);
  const user = userEvent.setup();
  const box = screen.getByRole('searchbox', { name: 'Search for Equipment' });
  await user.type(box, 'a');
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('search=a'))).toBe(true));
  await user.type(box, 'b');
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('search=ab'))).toBe(true));
  expect(await screen.findByRole('button', { name: 'Newer result' })).toBeInTheDocument();
  slow.resolve(JSON.stringify({ items: [machine('1', 'Older result')], nextCursor: null }));
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.queryByRole('button', { name: 'Older result' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Newer result' })).toBeInTheDocument();
});

test('picking moves focus to Change, and Escape on Change mode goes back to the link', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items: [machine('7', 'JD 8245R')], nextCursor: null } } });
  renderApp(<Held start={{ id: '3', label: 'Old' }} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Change' }));
  expect(screen.getByRole('searchbox', { name: 'Search for Equipment' })).toHaveFocus();
  await user.keyboard('{Escape}');
  expect(screen.getByRole('button', { name: 'Change' })).toHaveFocus();
  expect(screen.getByRole('link', { name: 'Old' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Change' }));
  await user.click(await screen.findByRole('button', { name: 'JD 8245R' }));
  expect(screen.getByRole('button', { name: 'Change' })).toHaveFocus();
  expect(screen.getByRole('link', { name: 'JD 8245R' })).toBeInTheDocument();
});

/** Answers the record search: one first page, with a cursor to a second page only when there is no search text. */
function pagedSearch() {
  fetchMock.mockResponse((req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return Promise.resolve(JSON.stringify(owner));
    if (url.searchParams.get('cursor') === 'c1') return Promise.resolve(JSON.stringify({ items: [machine('21', 'Second page')], nextCursor: null }));
    const searched = url.searchParams.has('search');
    return Promise.resolve(JSON.stringify({ items: [machine('1', searched ? 'Searched' : 'First page')], nextCursor: searched ? null : 'c1' }));
  });
}

const searchUrls = () => fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith('/api/tables/t1/records'));

test('Show more fetches the next page under the results, then goes, and focus moves to the first new result', async () => {
  pagedSearch();
  renderApp(<LinkPicker field={link} value={null} label="Equipment" onCommit={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('searchbox', { name: 'Search for Equipment' }));
  expect(await screen.findByRole('button', { name: 'First page' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Show more' }));
  const second = await screen.findByRole('button', { name: 'Second page' });
  await vi.waitFor(() => expect(second).toHaveFocus());
  expect(searchUrls().at(-1)).toBe('/api/tables/t1/records?limit=20&sort=id&dir=asc&cursor=c1');
  expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['First page', 'Second page']);
  expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
});

test('Show more works from the keyboard, and new search text drops the pages loaded so far', async () => {
  pagedSearch();
  renderApp(<LinkPicker field={link} value={null} label="Equipment" onCommit={vi.fn()} />);
  const user = userEvent.setup();
  const box = screen.getByRole('searchbox', { name: 'Search for Equipment' });
  await user.click(box);
  await screen.findByRole('button', { name: 'First page' });
  await user.tab();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Show more' })).toHaveFocus();
  await user.keyboard('{Enter}');
  const again = await screen.findByRole('button', { name: 'Second page' });
  await vi.waitFor(() => expect(again).toHaveFocus());
  await user.type(box, 's');
  expect(await screen.findByRole('button', { name: 'Searched' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Second page' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'First page' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
});

test('there is no Show more when the results end on the first page', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items: [machine('7', 'JD 8245R')], nextCursor: null } } });
  renderApp(<LinkPicker field={link} value={null} label="Equipment" onCommit={vi.fn()} />);
  await userEvent.setup().click(screen.getByRole('searchbox', { name: 'Search for Equipment' }));
  expect(await screen.findByRole('button', { name: 'JD 8245R' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
});

test('records with the same name show their record numbers, and picking one commits its plain name', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items: [machine('7', 'Tractor'), machine('9', 'Tractor'), machine('12', 'Baler')], nextCursor: null } } });
  const onCommit = vi.fn();
  renderApp(<LinkPicker field={link} value={null} label="Equipment" onCommit={onCommit} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('searchbox', { name: 'Search for Equipment' }));
  expect(await screen.findByRole('button', { name: 'Tractor (record 9)' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Baler' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Tractor (record 7)' }));
  expect(onCommit).toHaveBeenCalledWith({ id: '7', label: 'Tractor' });
});

test('a message drawn outside the picker (describedBy) is said by the control that has focus, not again by the group', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  const { unmount } = renderApp(<><p id="outside">That record no longer exists</p>
    <LinkPicker field={link} value={{ id: '7', label: 'JD 8245R' }} label="Equipment" describedBy="outside" onCommit={vi.fn()} /></>);
  // The signed-in person is read first.
  await act(async () => {});
  expect(screen.getByRole('button', { name: 'Change' })).toHaveAccessibleDescription('That record no longer exists');
  // Clear, beside it, can hold focus too: it says the message as well.
  expect(screen.getByRole('button', { name: 'Clear' })).toHaveAccessibleDescription('That record no longer exists');
  expect(screen.getByRole('group', { name: 'Equipment' })).not.toHaveAttribute('aria-describedby');
  unmount();
  // Without it, the picker's own message describes the group, as before.
  renderApp(<LinkPicker field={link} value={null} label="Equipment" error="Pick one of the listed records" onCommit={vi.fn()} />);
  await act(async () => {});
  expect(screen.getByRole('group', { name: 'Equipment' })).toHaveAccessibleDescription('Pick one of the listed records');
});

test('a value whose record is gone (no label) shows the search box with Clear, which commits null', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items: [], nextCursor: null } } });
  const onCommit = vi.fn();
  function Gone() {
    const [value, setValue] = useState<LinkRef | null>({ id: '7', label: null });
    return <LinkPicker field={link} value={value} label="Equipment" onCommit={(next) => { onCommit(next); setValue(next); }} />;
  }
  renderApp(<Gone />);
  const user = userEvent.setup();
  expect(screen.getByRole('searchbox', { name: 'Search for Equipment' })).toHaveValue('');
  expect(screen.queryByRole('button', { name: 'Change' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Clear' }));
  expect(onCommit).toHaveBeenCalledWith(null);
  await vi.waitFor(() => expect(screen.getByRole('searchbox', { name: 'Search for Equipment' })).toHaveFocus());
  expect(screen.queryByRole('button', { name: 'Clear' })).not.toBeInTheDocument();
});
