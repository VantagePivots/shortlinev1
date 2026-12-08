import { fireEvent, screen, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { App } from '../App';
import { NO_RECORDS_RULED } from './RecordGrid';
import { TablePage } from './TablePage';
import { appFormsKey } from '../forms/api';
import { mockApi, mockApiHolding, owner, renderApp } from '../test-utils';
import { fileCountsKey } from '../files/api';
import { job, jobs, record, table, YEAR_ID } from './fixtures';
import { recordsKey, tableKey, tablesKey } from './useRecords';

const base = {
  'GET /api/me': { body: owner },
  'GET /api/tables/t1': { body: table },
  'GET /api/tables/t1/records': { body: { items: [record(1)], nextCursor: null } },
  'GET /api/tables/t1/forms': { body: [{ id: 'default', tableId: 't1', name: 'All fields' }] },
};

function calls(method: string) {
  return fetchMock.mock.calls.filter((c) => c[1]?.method === method);
}

test('a table that is not there says so and links back to the app list', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<App />, '/tables/t1');
  expect(await screen.findByText("This table doesn't exist or you don't have access to it.")).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/apps');
});

test('the table page shows its name, fields and the main actions', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t1');
  expect(await screen.findByRole('heading', { name: /Tractors/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Add field' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'New record' })).toBeInTheDocument();
  expect(await screen.findByLabelText('Name for record 1')).toHaveValue('Tractor 1');
});

test('New record opens the record page in new mode', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t1');
  await userEvent.setup().click(await screen.findByRole('button', { name: 'New record' }));
  expect(await screen.findByRole('button', { name: 'Save' })).toBeInTheDocument();
  expect(screen.getByLabelText('Year')).toBeInTheDocument();
});

test('the table name is the button that opens rename, and renaming sends the new name', async () => {
  mockApi({ ...base, 'PATCH /api/tables/t1': { body: { ...table, name: 'Machines' } } });
  renderApp(<App />, '/tables/t1');
  const user = userEvent.setup();
  expect(screen.queryByRole('button', { name: 'Rename table' })).not.toBeInTheDocument();
  await user.click(await screen.findByRole('button', { name: 'Rename table Tractors' }));
  const name = screen.getByLabelText('Table name');
  await user.clear(name);
  await user.type(name, 'Machines');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1));
  expect(JSON.parse(String(calls('PATCH')[0]?.[1]?.body))).toEqual({ name: 'Machines' });
});

test('deleting a field asks first', async () => {
  mockApi({ ...base, 'DELETE /api/fields/f_year': { status: 204 } });
  renderApp(<App />, '/tables/t1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Field options for Year' }));
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  const dialog = screen.getByRole('alertdialog');
  expect(dialog).toHaveTextContent("Delete \"Year\"? This can't be undone.");
  expect(calls('DELETE')).toHaveLength(0);
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(calls('DELETE')).toHaveLength(0);

  await user.click(screen.getByRole('button', { name: 'Field options for Year' }));
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(calls('DELETE')).toHaveLength(1));
  expect(String(calls('DELETE')[0]?.[0])).toBe(`/api/fields/${YEAR_ID}`);
});

