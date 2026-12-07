import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigate } from 'react-router-dom';
import { App } from '../App';
import { mockApi, owner, renderApp } from '../test-utils';
import { SAVED_HOME } from './AppPage';

const tables = [{ id: 't1', appId: 'app1', name: 'Tractors', labelFieldId: null, fields: [] }];
const base = {
  'GET /api/me': { body: owner },
  'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] },
  'GET /api/account/members': { body: [] },
  'GET /api/apps/app1/tables': { body: tables },
  'GET /api/apps/app1/forms': { body: [] },
};

test('the app page lists its tables as cards', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1');
  const title = await screen.findByRole('button', { name: 'Rename app Shop' });
  expect(title).toHaveTextContent('Shop');
  expect(title.closest('h1')).toBe(screen.getByRole('heading', { level: 1 }));
  expect(await screen.findByRole('link', { name: 'Tractors' })).toHaveAttribute('href', '/tables/t1');
});

test('New table creates a table and shows its card', async () => {
  mockApi({ ...base, 'POST /api/apps/app1/tables': { status: 201, body: { id: 't2', appId: 'app1', name: 'Barns', labelFieldId: null, fields: [] } } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'New table' }));
  await user.type(screen.getByLabelText('Table name'), 'Barns');
  mockApi({ ...base, 'GET /api/apps/app1/tables': { body: [...tables, { id: 't2', appId: 'app1', name: 'Barns', labelFieldId: null, fields: [] }] }, 'POST /api/apps/app1/tables': { status: 201, body: { id: 't2', appId: 'app1', name: 'Barns', labelFieldId: null, fields: [] } } });
  await user.click(screen.getByRole('button', { name: 'Create' }));
  expect(await screen.findByRole('link', { name: 'Barns' })).toHaveAttribute('href', '/tables/t2');
  const post = fetchMock.mock.calls.find((c) => c[1]?.method === 'POST');
  expect(JSON.parse(String(post?.[1]?.body))).toEqual({ name: 'Barns' });
});

test('a taken table name shows the message by the name box', async () => {
  mockApi({ ...base, 'POST /api/apps/app1/tables': { status: 409, body: { error: { code: 'conflict', message: 'A table named "Tractors" already exists' } } } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'New table' }));
  const name = screen.getByLabelText('Table name');
  await user.type(name, 'Tractors');
  await user.click(screen.getByRole('button', { name: 'Create' }));
  await screen.findByText('A table named "Tractors" already exists');
  expect(name).toHaveAccessibleDescription('A table named "Tractors" already exists');
});

const member = { ...owner, userId: 'u2', email: 'sam@example.com', isOwner: false };
const patchOrDelete = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'PATCH' || c[1]?.method === 'DELETE');

