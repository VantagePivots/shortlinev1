import { act, screen, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import type { ReportSummary } from '@tabulary/shared';
import { App } from '../App';
import { mockApi, owner, renderApp } from '../test-utils';
import { ReportsSection } from './ReportsSection';
import { workOrders } from './fixtures';

const two: ReportSummary[] = [
  { id: 'rp1', tableId: 't20', name: 'Open work orders by machine', kind: 'list', columns: ['f_title'], uses: [] },
  { id: 'rp3', tableId: 't20', name: 'Overdue work orders', kind: 'list', columns: ['f_title'], uses: [] },
];

test("a table's reports, each to open, and nothing to change them with", async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t20/reports': { body: two } });
  renderApp(<ReportsSection table={workOrders} />);
  const section = await screen.findByRole('region', { name: 'Reports' });
  const items = await within(section).findAllByRole('listitem');
  expect(items.map((li) => li.querySelector('.form-name')?.textContent)).toEqual(['Open work orders by machine', 'Overdue work orders']);
  expect(within(section).getByRole('link', { name: 'Open Overdue work orders' })).toHaveAttribute('href', '/reports/rp3');
  // Even for someone who designs the table: editing, deleting and making reports are done in Build.
  expect(within(section).getAllByRole('link').map((l) => l.getAttribute('aria-label'))).toEqual(['Open Open work orders by machine', 'Open Overdue work orders']);
  expect(within(section).queryAllByRole('button')).toEqual([]);
});

test('while the reports load the section says so', async () => {
  const held: ((body: unknown) => void)[] = [];
  fetchMock.mockResponse((req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/api/tables/t20/reports') return new Promise((resolve) => held.push((body) => resolve({ status: 200, body: JSON.stringify(body) })));
    if (path === '/api/me') return Promise.resolve({ status: 200, body: JSON.stringify(owner) });
    return Promise.resolve({ status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${path}` } }) });
  });
  renderApp(<ReportsSection table={workOrders} />);
  const section = await screen.findByRole('region', { name: 'Reports' });
  expect(within(section).getByRole('status')).toHaveTextContent('Loading reports...');
  await vi.waitFor(() => expect(held).toHaveLength(1));
  held[0]!(two);
  expect(await within(section).findAllByRole('listitem')).toHaveLength(2);
  expect(within(section).queryByText('Loading reports...')).not.toBeInTheDocument();
});

test('no reports yet; a list that fails to load can be tried again', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t20/reports': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<ReportsSection table={workOrders} />);
  const user = userEvent.setup();
  expect(await screen.findByRole('alert')).toHaveTextContent('Someone else is changing this app. Try again.');
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t20/reports': { body: [] } });
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('No reports yet.')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

/** Answers every request from `routes`, except the ones `gated` names, which wait until the test releases them. */
function gate(routes: Record<string, { status?: number; body?: unknown }>, gated: string[]) {
  const held: ((status: number, body?: unknown) => void)[] = [];
  fetchMock.mockResponse((req) => {
    const path = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    if (gated.includes(path)) {
      return new Promise((resolve) => held.push((status, body) => resolve({ status, body: status === 204 ? undefined : JSON.stringify(body ?? {}) })));
    }
    const hit = routes[path];
    if (!hit) return Promise.resolve({ status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${path}` } }) });
    return Promise.resolve({ status: hit.status ?? 200, body: hit.status === 204 ? undefined : JSON.stringify(hit.body ?? {}) });
  });
  return held;
}
const busy = { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } };
const listCalls = () => fetchMock.mock.calls.filter((c) => String(c[0]) === '/api/tables/t20/reports');

