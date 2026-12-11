import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import { App } from '../App';
import { appFormsKey } from '../forms/api';
import { appReportsKey, reportKey, reportRunKey } from '../reports/api';
import { mockApi, owner, renderApp } from '../test-utils';
import { NO_FORMS, NO_REPORTS } from './BuildLists';

const tables = [{ id: 't1', appId: 'app1', name: 'Tractors', labelFieldId: null, fields: [] }];
const quick = { id: 'fm1', tableId: 't1', name: 'Quick entry', tableName: 'Tractors' };
const old = { id: 'rp1', tableId: 't1', tableName: 'Tractors', name: 'Old tractors', kind: 'list', columns: [], uses: [] };
const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/account/members': { body: [] },
  'GET /api/apps/app1/tables': { body: tables }, 'GET /api/apps/app1/forms': { body: [quick] }, 'GET /api/apps/app1/reports': { body: [old] },
  'GET /api/apps/app1/automations': { body: [] }, 'GET /api/apps/app1/examples': { body: { count: 0 } },
};
const calls = (method: string) => fetchMock.mock.calls.filter((c) => c[1]?.method === method);
const forms = () => screen.findByRole('region', { name: 'Forms' });
const reports = () => screen.findByRole('region', { name: 'Reports' });

async function openDelete(user: ReturnType<typeof userEvent.setup>, region: () => Promise<HTMLElement>, name: string) {
  await user.click(await within(await region()).findByRole('button', { name }));
  return screen.getByRole('alertdialog');
}

