import { act, screen, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import type { ReportSummary } from '@shortline/shared';
import { App } from '../App';
import { mockApi, owner, renderApp } from '../test-utils';
import { reportKey, reportRunKey } from './api';
import { ReportsSection } from './ReportsSection';
import { workOrders } from './fixtures';

const two: ReportSummary[] = [
  { id: 'rp1', tableId: 't20', name: 'Open work orders by machine', kind: 'list', columns: ['f_title'], uses: [] },
  { id: 'rp3', tableId: 't20', name: 'Overdue work orders', kind: 'list', columns: ['f_title'], uses: [] },
];

test("a table's reports, each to open, edit or delete, and New report", async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t20/reports': { body: two } });
  renderApp(<ReportsSection table={workOrders} />);
  const section = await screen.findByRole('region', { name: 'Reports' });
  const items = await within(section).findAllByRole('listitem');
  expect(items.map((li) => li.querySelector('.form-name')?.textContent)).toEqual(['Open work orders by machine', 'Overdue work orders']);
  expect(within(section).getByRole('link', { name: 'Open Overdue work orders' })).toHaveAttribute('href', '/reports/rp3');
  expect(within(section).getByRole('link', { name: 'Edit Overdue work orders' })).toHaveAttribute('href', '/reports/rp3/edit');
  expect(within(section).getByRole('button', { name: 'Delete Overdue work orders' })).toBeInTheDocument();
  expect(within(section).getByRole('link', { name: 'New report' })).toHaveAttribute('href', '/tables/t20/reports/new');
});

test('while the reports load the section says so, and New report is there at once', async () => {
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
  expect(within(section).getByRole('link', { name: 'New report' })).toBeInTheDocument();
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

test('Delete asks first, deletes, and leaves focus on the section heading', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t20/reports': { body: two }, 'DELETE /api/reports/rp3': { status: 204 } });
  renderApp(<ReportsSection table={workOrders} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete Overdue work orders' }));
  expect(screen.getByRole('alertdialog')).toHaveTextContent('Delete "Overdue work orders"? This can\'t be undone.');
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t20/reports': { body: [two[0]] }, 'DELETE /api/reports/rp3': { status: 204 } });
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Reports' })).toHaveFocus());
  expect(screen.queryByText('Overdue work orders')).not.toBeInTheDocument();
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'DELETE').map((c) => String(c[0]))).toEqual(['/api/reports/rp3']);
});

test('a report someone else deleted first is gone as asked; every report list and view is refreshed', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t20/reports': { body: two },
    'DELETE /api/reports/rp3': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidated = vi.spyOn(client, 'invalidateQueries');
  renderApp(<ReportsSection table={workOrders} />, '/', client);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete Overdue work orders' }));
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Reports' })).toHaveFocus());
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(invalidated.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey)))
    .toEqual(expect.arrayContaining(['["reports","t20"]', '["app-reports","app1"]', '["report"]', '["report-run"]']));
});

test('a refused delete says why in the dialog and offers Delete again', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t20/reports': { body: two },
    'DELETE /api/reports/rp3': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<ReportsSection table={workOrders} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete Overdue work orders' }));
  const dialog = screen.getByRole('alertdialog');
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Someone else is changing this app. Try again.');
  expect(within(dialog).getByRole('button', { name: 'Delete' })).toBeEnabled();
  expect(screen.getByText('Overdue work orders')).toBeInTheDocument();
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
    const elsewhere = screen.getByRole('link', { name: 'New report' });
    elsewhere.focus();
    held[2]!(200, two);
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument());
    expect(elsewhere).toHaveFocus();
  });
});

