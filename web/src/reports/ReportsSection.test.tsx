import { screen, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import type { ReportSummary } from '@shortline/shared';
import { App } from '../App';
import { mockApi, owner, renderApp } from '../test-utils';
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

test('the app page lists its reports after its forms and before its tables, each opening the report', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/account/members': { body: [] },
    'GET /api/apps/app1/tables': { body: [workOrders] },
    'GET /api/apps/app1/forms': { body: [{ id: 'fm1', tableId: 't20', name: 'New work order', tableName: 'Work Orders' }] },
    'GET /api/apps/app1/reports': { body: two.map((r) => ({ ...r, tableName: 'Work Orders' })) } });
  renderApp(<App />, '/apps/app1');
  const link = await screen.findByRole('link', { name: 'Open Overdue work orders' });
  expect(link).toHaveAttribute('href', '/reports/rp3');
  expect(link).toHaveAccessibleDescription('Work Orders');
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