test('tapping the app name renames the app', async () => {
  mockApi({ ...base, 'PATCH /api/apps/app1': { body: { id: 'app1', name: 'Store' } } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Rename app Shop' }));
  const box = screen.getByLabelText('App name');
  expect(box).toHaveValue('Shop');
  await user.clear(box);
  await user.type(box, 'Store');
  mockApi({ ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Store' }] }, 'PATCH /api/apps/app1': { body: { id: 'app1', name: 'Store' } } });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('button', { name: 'Rename app Store' })).toBeInTheDocument();
  expect(screen.queryByLabelText('App name')).not.toBeInTheDocument();
  const [call] = patchOrDelete();
  expect(call?.[1]?.method).toBe('PATCH');
  expect(JSON.parse(String(call?.[1]?.body))).toEqual({ name: 'Store' });
});

test('a rename the server refuses shows its message by the name box, and Cancel puts the name back', async () => {
  mockApi({ ...base, 'PATCH /api/apps/app1': { status: 409, body: { error: { code: 'conflict', message: 'An app named "Barn" already exists' } } } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Rename app Shop' }));
  const box = screen.getByLabelText('App name');
  await user.clear(box);
  await user.type(box, 'Barn');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText('An app named "Barn" already exists');
  expect(box).toHaveAccessibleDescription('An app named "Barn" already exists');
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByRole('button', { name: 'Rename app Shop' })).toBeInTheDocument();
});

test('an app admin can rename the app but has no Delete app', async () => {
  mockApi({ ...base, 'GET /api/me': { body: member } });
  renderApp(<App />, '/apps/app1');
  expect(await screen.findByRole('button', { name: 'Rename app Shop' })).toBeInTheDocument();
  await screen.findByRole('link', { name: 'Tractors' });
  expect(screen.queryByRole('button', { name: 'Delete app' })).not.toBeInTheDocument();
});

test('the owner deletes the app after confirming and lands on the app list', async () => {
  mockApi({ ...base, 'DELETE /api/apps/app1': { status: 204 } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete app' }));
  const dialog = screen.getByRole('alertdialog', { name: 'Delete "Shop"? This can\'t be undone.' });
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
  mockApi({ ...base, 'GET /api/apps': { body: [] }, 'DELETE /api/apps/app1': { status: 204 } });
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  expect(await screen.findByRole('heading', { name: 'Your apps' })).toBeInTheDocument();
  expect(patchOrDelete().map((c) => [c[1]?.method, String(c[0])])).toEqual([['DELETE', '/api/apps/app1']]);
});

test('a delete the server refuses shows its message in the dialog', async () => {
  mockApi({ ...base, 'DELETE /api/apps/app1': { status: 403, body: { error: { code: 'forbidden', message: 'Only the account owner can delete apps' } } } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete app' }));
  const dialog = screen.getByRole('alertdialog');
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Only the account owner can delete apps');
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

const forms = [
  { id: 'fm2', tableId: 't1', name: 'Zebra stripes', tableName: 'Tractors' },
  { id: 'fm1', tableId: 't1', name: 'Load entry with a very long name that has to wrap instead of widening the page on a phone', tableName: 'Tractors' },
];

test('the forms keep the order the server gives, and the page has Forms and Tables headings to jump between', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/forms': { body: forms } });
  renderApp(<App />, '/apps/app1');
  const links = await screen.findAllByRole('link', { name: /^Fill in / });
  expect(links.map((l) => l.getAttribute('href'))).toEqual(['/forms/fm2', '/forms/fm1']);
  expect(links[0]).toHaveClass('card', 'form-card');
  expect(links[0]).toHaveTextContent('Zebra stripesTractors');
  expect(links[0]).toHaveAccessibleDescription('Tractors');
  const headings = screen.getAllByRole('heading').map((h) => h.textContent);
  expect(headings.slice(-2)).toEqual(['Forms', 'Tables']);
});

test('an app whose forms cannot be loaded still shows its tables and no Forms heading', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/forms': { status: 500, body: { error: { code: 'internal', message: 'Something went wrong. Try again.' } } } });
  renderApp(<App />, '/apps/app1');
  expect(await screen.findByRole('link', { name: 'Tractors' })).toHaveAttribute('href', '/tables/t1');
  expect(screen.queryByRole('heading', { name: 'Forms' })).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('nothing of the forms shows while they load, and the tables show at once', async () => {
  const gate = { release: () => {} };
  fetchMock.mockResponse(async (req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/api/apps/app1/forms') {
      await new Promise<void>((resolve) => { gate.release = resolve; });
      return JSON.stringify(forms);
    }
    const hit = (base as Record<string, { body: unknown } | undefined>)[`${req.method} ${path}`];
    return hit ? JSON.stringify(hit.body) : { status: 404, body: '{}' };
  });
  renderApp(<App />, '/apps/app1');
  expect(await screen.findByRole('link', { name: 'Tractors' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Forms' })).not.toBeInTheDocument();
  gate.release();
  expect(await screen.findByRole('heading', { name: 'Forms' })).toBeInTheDocument();
});

test('the app page puts each custom form first, as a large Fill in button', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/forms': { body: [{ id: 'fm1', tableId: 't1', name: 'Load entry', tableName: 'Tractors' }] } });
  renderApp(<App />, '/apps/app1');
  const fill = await screen.findByRole('link', { name: 'Fill in Load entry' });
  expect(fill).toHaveAttribute('href', '/forms/fm1');
  expect(fill).toHaveTextContent('Tractors');
  expect(screen.getByRole('heading', { name: 'Forms' })).toBeInTheDocument();
  const table = await screen.findByRole('link', { name: 'Tractors' });
  expect(fill.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('an app with no custom forms shows no Forms heading', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1');
  await screen.findByRole('link', { name: 'Tractors' });
  expect(screen.queryByRole('heading', { name: 'Forms' })).not.toBeInTheDocument();
});

/** Where the page is, and a way to move through its history as the browser's Back does. */
const where = { path: '', state: null as unknown, go: (_n: number) => {}, to: (_path: string, _state?: unknown) => {} };
function Where() {
  const location = useLocation();
  const navigate = useNavigate();
  where.path = `${location.pathname}${location.search}`;
  where.state = location.state;
  where.go = (n) => void navigate(n);
  where.to = (path, state) => void navigate(path, { state });
  return null;
}

test('the chooser\'s Save marker is used once: the heading takes focus on arrival, and Back to the page after leaving it is an ordinary arrival', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/reports': { body: [] }, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } } });
  renderApp(<><App /><Where /></>, '/');
  await screen.findByRole('heading', { name: 'Your apps' });
  where.to('/apps/app1', SAVED_HOME);
  await screen.findByRole('button', { name: 'Rename app Shop' });
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
  // The marker is taken from the entry; the address stays.
  await vi.waitFor(() => expect(where.state).toBeNull());
  expect(where.path).toBe('/apps/app1');
  where.to('/tables/t1');
  await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Rename app Shop' })).not.toBeInTheDocument());
  where.go(-1);
  await screen.findByRole('button', { name: 'Rename app Shop' });
  expect(await screen.findByRole('link', { name: 'Tractors' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 1 })).not.toHaveFocus();
  expect(where.path).toBe('/apps/app1');
  expect(where.state).toBeNull();
});