test('a refused delete leaves focus in the dialog, on Delete, which is held while the delete is out; Escape still closes it', async () => {
  const held = gate({ 'GET /api/me': { body: owner }, 'GET /api/tables/t20/reports': { body: two } }, ['DELETE /api/reports/rp3']);
  renderApp(<ReportsSection table={workOrders} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete Overdue work orders' }));
  const dialog = screen.getByRole('alertdialog');
  const del = within(dialog).getByRole('button', { name: 'Delete' });
  await user.click(del);
  await vi.waitFor(() => expect(held).toHaveLength(1));
  expect(del).toHaveAttribute('aria-disabled', 'true');
  expect(del).not.toBeDisabled();
  expect(del).toHaveFocus();
  await user.click(del);
  await user.keyboard('{Enter}');
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'DELETE')).toHaveLength(1);
  held[0]!(503, busy);
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(busy.error.message);
  expect(del).not.toHaveAttribute('aria-disabled');
  expect(del).toHaveFocus();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

test('a second refusal of the same words is a new alert, so it is announced again', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t20/reports': { body: two }, 'DELETE /api/reports/rp3': { status: 503, body: busy } });
  renderApp(<ReportsSection table={workOrders} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete Overdue work orders' }));
  const dialog = screen.getByRole('alertdialog');
  const del = within(dialog).getByRole('button', { name: 'Delete' });
  await user.click(del);
  const first = await within(dialog).findByRole('alert');
  await user.click(del);
  await vi.waitFor(() => expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'DELETE')).toHaveLength(2));
  await vi.waitFor(() => expect(within(dialog).getByRole('alert')).not.toBe(first));
  expect(within(dialog).getByRole('alert')).toHaveTextContent(busy.error.message);
  expect(del).toHaveFocus();
});

test('a list already shown that fails to be read again stays, said to be out of date, with Try again beside it', async () => {
  // The first read answers both reports; the delete goes through; the read after it is refused, then held, then answered.
  let reads = 0;
  const held: ((status: number, body: unknown) => void)[] = [];
  fetchMock.mockResponse((req) => {
    const path = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    if (path === 'GET /api/me') return Promise.resolve({ status: 200, body: JSON.stringify(owner) });
    if (path === 'DELETE /api/reports/rp3') return Promise.resolve({ status: 204 });
    if (path === 'GET /api/tables/t20/reports') {
      reads += 1;
      if (reads === 1) return Promise.resolve({ status: 200, body: JSON.stringify(two) });
      if (reads === 2) return Promise.resolve({ status: 503, body: JSON.stringify(busy) });
      return new Promise((resolve) => held.push((status, body) => resolve({ status, body: JSON.stringify(body) })));
    }
    return Promise.resolve({ status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${path}` } }) });
  });
  renderApp(<ReportsSection table={workOrders} />);
  const user = userEvent.setup();
  const section = await screen.findByRole('region', { name: 'Reports' });
  await user.click(await within(section).findByRole('button', { name: 'Delete Overdue work orders' }));
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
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

test('while a delete is out Cancel and Escape are held too; after a refusal both work again', async () => {
  const held = gate({ 'GET /api/me': { body: owner }, 'GET /api/tables/t20/reports': { body: two } }, ['DELETE /api/reports/rp3']);
  renderApp(<ReportsSection table={workOrders} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete Overdue work orders' }));
  const dialog = screen.getByRole('alertdialog');
  const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(held).toHaveLength(1));
  expect(cancel).toHaveAttribute('aria-disabled', 'true');
  expect(cancel).not.toBeDisabled();
  await user.keyboard('{Escape}');
  await user.click(cancel);
  expect(screen.getByRole('alertdialog')).toBe(dialog);
  held[0]!(503, busy);
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(busy.error.message);
  expect(cancel).not.toHaveAttribute('aria-disabled');
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Delete Overdue work orders' }));
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'DELETE')).toHaveLength(1);
});

test('a deleted report is dropped from what was read of it, so its address says it is gone at once', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t20/reports': { body: two }, 'DELETE /api/reports/rp3': { status: 204 } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(reportKey('rp3'), { report: { id: 'rp3' } });
  client.setQueryData(reportRunKey('rp3', 1), { kind: 'list' });
  client.setQueryData(reportRunKey('rp3', 2), { kind: 'list' });
  client.setQueryData(reportKey('rp1'), { report: { id: 'rp1' } });
  client.setQueryData(reportRunKey('rp1', 1), { kind: 'list' });
  renderApp(<ReportsSection table={workOrders} />, '/', client);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete Overdue work orders' }));
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Reports' })).toHaveFocus());
  expect(client.getQueryCache().findAll({ queryKey: reportKey('rp3') })).toEqual([]);
  expect(client.getQueryCache().findAll({ queryKey: ['report-run', 'rp3'] })).toEqual([]);
  // Another report's are kept (and asked for again where shown).
  expect(client.getQueryData(reportKey('rp1'))).toEqual({ report: { id: 'rp1' } });
  expect(client.getQueryData(reportRunKey('rp1', 1))).toEqual({ kind: 'list' });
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