describe('deleting a form', () => {
  test('a refusal is said in the dialog, which stays open and offers Delete again', async () => {
    mockApi({ ...base, 'DELETE /api/forms/fm1': { status: 403, body: { error: { code: 'forbidden', message: 'You may not delete forms here.' } } } });
    renderApp(<App />, '/apps/app1/build');
    const user = userEvent.setup();
    const dialog = await openDelete(user, forms, 'Delete Quick entry');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('You may not delete forms here.');
    expect(within(dialog).getByRole('button', { name: 'Delete' })).toBeEnabled();
    expect(within(await forms()).getByRole('link', { name: 'Edit Quick entry' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(calls('DELETE')).toHaveLength(2));
  });

  test('a busy answer is said and can be sent again', async () => {
    mockApi({ ...base, 'DELETE /api/forms/fm1': { status: 503, body: { error: { code: 'busy', message: 'The server is busy. Try again.' } } } });
    renderApp(<App />, '/apps/app1/build');
    const user = userEvent.setup();
    const dialog = await openDelete(user, forms, 'Delete Quick entry');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The server is busy. Try again.');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(calls('DELETE')).toHaveLength(2));
  });

  test('after a delete the form leaves both lists, the dialog closes and focus goes to the Forms heading', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mockApi({ ...base, 'DELETE /api/forms/fm1': { status: 204 } });
    renderApp(<App />, '/apps/app1/build', client);
    const user = userEvent.setup();
    const dialog = await openDelete(user, forms, 'Delete Quick entry');
    mockApi({ ...base, 'GET /api/apps/app1/forms': { body: [] }, 'DELETE /api/forms/fm1': { status: 204 } });
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(await within(await forms()).findByText(NO_FORMS)).toBeInTheDocument();
    await vi.waitFor(() => expect(within(screen.getByRole('region', { name: 'Forms' })).getByRole('heading', { name: 'Forms' })).toHaveFocus());
    expect(client.getQueryData(appFormsKey('app1'))).toEqual([]);
  });

  test('a second press of Delete while the delete is out sends nothing more', async () => {
    const gate = { release: () => {} };
    fetchMock.mockResponse(async (req) => {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (req.method === 'DELETE') {
        await new Promise<void>((resolve) => { gate.release = resolve; });
        return { status: 204 };
      }
      const hit = (base as Record<string, { body: unknown } | undefined>)[`${req.method} ${path}`];
      return hit ? JSON.stringify(hit.body) : { status: 404, body: '{}' };
    });
    renderApp(<App />, '/apps/app1/build');
    const user = userEvent.setup();
    const dialog = await openDelete(user, forms, 'Delete Quick entry');
    const confirm = within(dialog).getByRole('button', { name: 'Delete' });
    await user.click(confirm);
    await user.click(confirm);
    expect(calls('DELETE')).toHaveLength(1);
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    gate.release();
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(calls('DELETE')).toHaveLength(1);
  });

  test('a form someone else already deleted counts as deleted: the list is read again and the dialog closes', async () => {
    mockApi({ ...base, 'DELETE /api/forms/fm1': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
    renderApp(<App />, '/apps/app1/build');
    const user = userEvent.setup();
    const dialog = await openDelete(user, forms, 'Delete Quick entry');
    mockApi({ ...base, 'GET /api/apps/app1/forms': { body: [] }, 'DELETE /api/forms/fm1': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.queryByText('Not found')).not.toBeInTheDocument();
    expect(await within(await forms()).findByText(NO_FORMS)).toBeInTheDocument();
  });

  test('Cancel closes the question, sends nothing and returns focus to the Delete button', async () => {
    mockApi(base);
    renderApp(<App />, '/apps/app1/build');
    const user = userEvent.setup();
    const dialog = await openDelete(user, forms, 'Delete Quick entry');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(calls('DELETE')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Delete Quick entry' })).toHaveFocus();
  });
});

describe('deleting a report', () => {
  test('a refusal is said in the dialog and the report stays', async () => {
    mockApi({ ...base, 'DELETE /api/reports/rp1': { status: 403, body: { error: { code: 'forbidden', message: 'You may not delete reports here.' } } } });
    renderApp(<App />, '/apps/app1/build');
    const user = userEvent.setup();
    const dialog = await openDelete(user, reports, 'Delete Old tractors');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('You may not delete reports here.');
    expect(within(await reports()).getByRole('link', { name: 'Edit Old tractors' })).toBeInTheDocument();
  });

  test('after a delete the report leaves the list, the dialog closes, the app\'s lists are read again and focus goes to the Reports heading', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mockApi({ ...base, 'DELETE /api/reports/rp1': { status: 204 } });
    renderApp(<App />, '/apps/app1/build', client);
    const user = userEvent.setup();
    const dialog = await openDelete(user, reports, 'Delete Old tractors');
    mockApi({ ...base, 'GET /api/apps/app1/reports': { body: [] }, 'DELETE /api/reports/rp1': { status: 204 } });
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(await within(await reports()).findByText(NO_REPORTS)).toBeInTheDocument();
    await vi.waitFor(() => expect(within(screen.getByRole('region', { name: 'Reports' })).getByRole('heading', { name: 'Reports' })).toHaveFocus());
    expect(client.getQueryData(appReportsKey('app1'))).toEqual([]);
  });

  test('a report someone else already deleted counts as deleted', async () => {
    mockApi({ ...base, 'DELETE /api/reports/rp1': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
    renderApp(<App />, '/apps/app1/build');
    const user = userEvent.setup();
    const dialog = await openDelete(user, reports, 'Delete Old tractors');
    mockApi({ ...base, 'GET /api/apps/app1/reports': { body: [] }, 'DELETE /api/reports/rp1': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.queryByText('Not found')).not.toBeInTheDocument();
  });
});

describe('deleting a report: the dialog while a delete is out', () => {
  const busy = { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } };
  /** Answers every request from `base`, except the delete, which waits until the test releases it. */
  function gated(): ((status: number, body?: unknown) => void)[] {
    const held: ((status: number, body?: unknown) => void)[] = [];
    fetchMock.mockResponse((req) => {
      const path = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
      if (path === 'DELETE /api/reports/rp1') {
        return new Promise((resolve) => held.push((status, body) => resolve({ status, body: status === 204 ? undefined : JSON.stringify(body ?? {}) })));
      }
      const hit = (base as Record<string, { body: unknown } | undefined>)[path];
      return Promise.resolve(hit ? { status: 200, body: JSON.stringify(hit.body) } : { status: 404, body: '{}' });
    });
    return held;
  }

  test('a refused delete leaves focus in the dialog, on Delete, which is held while the delete is out; Escape still closes it', async () => {
    const held = gated();
    renderApp(<App />, '/apps/app1/build');
    const user = userEvent.setup();
    const dialog = await openDelete(user, reports, 'Delete Old tractors');
    const del = within(dialog).getByRole('button', { name: 'Delete' });
    await user.click(del);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    expect(del).toHaveAttribute('aria-disabled', 'true');
    expect(del).toHaveFocus();
    await user.click(del);
    await user.keyboard('{Enter}');
    expect(calls('DELETE')).toHaveLength(1);
    held[0]!(503, busy);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(busy.error.message);
    expect(del).not.toHaveAttribute('aria-disabled');
    expect(del).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  test('a second refusal of the same words is a new alert, so it is announced again', async () => {
    mockApi({ ...base, 'DELETE /api/reports/rp1': { status: 503, body: busy } });
    renderApp(<App />, '/apps/app1/build');
    const user = userEvent.setup();
    const dialog = await openDelete(user, reports, 'Delete Old tractors');
    const del = within(dialog).getByRole('button', { name: 'Delete' });
    await user.click(del);
    const first = await within(dialog).findByRole('alert');
    await user.click(del);
    await vi.waitFor(() => expect(calls('DELETE')).toHaveLength(2));
    await vi.waitFor(() => expect(within(dialog).getByRole('alert')).not.toBe(first));
    expect(del).toHaveFocus();
  });

  test('while a delete is out Cancel and Escape are held too; after a refusal both work again', async () => {
    const held = gated();
    renderApp(<App />, '/apps/app1/build');
    const user = userEvent.setup();
    const dialog = await openDelete(user, reports, 'Delete Old tractors');
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(held).toHaveLength(1));
    expect(cancel).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Escape}');
    await user.click(cancel);
    expect(screen.getByRole('alertdialog')).toBe(dialog);
    held[0]!(503, busy);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(busy.error.message);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(calls('DELETE')).toHaveLength(1);
  });

  test('a deleted report is dropped from what was read of it, so its address says it is gone at once', async () => {
    mockApi({ ...base, 'DELETE /api/reports/rp1': { status: 204 } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(reportKey('rp1'), { report: { id: 'rp1' } });
    client.setQueryData(reportRunKey('rp1', 1), { kind: 'list' });
    client.setQueryData(reportKey('rp2'), { report: { id: 'rp2' } });
    renderApp(<App />, '/apps/app1/build', client);
    const user = userEvent.setup();
    const dialog = await openDelete(user, reports, 'Delete Old tractors');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(client.getQueryCache().findAll({ queryKey: reportKey('rp1') })).toEqual([]);
    expect(client.getQueryCache().findAll({ queryKey: ['report-run', 'rp1'] })).toEqual([]);
    expect(client.getQueryData(reportKey('rp2'))).toEqual({ report: { id: 'rp2' } });
  });
});

describe('a list that cannot be read', () => {
  test('is said, with Try again, which reads it again', async () => {
    mockApi({ ...base, 'GET /api/apps/app1/forms': { status: 500, body: { error: { code: 'internal', message: 'Something went wrong. Try again.' } } } });
    renderApp(<App />, '/apps/app1/build');
    const box = within(await forms());
    expect(await box.findByText('Something went wrong. Try again.')).toBeInTheDocument();
    mockApi(base);
    await userEvent.setup().click(box.getByRole('button', { name: 'Try again' }));
    expect(await box.findByRole('link', { name: 'Edit Quick entry' })).toBeInTheDocument();
    expect(box.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});