test('Try again stays on screen, held, while the list is asked for again; once it comes focus goes to the heading', async () => {
  const held = gate({ 'GET /api/me': { body: owner } }, ['GET /api/tables/t20/reports']);
  renderApp(<ReportsSection table={workOrders} />);
  const user = userEvent.setup();
  const section = await screen.findByRole('region', { name: 'Reports' });
  const status = within(section).getByRole('status');
  expect(status).toHaveTextContent('Loading reports...');
  await vi.waitFor(() => expect(held).toHaveLength(1));
  held[0]!(503, busy);
  const retry = await within(section).findByRole('button', { name: 'Try again' });
  expect(status).toHaveTextContent(/^$/);
  await user.click(retry);
  await vi.waitFor(() => expect(held).toHaveLength(2));
  // While it runs: the same button, held and focused, the failure still shown, and the status line (there all along) says so.
  expect(retry).toBeInTheDocument();
  expect(retry).toHaveAttribute('aria-disabled', 'true');
  expect(retry).not.toBeDisabled();
  expect(retry).toHaveFocus();
  expect(within(section).getByRole('alert')).toHaveTextContent(busy.error.message);
  expect(within(section).getByRole('status')).toBe(status);
  expect(status).toHaveTextContent('Loading reports...');
  await user.click(retry);
  expect(listCalls()).toHaveLength(2);
  held[1]!(200, two);
  await vi.waitFor(() => expect(within(section).getByRole('heading', { name: 'Reports' })).toHaveFocus());
  expect(within(section).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  expect(within(section).queryByRole('alert')).not.toBeInTheDocument();
  expect(within(section).getAllByRole('listitem')).toHaveLength(2);
  expect(status).toHaveTextContent(/^$/);
});

test('a Try again that fails again is a new alert, and Try again is offered again with focus on it', async () => {
  const held = gate({ 'GET /api/me': { body: owner } }, ['GET /api/tables/t20/reports']);
  renderApp(<ReportsSection table={workOrders} />);
  const user = userEvent.setup();
  await vi.waitFor(() => expect(held).toHaveLength(1));
  held[0]!(503, busy);
  const first = await screen.findByRole('alert');
  const retry = screen.getByRole('button', { name: 'Try again' });
  await user.click(retry);
  await vi.waitFor(() => expect(held).toHaveLength(2));
  held[1]!(503, busy);
  await vi.waitFor(() => expect(retry).not.toHaveAttribute('aria-disabled'));
  const second = screen.getByRole('alert');
  expect(second).not.toBe(first);
  expect(second).toHaveTextContent(busy.error.message);
  expect(retry).toHaveFocus();
  expect(screen.getByRole('status')).toHaveTextContent(/^$/);
});

describe('Try again over a list read before', () => {
  /** The section with its list read once, then read again and refused, so the list shown is said to be out of date. */
  async function staleList() {
    const held = gate({ 'GET /api/me': { body: owner } }, ['GET /api/tables/t20/reports']);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderApp(<ReportsSection table={workOrders} />, '/', client);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    held[0]!(200, two);
    expect(await screen.findAllByRole('listitem')).toHaveLength(2);
    act(() => { void client.invalidateQueries({ queryKey: ['reports'] }); });
    await vi.waitFor(() => expect(held).toHaveLength(2));
    held[1]!(503, busy);
    expect(await screen.findByRole('alert')).toHaveTextContent("The reports couldn't be read again");
    return held;
  }

  test('a retry that fails again keeps focus on Try again, not the heading', async () => {
    const held = await staleList();
    const user = userEvent.setup();
    const retry = screen.getByRole('button', { name: 'Try again' });
    await user.click(retry);
    await vi.waitFor(() => expect(held).toHaveLength(3));
    held[2]!(503, busy);
    await vi.waitFor(() => expect(retry).not.toHaveAttribute('aria-disabled'));
    expect(retry).toHaveFocus();
    expect(screen.getByRole('heading', { name: 'Reports' })).not.toHaveFocus();
  });

  test('a retry that works while the person has moved on leaves focus where they put it', async () => {
    const held = await staleList();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await vi.waitFor(() => expect(held).toHaveLength(3));
    const elsewhere = screen.getByRole('link', { name: 'Open Overdue work orders' });
    elsewhere.focus();
    held[2]!(200, two);
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument());
    expect(elsewhere).toHaveFocus();
  });
});

