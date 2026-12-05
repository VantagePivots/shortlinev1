import { useState } from 'react';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LinkPicker } from './LinkPicker';
import { mockApi, owner, renderApp } from '../test-utils';
import type { LinkValue } from '@shortline/shared';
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