test('the Required toggle is offered for a number field but not for a checkbox', async () => {
  const withCheckbox = { ...table, fields: [...table.fields, { id: 'f_done', tableId: 't1', name: 'Done', type: 'checkbox' as const, required: false, position: 2, options: null }] };
  mockApi({ ...base, 'GET /api/tables/t1': { body: withCheckbox } });
  renderApp(<App />, '/tables/t1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Field options for Year' }));
  expect(screen.getByRole('button', { name: 'Required' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Close' }));
  await user.click(screen.getByRole('button', { name: 'Field options for Done' }));
  expect(screen.queryByRole('button', { name: 'Required' })).not.toBeInTheDocument();
});

const quick = { id: 'fm1', tableId: 't1', name: 'Quick entry' };
const withQuick = { ...base, 'GET /api/tables/t1/forms': { body: [{ id: 'default', tableId: 't1', name: 'All fields' }, quick] } };
const openDelete = async (user: ReturnType<typeof userEvent.setup>) => {
  const forms = await screen.findByRole('region', { name: 'Forms' });
  await user.click(await within(forms).findByRole('button', { name: 'Delete Quick entry' }));
  return screen.getByRole('alertdialog');
};

test('a table with only the default form still shows it, with Fill in and New form', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t1');
  const forms = await screen.findByRole('region', { name: 'Forms' });
  expect(await within(forms).findByText('All fields')).toBeInTheDocument();
  expect(within(forms).getByRole('link', { name: 'Fill in All fields' })).toHaveTextContent('Fill in');
  expect(within(forms).getByRole('link', { name: 'New form' })).toBeInTheDocument();
  expect(forms.compareDocumentPosition(screen.getByRole('button', { name: 'Delete table' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('the Forms links are named for assistive technology with the visible text inside the name', async () => {
  mockApi(withQuick);
  renderApp(<App />, '/tables/t1');
  const forms = await screen.findByRole('region', { name: 'Forms' });
  for (const [role, visible, name] of [['link', 'Fill in', 'Fill in Quick entry'], ['link', 'Edit', 'Edit Quick entry'], ['button', 'Delete', 'Delete Quick entry']] as const) {
    const control = await within(forms).findByRole(role, { name });
    expect(control).toHaveTextContent(new RegExp(`^${visible}$`));
    expect(name).toContain(visible);
  }
});

test('the forms list shows Loading forms... until it answers, and the table below it already works', async () => {
  const gate = { release: () => {} };
  fetchMock.mockResponse(async (req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/api/tables/t1/forms') {
      await new Promise<void>((resolve) => { gate.release = resolve; });
      return JSON.stringify([{ id: 'default', tableId: 't1', name: 'All fields' }]);
    }
    const hit = (base as Record<string, { body: unknown } | undefined>)[`${req.method} ${path}`];
    return hit ? JSON.stringify(hit.body) : { status: 404, body: '{}' };
  });
  renderApp(<App />, '/tables/t1');
  const forms = await screen.findByRole('region', { name: 'Forms' });
  expect(within(forms).getByText('Loading forms...')).toBeInTheDocument();
  expect(await screen.findByLabelText('Name for record 1')).toHaveValue('Tractor 1');
  gate.release();
  expect(await within(forms).findByRole('link', { name: 'Fill in All fields' })).toBeInTheDocument();
  expect(within(forms).queryByText('Loading forms...')).not.toBeInTheDocument();
});

test('a list that cannot be loaded says so and Try again asks for it again', async () => {
  mockApi({ ...base, 'GET /api/tables/t1/forms': { status: 500, body: { error: { code: 'internal', message: 'Something went wrong. Try again.' } } } });
  renderApp(<App />, '/tables/t1');
  const forms = await screen.findByRole('region', { name: 'Forms' });
  expect(await within(forms).findByText('Something went wrong. Try again.')).toBeInTheDocument();
  expect(within(forms).getByRole('link', { name: 'New form' })).toBeInTheDocument();
  mockApi(base);
  await userEvent.setup().click(within(forms).getByRole('button', { name: 'Try again' }));
  expect(await within(forms).findByRole('link', { name: 'Fill in All fields' })).toBeInTheDocument();
  expect(within(forms).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
});

test('the forms list\'s Try again stays on screen, held with focus on it, while the list is asked for again; once it comes focus goes to the heading', async () => {
  mockApi({ ...base, 'GET /api/tables/t1/forms': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<App />, '/tables/t1');
  const user = userEvent.setup();
  const forms = await screen.findByRole('region', { name: 'Forms' });
  const retry = await within(forms).findByRole('button', { name: 'Try again' });
  const gate = mockApiHolding(base, 'GET /api/tables/t1/forms');
  await user.click(retry);
  await vi.waitFor(() => expect(fetchMock.mock.calls.filter((c) => String(c[0]) === '/api/tables/t1/forms')).toHaveLength(2));
  expect(retry).toBeInTheDocument();
  expect(retry).toHaveAttribute('aria-disabled', 'true');
  expect(retry).toHaveFocus();
  expect(within(forms).getByRole('alert')).toHaveTextContent('Someone else is changing this app. Try again.');
  expect(within(forms).getByRole('status')).toHaveTextContent('Loading forms...');
  await user.keyboard('{Enter}');
  expect(fetchMock.mock.calls.filter((c) => String(c[0]) === '/api/tables/t1/forms')).toHaveLength(2);
  gate.release();
  expect(await within(forms).findByRole('link', { name: 'Fill in All fields' })).toBeInTheDocument();
  await vi.waitFor(() => expect(within(forms).getByRole('heading', { name: 'Forms' })).toHaveFocus());
  expect(within(forms).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
});

test('a delete the server refuses shows its message in the dialog, which stays open and offers Delete again', async () => {
  mockApi({ ...withQuick, 'DELETE /api/forms/fm1': { status: 403, body: { error: { code: 'forbidden', message: 'You may not delete forms here.' } } } });
  renderApp(<App />, '/tables/t1');
  const user = userEvent.setup();
  const dialog = await openDelete(user);
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('You may not delete forms here.');
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Delete' })).toBeEnabled();
  expect(calls('DELETE')).toHaveLength(1);
  expect(within(screen.getByRole('region', { name: 'Forms' })).getByRole('link', { name: 'Fill in Quick entry' })).toBeInTheDocument();
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(calls('DELETE')).toHaveLength(2));
});

test('a delete that was busy shows the message and can be sent again', async () => {
  mockApi({ ...withQuick, 'DELETE /api/forms/fm1': { status: 503, body: { error: { code: 'busy', message: 'The server is busy. Try again.' } } } });
  renderApp(<App />, '/tables/t1');
  const user = userEvent.setup();
  const dialog = await openDelete(user);
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('The server is busy. Try again.');
  expect(within(dialog).getByRole('button', { name: 'Delete' })).toBeEnabled();
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(calls('DELETE')).toHaveLength(2));
});

test('after a delete the form leaves both lists, the dialog closes and focus goes to the Forms heading', async () => {
  const appForms = [{ ...quick, tableName: 'Tractors' }];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockApi({ ...withQuick, 'GET /api/apps/app1/forms': { body: appForms }, 'DELETE /api/forms/fm1': { status: 204 } });
  client.setQueryData(appFormsKey('app1'), appForms);
  renderApp(<App />, '/tables/t1', client);
  const user = userEvent.setup();
  const dialog = await openDelete(user);
  mockApi({ ...base, 'GET /api/apps/app1/forms': { body: [] }, 'DELETE /api/forms/fm1': { status: 204 } });
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  const forms = screen.getByRole('region', { name: 'Forms' });
  expect(within(forms).queryByRole('link', { name: 'Fill in Quick entry' })).not.toBeInTheDocument();
  expect(within(forms).getByRole('link', { name: 'Fill in All fields' })).toBeInTheDocument();
  await vi.waitFor(() => expect(within(forms).getByRole('heading', { name: 'Forms' })).toHaveFocus());
  expect(client.getQueryState(appFormsKey('app1'))?.isInvalidated).toBe(true);
});

test('a second press of Delete while the delete is out sends nothing more', async () => {
  const gate = { release: () => {} };
  fetchMock.mockResponse(async (req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'DELETE') {
      await new Promise<void>((resolve) => { gate.release = resolve; });
      return { status: 204 };
    }
    const hit = (withQuick as Record<string, { body: unknown } | undefined>)[`${req.method} ${path}`];
    return hit ? JSON.stringify(hit.body) : { status: 404, body: '{}' };
  });
  renderApp(<App />, '/tables/t1');
  const user = userEvent.setup();
  const dialog = await openDelete(user);
  const confirm = within(dialog).getByRole('button', { name: 'Delete' });
  await user.click(confirm);
  await user.click(confirm);
  expect(calls('DELETE')).toHaveLength(1);
  expect(confirm).toHaveAttribute('aria-disabled', 'true');
  gate.release();
  await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(calls('DELETE')).toHaveLength(1);
});

test('a form someone else already deleted counts as deleted: the list is refreshed and the dialog closes', async () => {
  mockApi({ ...withQuick, 'DELETE /api/forms/fm1': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<App />, '/tables/t1');
  const user = userEvent.setup();
  const dialog = await openDelete(user);
  mockApi({ ...base, 'DELETE /api/forms/fm1': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(screen.queryByText('Not found')).not.toBeInTheDocument();
  expect(within(screen.getByRole('region', { name: 'Forms' })).queryByRole('link', { name: 'Fill in Quick entry' })).not.toBeInTheDocument();
});

test('Cancel closes the delete question, sends nothing and returns focus to the Delete button', async () => {
  mockApi(withQuick);
  renderApp(<App />, '/tables/t1');
  const user = userEvent.setup();
  const dialog = await openDelete(user);
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(calls('DELETE')).toHaveLength(0);
  expect(screen.getByRole('button', { name: 'Delete Quick entry' })).toHaveFocus();
});

test('the Forms section lists the default form and custom forms with Fill in, Edit and Delete', async () => {
  mockApi({ ...withQuick, 'DELETE /api/forms/fm1': { status: 204 } });
  renderApp(<App />, '/tables/t1');
  const user = userEvent.setup();
  const forms = await screen.findByRole('region', { name: 'Forms' });
  expect(await within(forms).findByRole('link', { name: 'Fill in All fields' })).toHaveAttribute('href', '/tables/t1/records/new');
  expect(within(forms).queryByRole('link', { name: 'Edit All fields' })).not.toBeInTheDocument();
  expect(within(forms).queryByRole('button', { name: 'Delete All fields' })).not.toBeInTheDocument();
  expect(within(forms).getByRole('link', { name: 'Fill in Quick entry' })).toHaveAttribute('href', '/forms/fm1');
  expect(within(forms).getByRole('link', { name: 'Edit Quick entry' })).toHaveAttribute('href', '/forms/fm1/edit');
  expect(within(forms).getByRole('link', { name: 'New form' })).toHaveAttribute('href', '/tables/t1/forms/new');
  await user.click(within(forms).getByRole('button', { name: 'Delete Quick entry' }));
  const dialog = screen.getByRole('alertdialog');
  expect(dialog).toHaveTextContent('Delete "Quick entry"? This can\'t be undone.');
  expect(calls('DELETE')).toHaveLength(0);
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(calls('DELETE')).toHaveLength(1));
  expect(String(calls('DELETE')[0]?.[0])).toBe('/api/forms/fm1');
});

describe('form caches follow changes to the table\'s design', () => {
  const FORM_KEYS = ['["app-forms","app1"]', '["forms","t1"]', '["form"]'];
  /** How many times each form cache was invalidated, in FORM_KEYS order. */
  function formRefreshes(client: QueryClient) {
    const spy = vi.spyOn(client, 'invalidateQueries');
    return () => FORM_KEYS.map((key) => spy.mock.calls.filter(([filters]) => JSON.stringify(filters?.queryKey) === key).length);
  }

  test('renaming the table refreshes the app\'s and the table\'s forms and every form', async () => {
    mockApi({ ...base, 'PATCH /api/tables/t1': { body: { ...table, name: 'Machines' } } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const refreshes = formRefreshes(client);
    renderApp(<App />, '/tables/t1', client);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Rename table Tractors' }));
    await user.clear(screen.getByLabelText('Table name'));
    await user.type(screen.getByLabelText('Table name'), 'Machines');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(refreshes()).toEqual([1, 1, 1]));
  });

  test('adding, changing and deleting a field each refresh them', async () => {
    const added = { id: 'f9', tableId: 't1', name: 'Colour', type: 'text', required: false, position: 2, options: null, config: null };
    mockApi({ ...base, 'GET /api/apps/app1/tables': { body: [table] }, 'POST /api/tables/t1/fields': { status: 201, body: added },
      'PATCH /api/fields/f_year': { body: { ...table.fields[1], required: true } }, 'DELETE /api/fields/f_year': { status: 204 } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const refreshes = formRefreshes(client);
    renderApp(<App />, '/tables/t1', client);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add field' }));
    await user.type(screen.getByLabelText('Field name'), 'Colour');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(refreshes()).toEqual([1, 1, 1]));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Field options for Year' }));
    await user.click(screen.getByRole('button', { name: 'Required' }));
    await vi.waitFor(() => expect(refreshes()).toEqual([2, 2, 2]));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Field options for Year' }));
    await user.click(screen.getByRole('button', { name: 'Delete field' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(refreshes()).toEqual([3, 3, 3]));
  });

  test('deleting the table takes its form cards off the app page as it opens', async () => {
    mockApi({ ...base, 'DELETE /api/tables/t1': { status: 204 }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] },
      'GET /api/account/members': { body: [] }, 'GET /api/apps/app1/tables': { body: [] }, 'GET /api/apps/app1/forms': { body: [] } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // Everything the app page shows is already cached, so it draws at once from what the cache holds.
    client.setQueryData(['apps'], [{ id: 'app1', name: 'Shop' }]);
    client.setQueryData(appFormsKey('app1'), [{ id: 'fm1', tableId: 't1', name: 'Quick entry', tableName: 'Tractors' }]);
    renderApp(<App />, '/tables/t1', client);
    const user = userEvent.setup();
    await screen.findByRole('button', { name: 'Rename table Tractors' });
    await user.click(screen.getByRole('button', { name: 'Delete table' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await screen.findByRole('button', { name: 'Rename app Shop' });
    expect(screen.queryByRole('link', { name: 'Fill in Quick entry' })).not.toBeInTheDocument();
  });
});

const jobsPage = {
  'GET /api/me': { body: owner }, 'GET /api/tables/t8': { body: jobs }, 'GET /api/tables/t8/records': { body: { items: [job(1)], nextCursor: null } },
  'GET /api/tables/t8/forms': { body: [{ id: 'default', tableId: 't8', name: 'All fields' }] },
};

test('deleting a table that holds files says how many attached files go with it', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t8': { body: jobs }, 'GET /api/tables/t8/records': { body: { items: [job(1)], nextCursor: null } },
    'GET /api/tables/t8/forms': { body: [{ id: 'default', tableId: 't8', name: 'All fields' }] },
    'GET /api/tables/t8/files/count': { body: { total: 14, byField: { f_photos: 14 } } }, 'DELETE /api/tables/t8': { status: 204 } });
  renderApp(<App />, '/tables/t8');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete table' }));
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog).toHaveTextContent('Delete "Jobs" and 14 attached files? This can\'t be undone.');
  expect(calls('DELETE')).toHaveLength(0);
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(calls('DELETE')).toHaveLength(1));
});

test('a table with no attachment field is asked about as before, without counting', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete table' }));
  expect(screen.getByRole('alertdialog')).toHaveTextContent('Delete "Tractors"? This can\'t be undone.');
  expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/files/count'))).toBe(false);
});

test('while a table\'s files are counted only Cancel is offered, Cancel puts focus back on Delete table, and a count that fails still warns', async () => {
  let answer: (status: number, body: unknown) => void = () => undefined;
  fetchMock.mockResponse((req) => {
    const path = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    if (path === 'GET /api/tables/t8/files/count') return new Promise((resolve) => { answer = (status, body) => resolve({ status, body: JSON.stringify(body) }); });
    const hit = (jobsPage as Record<string, { body: unknown }>)[path];
    return Promise.resolve(hit ? { status: 200, body: JSON.stringify(hit.body) } : { status: 404, body: '{}' });
  });
  renderApp(<App />, '/tables/t8');
  const user = userEvent.setup();
  const button = await screen.findByRole('button', { name: 'Delete table' });
  await user.click(button);
  const counting = await screen.findByRole('dialog', { name: 'Delete Jobs' });
  expect(counting).toHaveTextContent('Counting attached files...');
  expect(within(counting).getAllByRole('button').map((b) => b.textContent)).toEqual(['Cancel']);
  await user.click(within(counting).getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog', { name: 'Delete Jobs' })).not.toBeInTheDocument();
  expect(button).toHaveFocus();
  answer(200, { total: 3, byField: { f_photos: 3 } });
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

  await user.click(button);
  await screen.findByRole('dialog', { name: 'Delete Jobs' });
  answer(503, { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } });
  const question = await screen.findByRole('alertdialog');
  expect(question).toHaveTextContent('Delete "Jobs" and its attached files? This can\'t be undone.');
  await user.click(within(question).getByRole('button', { name: 'Cancel' }));
  expect(button).toHaveFocus();
  expect(calls('DELETE')).toHaveLength(0);
});

test('after a table that held files is deleted, neither its records nor a count of its files is kept', async () => {
  mockApi({ ...jobsPage, 'GET /api/tables/t8/files/count': { body: { total: 1, byField: { f_photos: 1 } } }, 'DELETE /api/tables/t8': { status: 204 },
    'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/account/members': { body: [] }, 'GET /api/apps/app1/tables': { body: [] },
    'GET /api/apps/app1/forms': { body: [] } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderApp(<App />, '/tables/t8', client);
  const user = userEvent.setup();
  await screen.findByLabelText('Title for record 1');
  expect(client.getQueryCache().findAll({ queryKey: recordsKey('t8') })).not.toEqual([]);
  await user.click(screen.getByRole('button', { name: 'Delete table' }));
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  await screen.findByRole('button', { name: 'Rename app Shop' });
  expect(client.getQueryCache().findAll({ queryKey: fileCountsKey('t8') })).toEqual([]);
  // Dropped as the table's page goes, which may finish just after the app page is drawn.
  await vi.waitFor(() => expect(client.getQueryCache().findAll({ queryKey: recordsKey('t8') })).toEqual([]));
});

test('a deleted table and its records are dropped only once its page has gone, so the page never reads them again', async () => {
  mockApi({ ...jobsPage, 'GET /api/tables/t8/files/count': { body: { total: 1, byField: { f_photos: 1 } } }, 'DELETE /api/tables/t8': { status: 204 },
    'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/account/members': { body: [] }, 'GET /api/apps/app1/tables': { body: [] },
    'GET /api/apps/app1/forms': { body: [] } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Whether the grid was still on screen when its records were dropped: a grid drawn again then would ask for them again.
  const shownWhenDropped: boolean[] = [];
  const stop = client.getQueryCache().subscribe((event) => {
    if (event.type === 'removed' && event.query.queryKey[0] === recordsKey('t8')[0] && event.query.queryKey[1] === 't8') {
      shownWhenDropped.push(screen.queryByLabelText('Title for record 1') !== null);
    }
  });
  try {
    renderApp(<App />, '/tables/t8', client);
    const user = userEvent.setup();
    await screen.findByLabelText('Title for record 1');
    await user.click(screen.getByRole('button', { name: 'Delete table' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await screen.findByRole('button', { name: 'Rename app Shop' });
    await vi.waitFor(() => expect(shownWhenDropped).not.toEqual([]));
    expect(shownWhenDropped).toEqual(shownWhenDropped.map(() => false));
    const reads = (path: string) => calls('GET').filter((c) => new URL(String(c[0]), 'http://localhost').pathname === path);
    expect([reads('/api/tables/t8').length, reads('/api/tables/t8/records').length]).toEqual([1, 1]);
    expect(client.getQueryCache().findAll({ queryKey: tableKey('t8') })).toEqual([]);
  } finally {
    stop();
  }
});

test('a count of the table\'s files already in hand is not shown: the question waits for a new one', async () => {
  let answer: (status: number, body: unknown) => void = () => undefined;
  let asked = 0;
  fetchMock.mockResponse((req) => {
    const path = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    if (path === 'GET /api/tables/t8/files/count') {
      asked += 1;
      return new Promise((resolve) => { answer = (status, body) => resolve({ status, body: JSON.stringify(body) }); });
    }
    const hit = (jobsPage as Record<string, { body: unknown }>)[path];
    return Promise.resolve(hit ? { status: 200, body: JSON.stringify(hit.body) } : { status: 404, body: '{}' });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderApp(<App />, '/tables/t8', client);
  const user = userEvent.setup();
  const button = await screen.findByRole('button', { name: 'Delete table' });
  client.setQueryData(fileCountsKey('t8'), { total: 2, byField: { f_photos: 2 } });
  await user.click(button);
  expect(await screen.findByRole('dialog', { name: 'Delete Jobs' })).toHaveTextContent('Counting attached files...');
  expect(screen.queryByText(/2 attached files/)).not.toBeInTheDocument();
  await vi.waitFor(() => expect(asked).toBe(1));
  answer(200, { total: 5, byField: { f_photos: 5 } });
  expect(await screen.findByRole('alertdialog')).toHaveTextContent('Delete "Jobs" and 5 attached files? This can\'t be undone.');
});

describe('reports on the table page follow changes to the table', () => {
  const REPORT_KEYS = ['["app-reports","app1"]', '["reports","t1"]', '["report"]', '["report-run"]'];
  function reportRefreshes(client: QueryClient) {
    const spy = vi.spyOn(client, 'invalidateQueries');
    return () => REPORT_KEYS.map((key) => spy.mock.calls.filter(([filters]) => JSON.stringify(filters?.queryKey) === key).length);
  }
  const withReports = { ...base, 'GET /api/tables/t1/reports': { body: [{ id: 'rp1', tableId: 't1', name: 'Old tractors', kind: 'list', columns: ['f_year'], uses: [] }] } };

  test('the Reports section comes after Forms and before Delete table', async () => {
    mockApi(withReports);
    renderApp(<App />, '/tables/t1');
    const reports = await screen.findByRole('region', { name: 'Reports' });
    expect(await within(reports).findByRole('link', { name: 'Open Old tractors' })).toHaveAttribute('href', '/reports/rp1');
    const forms = screen.getByRole('region', { name: 'Forms' });
    expect(forms.compareDocumentPosition(reports) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(reports.compareDocumentPosition(screen.getByRole('button', { name: 'Delete table' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('renaming the table refreshes every report list and view', async () => {
    mockApi({ ...withReports, 'PATCH /api/tables/t1': { body: { ...table, name: 'Machines' } } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const refreshes = reportRefreshes(client);
    renderApp(<App />, '/tables/t1', client);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Rename table Tractors' }));
    await user.clear(screen.getByLabelText('Table name'));
    await user.type(screen.getByLabelText('Table name'), 'Machines');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(refreshes()).toEqual([1, 1, 1, 1]));
  });

  test('deleting the table takes its report cards off the app page as it opens', async () => {
    mockApi({ ...withReports, 'DELETE /api/tables/t1': { status: 204 }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] },
      'GET /api/account/members': { body: [] }, 'GET /api/apps/app1/tables': { body: [] }, 'GET /api/apps/app1/forms': { body: [] },
      'GET /api/apps/app1/reports': { body: [] } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['apps'], [{ id: 'app1', name: 'Shop' }]);
    client.setQueryData(['app-reports', 'app1'], [{ id: 'rp1', tableId: 't1', name: 'Old tractors', kind: 'list', columns: ['f_year'], uses: [], tableName: 'Tractors' }]);
    const refreshes = reportRefreshes(client);
    renderApp(<App />, '/tables/t1', client);
    const user = userEvent.setup();
    await screen.findByRole('button', { name: 'Rename table Tractors' });
    await user.click(screen.getByRole('button', { name: 'Delete table' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await screen.findByRole('button', { name: 'Rename app Shop' });
    expect(screen.queryByRole('link', { name: 'Open Old tractors' })).not.toBeInTheDocument();
    expect(refreshes()).toEqual([1, 1, 1, 1]);
  });
});

describe('a person who holds a role', () => {
  const CREW = { design: false, add: false, change: true, delete: false, export: true, readOnly: [YEAR_ID] };
  const crewBase = { ...base, 'GET /api/tables/t1': { body: { ...table, access: CREW } },
    'GET /api/tables/t1/reports': { body: [{ id: 'rep1', tableId: 't1', name: 'By year', kind: 'list', columns: [YEAR_ID], uses: [] }] } };

  test('a role holder sees the records and none of the design controls; a cell is an editor only where the role lets it change', async () => {
    mockApi(crewBase);
    renderApp(<App />, '/tables/t1');
    expect(await screen.findByRole('heading', { level: 1, name: 'Tractors' })).toBeInTheDocument();
    expect(await screen.findByLabelText('Name for record 1')).toHaveValue('Tractor 1');
    // Year is read-only for the role: its value is text, as a calculated field's is.
    expect(screen.queryByLabelText('Year for record 1')).toBeNull();
    expect(screen.getByRole('cell', { name: '2001' })).toBeInTheDocument();
    for (const name of ['Rename table Tractors', 'Add field', 'New record', 'Delete table', 'Field options for Name', 'Field options for Year']) {
      expect([name, screen.queryByRole('button', { name })]).toEqual([name, null]);
    }
    // Reports are there to use, not to change.
    const reports = await screen.findByRole('region', { name: 'Reports' });
    expect(await within(reports).findByRole('link', { name: 'Open By year' })).toBeInTheDocument();
    for (const name of ['Edit By year', 'New report']) expect(within(reports).queryByRole('link', { name })).toBeNull();
    expect(within(reports).queryByRole('button', { name: 'Delete By year' })).toBeNull();
    // With neither the right to add nor to design, no form has anything to offer: the Forms section is not drawn.
    expect(screen.queryByRole('region', { name: 'Forms' })).toBeNull();
    // No toolbar is left behind with nothing in it.
    expect(document.querySelector('.toolbar')).toBeNull();
  });

  test('with every right but design, records are added and changed and the table is not', async () => {
    mockApi({ ...base, 'GET /api/tables/t1': { body: { ...table, access: { ...CREW, add: true, delete: true, readOnly: [] } } } });
    renderApp(<App />, '/tables/t1');
    expect(await screen.findByRole('button', { name: 'New record' })).toBeInTheDocument();
    expect(await screen.findByLabelText('Year for record 1')).toHaveValue('2001');
    expect(screen.queryByRole('button', { name: 'Add field' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Forms' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Import records' })).toHaveAttribute('href', '/tables/t1/import');
  });

  test('an empty table tells a role holder what is there, not to use controls he does not have', async () => {
    mockApi({ ...crewBase, 'GET /api/tables/t1/records': { body: { items: [], nextCursor: null } } });
    const first = renderApp(<App />, '/tables/t1');
    expect(await screen.findByText('No records.')).toBeInTheDocument();
    expect(screen.queryByText(/Use New record/)).toBeNull();
    first.unmount();
    mockApi({ ...crewBase, 'GET /api/tables/t1': { body: { ...table, fields: [], access: CREW } } });
    renderApp(<App />, '/tables/t1');
    expect(await screen.findByText('This table has no fields yet.')).toBeInTheDocument();
    expect(screen.queryByText(/Use Add field/)).toBeNull();
  });

  test('a role holder who may add is told to use New record, without calling his the first record', async () => {
    mockApi({ ...base, 'GET /api/tables/t1': { body: { ...table, access: { ...CREW, add: true } } }, 'GET /api/tables/t1/records': { body: { items: [], nextCursor: null } } });
    renderApp(<App />, '/tables/t1');
    expect(await screen.findByText('No records yet. Use New record to add one.')).toBeInTheDocument();
    expect(screen.queryByText(/the first one/)).toBeNull();
  });

  test('only Fill in is offered to someone who may not design', async () => {
    mockApi({ ...withQuick, 'GET /api/tables/t1': { body: { ...table, access: { ...CREW, add: true } } } });
    renderApp(<App />, '/tables/t1');
    const forms = await screen.findByRole('region', { name: 'Forms' });
    expect(await within(forms).findByRole('link', { name: 'Fill in Quick entry' })).toHaveAttribute('href', '/forms/fm1');
    expect(within(forms).getByRole('link', { name: 'Fill in All fields' })).toHaveAttribute('href', '/tables/t1/records/new');
    expect([within(forms).queryByRole('link', { name: 'Edit Quick entry' }), within(forms).queryByRole('button', { name: 'Delete Quick entry' }),
      within(forms).queryByRole('link', { name: 'New form' })]).toEqual([null, null, null]);
  });

  test('Fill in is offered only with the right to add: without it, and without design, the forms are not offered at all', async () => {
    mockApi({ ...withQuick, 'GET /api/tables/t1': { body: { ...table, access: CREW } } });
    renderApp(<App />, '/tables/t1');
    expect(await screen.findByLabelText('Name for record 1')).toHaveValue('Tractor 1');
    expect(screen.queryByRole('region', { name: 'Forms' })).toBeNull();
    expect([screen.queryByRole('link', { name: 'Fill in Quick entry' }), screen.queryByRole('link', { name: 'Fill in All fields' })]).toEqual([null, null]);
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).not.toContain('/api/tables/t1/forms');
  });

  test('a designer is still told how to make the first record and the first field', async () => {
    mockApi({ ...base, 'GET /api/tables/t1/records': { body: { items: [], nextCursor: null } } });
    const first = renderApp(<App />, '/tables/t1');
    expect(await screen.findByText('No records yet. Use New record to add the first one.')).toBeInTheDocument();
    first.unmount();
    mockApi({ ...base, 'GET /api/tables/t1': { body: { ...table, fields: [] } } });
    renderApp(<App />, '/tables/t1');
    expect(await screen.findByText('This table has no fields yet. Use Add field to make the first one.')).toBeInTheDocument();
  });

  test('under a record rule an empty table says no records are there to be seen, whatever the person may do', async () => {
    const empty = { 'GET /api/tables/t1/records': { body: { items: [], nextCursor: null } } };
    for (const access of [{ ...CREW, ruled: true }, { ...CREW, add: true, ruled: true }, { ...CREW, add: true, delete: true, ruled: true }]) {
      mockApi({ ...base, ...empty, 'GET /api/tables/t1': { body: { ...table, access } } });
      const page = renderApp(<App />, '/tables/t1');
      expect(await screen.findByText(NO_RECORDS_RULED)).toBeInTheDocument();
      expect(NO_RECORDS_RULED).toBe('No records you can see.');
      expect(screen.queryByText(/^No records(\.| yet)/)).toBeNull();
      page.unmount();
    }
    // Without a rule, or with ruled false, the sentence is as it was.
    mockApi({ ...base, ...empty, 'GET /api/tables/t1': { body: { ...table, access: { ...CREW, ruled: false } } } });
    renderApp(<App />, '/tables/t1');
    expect(await screen.findByText('No records.')).toBeInTheDocument();
  });
});

test('a table deleted while the page moved on to a table of another app drops the deleted table and its app\'s list, and goes to its app', async () => {
  const other = { ...jobs, appId: 'app2' };
  const gate = mockApiHolding({ ...base, 'GET /api/tables/t8': { body: other }, 'GET /api/tables/t8/records': { body: { items: [job(1)], nextCursor: null } },
    'GET /api/tables/t8/forms': { body: [] }, 'DELETE /api/tables/t1': { status: 204 } }, 'DELETE /api/tables/t1');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(tablesKey('app1'), [table]);
  client.setQueryData(tablesKey('app2'), [other]);
  function Moves() {
    const navigate = useNavigate();
    return <button type="button" onClick={() => navigate('/tables/t8')}>Go to Jobs</button>;
  }
  function AppShown() {
    const { appId } = useParams();
    return <h1>{`App ${appId}`}</h1>;
  }
  renderApp(
    <Routes>
      <Route path="/tables/:tableId" element={<><Moves /><TablePage /></>} />
      <Route path="/apps/:appId" element={<AppShown />} />
    </Routes>, '/tables/t1', client);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete table' }));
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  fireEvent.click(screen.getByRole('button', { name: 'Go to Jobs' }));
  await screen.findByRole('button', { name: 'Rename table Jobs' });
  gate.release();
  // The deleted table's app, not the one the page had moved on to.
  await screen.findByRole('heading', { name: 'App app1' });
  // The deleted table is dropped as the page that showed it goes, which may be a moment after the app's page is drawn.
  await vi.waitFor(() => expect(client.getQueryData(tableKey('t1'))).toBeUndefined());
  expect([client.getQueryState(tablesKey('app1'))?.isInvalidated, client.getQueryState(tablesKey('app2'))?.isInvalidated]).toEqual([true, false]);
  expect(client.getQueryData(tableKey('t8'))).toEqual(other);
});

test('the grid\'s Reload after a refusal seen twice reads the person\'s rights again: a field they may no longer change is drawn as its value', async () => {
  const crew = { design: false, add: false, change: true, delete: false, export: true, readOnly: [] };
  const refused = { status: 403, body: { error: { code: 'forbidden', message: "Your role can't change records in this table." } } };
  mockApi({ ...base, 'GET /api/tables/t1': { body: { ...table, access: crew } }, 'GET /api/tables/t1/forms': { body: [] }, 'PATCH /api/tables/t1/records/r1': refused });
  const user = userEvent.setup();
  renderApp(<App />, '/tables/t1');
  const year = await screen.findByLabelText('Year for record 1');
  await user.clear(year);
  await user.type(year, '1999{Enter}');
  await user.click(await screen.findByRole('button', { name: 'Try saving again' }));
  const alert = await screen.findByText(/Reload shows the saved value of Year/);
  mockApi({ ...base, 'GET /api/tables/t1': { body: { ...table, access: { ...crew, change: false } } }, 'GET /api/tables/t1/forms': { body: [] } });
  await user.click(within(alert.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(screen.queryByRole('textbox', { name: 'Year for record 1' })).not.toBeInTheDocument());
});