test('a list already shown that fails to be read again stays, said to be out of date, with Try again beside it', async () => {
  // The first read answers both reports; the read after it is refused, then held, then answered.
  let reads = 0;
  const held: ((status: number, body: unknown) => void)[] = [];
  fetchMock.mockResponse((req) => {
    const path = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    if (path === 'GET /api/me') return Promise.resolve({ status: 200, body: JSON.stringify(owner) });
    if (path === 'GET /api/tables/t20/reports') {
      reads += 1;
      if (reads === 1) return Promise.resolve({ status: 200, body: JSON.stringify(two) });
      if (reads === 2) return Promise.resolve({ status: 503, body: JSON.stringify(busy) });
      return new Promise((resolve) => held.push((status, body) => resolve({ status, body: JSON.stringify(body) })));
    }
    return Promise.resolve({ status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${path}` } }) });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderApp(<ReportsSection table={workOrders} />, '/', client);
  const user = userEvent.setup();
  const section = await screen.findByRole('region', { name: 'Reports' });
  expect(await within(section).findAllByRole('listitem')).toHaveLength(2);
  act(() => { void client.invalidateQueries({ queryKey: ['reports'] }); });
  expect(await within(section).findByRole('alert')).toHaveTextContent(
    "The reports couldn't be read again, so this list may be out of date. Someone else is changing this app. Try again.");
  expect(within(section).getAllByRole('listitem')).toHaveLength(2);
  const retry = within(section).getByRole('button', { name: 'Try again' });
  await user.click(retry);
  await vi.waitFor(() => expect(held).toHaveLength(1));
  expect(retry).toHaveAttribute('aria-disabled', 'true');
  expect(retry).toHaveFocus();
  expect(within(section).getByRole('status')).toHaveTextContent('Loading reports...');
  await user.click(retry);
  expect(reads).toBe(3);
  held[0]!(200, [two[0]]);
  await vi.waitFor(() => expect(within(section).getByRole('heading', { name: 'Reports' })).toHaveFocus());
  expect(within(section).queryByRole('alert')).not.toBeInTheDocument();
  expect(within(section).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  expect(within(section).getAllByRole('listitem')).toHaveLength(1);
});

test('the app page lists its reports after its forms and before its tables, each opening the report', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/account/members': { body: [] },
    'GET /api/apps/app1/tables': { body: [workOrders] },
    'GET /api/apps/app1/forms': { body: [{ id: 'fm1', tableId: 't20', name: 'New work order', tableName: 'Work Orders' }] },
    'GET /api/apps/app1/reports': { body: two.map((r) => ({ ...r, tableName: 'Work Orders' })) } });
  renderApp(<App />, '/apps/app1');
  const link = await screen.findByRole('link', { name: 'Open Overdue work orders' });
  expect(link).toHaveAttribute('href', '/reports/rp3');
  expect(within(screen.getByRole('region', { name: 'Reports' })).getByRole('heading', { level: 3, name: 'Work Orders' })).toBeInTheDocument();
  expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Forms', 'Reports', 'Tables']);
});

test('the app page leaves its Reports out when there are none or they cannot be loaded', async () => {
  const base = { 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/account/members': { body: [] },
    'GET /api/apps/app1/tables': { body: [workOrders] }, 'GET /api/apps/app1/forms': { body: [] } };
  mockApi({ ...base, 'GET /api/apps/app1/reports': { body: [] } });
  const answered = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const first = renderApp(<App />, '/apps/app1', answered);
  expect(await screen.findByRole('link', { name: 'Work Orders' })).toBeInTheDocument();
  await vi.waitFor(() => expect(answered.getQueryState(['app-reports', 'app1'])?.status).toBe('success'));
  expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Tables']);
  first.unmount();
  mockApi({ ...base, 'GET /api/apps/app1/reports': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  const failed = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderApp(<App />, '/apps/app1', failed);
  expect(await screen.findByRole('link', { name: 'Work Orders' })).toBeInTheDocument();
  await vi.waitFor(() => expect(failed.getQueryState(['app-reports', 'app1'])?.status).toBe('error'));
  expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Tables']);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('only Open is offered to someone who may not design', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t20/reports': { body: two } });
  const crew = { design: false, add: true, change: true, delete: true, export: true, readOnly: [] };
  renderApp(<ReportsSection table={{ ...workOrders, access: crew }} />);
  const section = await screen.findByRole('region', { name: 'Reports' });
  expect(await within(section).findByRole('link', { name: 'Open Overdue work orders' })).toHaveAttribute('href', '/reports/rp3');
  expect(within(section).getAllByRole('link').map((l) => l.getAttribute('aria-label'))).toEqual(['Open Open work orders by machine', 'Open Overdue work orders']);
  expect(within(section).queryAllByRole('button')).toEqual([]);
});
