import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigate } from 'react-router-dom';
import { App } from '../App';
import { QueryClient } from '@tanstack/react-query';
import { mockApi, mockApiGated, owner, renderApp } from '../test-utils';
import { APPS_UNREAD, NO_TABLES, SAVED_HOME } from './AppPage';
import { summaries } from '../automations/fixtures';
import { SAVED_AUTOMATION } from '../automations/AutomationsSection';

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
  // The account's people are the owner's only.
  mockApi({ ...base, 'GET /api/me': { body: member },
    'GET /api/account/members': { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this app" } } } });
  renderApp(<App />, '/apps/app1');
  expect(await screen.findByRole('button', { name: 'Rename app Shop' })).toBeInTheDocument();
  await screen.findByRole('link', { name: 'Tractors' });
  expect(screen.queryByRole('button', { name: 'Delete app' })).not.toBeInTheDocument();
  const asked = fetchMock.mock.calls.map((c) => String(c[0]));
  expect([asked.includes('/api/account/members'), asked.some((u) => u.endsWith('/admins'))]).toEqual([false, false]);
  expect(screen.queryByRole('alert')).toBeNull();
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

describe('what a person may do in the app', () => {
  const memberOf = { ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] }, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } },
    'GET /api/apps/app1/reports': { body: [{ id: 'rep1', tableId: 't1', tableName: 'Tractors', name: 'By year', kind: 'list', columns: [], uses: [] }] } };

  test('a role holder opens the app without any way to change it; a designer has Roles and People', async () => {
    mockApi(memberOf);
    const first = renderApp(<App />, '/apps/app1');
    expect(await screen.findByRole('heading', { level: 1, name: 'Shop' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Tractors' })).toBeInTheDocument();
    // The app has a report to choose, so only the person's role keeps the invitation away.
    expect(await screen.findByRole('link', { name: 'Open By year' })).toBeInTheDocument();
    for (const name of ['Rename app Shop', 'New table', 'Delete app']) expect([name, screen.queryByRole('button', { name })]).toEqual([name, null]);
    for (const name of ['Choose reports', 'Roles', 'People', 'New table from a file']) expect([name, screen.queryByRole('link', { name })]).toEqual([name, null]);
    expect(screen.queryByText('Choose reports to show here.')).toBeNull();
    first.unmount();
    mockApi({ ...memberOf, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'admin' }] } });
    renderApp(<App />, '/apps/app1');
    expect(await screen.findByRole('link', { name: 'Roles' })).toHaveAttribute('href', '/apps/app1/roles');
    expect(screen.getByRole('link', { name: 'People' })).toHaveAttribute('href', '/apps/app1/people');
    expect(screen.getByRole('button', { name: 'New table' })).toBeInTheDocument();
    expect(await screen.findByText('Choose reports to show here.')).toBeInTheDocument();
  });

  test('no design control is drawn while the apps list is still being read', async () => {
    const gate = mockApiGated({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } }, 'GET /api/apps/app1/reports': { body: [] } }, ['GET /api/apps']);
    renderApp(<App />, '/apps/app1');
    expect(await screen.findByRole('link', { name: 'Tractors' })).toBeInTheDocument();
    for (const name of ['New table', 'Delete app']) expect([name, screen.queryByRole('button', { name })]).toEqual([name, null]);
    for (const name of ['Roles', 'People', 'New table from a file']) expect([name, screen.queryByRole('link', { name })]).toEqual([name, null]);
    await act(async () => { gate('GET /api/apps').release(); });
    // The old answers carry no role: the reader is a designer.
    expect(await screen.findByRole('button', { name: 'New table' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Roles' })).toBeInTheDocument();
  });

  test('an app that is not there for its reader says so and links back to the app list', async () => {
    mockApi({ ...base, 'GET /api/apps': { body: [] }, 'GET /api/apps/app1/tables': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
    renderApp(<App />, '/apps/app1');
    expect(await screen.findByText("This app doesn't exist or you don't have access to it.")).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/apps');
    expect(screen.queryByRole('button', { name: 'New table' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a role that opens no table says so, without telling the person to use New table', async () => {
    mockApi({ ...memberOf, 'GET /api/apps/app1/tables': { body: [] }, 'GET /api/apps/app1/reports': { body: [] } });
    renderApp(<App />, '/apps/app1');
    expect(await screen.findByText("Your role doesn't open any table of this app yet. Ask the account owner or an app's admin.")).toBeInTheDocument();
    expect(screen.queryByText(/Use New table/)).toBeNull();
  });

  test('the Forms list keeps only forms of tables the person may add to', async () => {
    const rights = { design: false, add: true, change: true, delete: false, export: true, readOnly: [] };
    mockApi({ ...memberOf,
      'GET /api/apps/app1/tables': { body: [{ ...tables[0], access: rights }, { id: 't2', appId: 'app1', name: 'Loads', labelFieldId: null, fields: [], access: { ...rights, add: false } }] },
      'GET /api/apps/app1/forms': { body: [{ id: 'fm1', tableId: 't1', name: 'Tractor check', tableName: 'Tractors' }, { id: 'fm2', tableId: 't2', name: 'Load entry', tableName: 'Loads' }] } });
    renderApp(<App />, '/apps/app1');
    expect(await screen.findByRole('link', { name: 'Fill in Tractor check' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Fill in Load entry' })).toBeNull();
  });

  test('with no form left to fill in, there is no Forms heading', async () => {
    const rights = { design: false, add: false, change: true, delete: false, export: true, readOnly: [] };
    mockApi({ ...memberOf, 'GET /api/apps/app1/tables': { body: [{ ...tables[0], access: rights }] },
      'GET /api/apps/app1/forms': { body: [{ id: 'fm1', tableId: 't1', name: 'Tractor check', tableName: 'Tractors' }] } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderApp(<App />, '/apps/app1', client);
    expect(await screen.findByRole('link', { name: 'Tractors' })).toBeInTheDocument();
    await vi.waitFor(() => expect(client.getQueryState(['app-forms', 'app1'])?.status).toBe('success'));
    expect(screen.queryByRole('heading', { name: 'Forms' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Fill in Tractor check' })).toBeNull();
  });

  test('the automations are only for those who may design the app', async () => {
    mockApi({ ...memberOf, 'GET /api/apps/app1/automations': { body: summaries } });
    const first = renderApp(<App />, '/apps/app1');
    expect(await screen.findByRole('link', { name: 'Open By year' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Automations' })).toBeNull();
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/automations'))).toBe(false);
    first.unmount();
    mockApi({ ...memberOf, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'admin' }] }, 'GET /api/apps/app1/automations': { body: summaries } });
    renderApp(<App />, '/apps/app1');
    expect(await screen.findByRole('heading', { name: 'Automations' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Add net to inventory, place 1 of 3' })).toBeInTheDocument();
  });
});

describe('an apps list that could not be read', () => {
  const busy = { status: 503, body: { error: { code: 'busy', message: 'Shortline is busy. Try again in a moment.' } } };
  const home = { 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } }, 'GET /api/apps/app1/reports': { body: [] } };

  test('says so with Try again, held while the list is read again; once it comes the owner has the design controls and focus is on the heading', async () => {
    const gate = mockApiGated({ ...base, ...home, 'GET /api/apps': busy }, ['GET /api/apps']);
    renderApp(<App />, '/apps/app1');
    const user = userEvent.setup();
    gate('GET /api/apps').release();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(`${APPS_UNREAD} Shortline is busy. Try again in a moment.`);
    // The tables are still shown, and no design control is drawn meanwhile.
    expect(await screen.findByRole('link', { name: 'Tractors' })).toBeInTheDocument();
    for (const name of ['New table', 'Delete app']) expect([name, screen.queryByRole('button', { name })]).toEqual([name, null]);
    for (const name of ['Roles', 'People']) expect([name, screen.queryByRole('link', { name })]).toEqual([name, null]);
    gate('GET /api/apps').after = { body: [{ id: 'app1', name: 'Shop', role: 'owner' }] };
    const again = screen.getByRole('button', { name: 'Try again' });
    await user.click(again);
    expect(again).toHaveAttribute('aria-disabled', 'true');
    expect(again).toHaveFocus();
    expect(screen.getByRole('alert')).toBe(alert);
    // A second press while the read is out sends nothing more.
    await user.click(again);
    expect(fetchMock.mock.calls.filter((c) => String(c[0]) === '/api/apps')).toHaveLength(2);
    await act(async () => { gate('GET /api/apps').release(); });
    expect(await screen.findByRole('button', { name: 'New table' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete app' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Roles' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
  });

  test('a second failure is a fresh alert and keeps focus on Try again', async () => {
    mockApi({ ...base, ...home, 'GET /api/apps': busy });
    renderApp(<App />, '/apps/app1');
    const user = userEvent.setup();
    const first = await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
    expect(screen.getByRole('alert')).toHaveTextContent(APPS_UNREAD);
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).not.toHaveAttribute('aria-disabled'));
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
  });

  test('on an empty app the no-tables line is there once the list has come', async () => {
    mockApi({ ...base, ...home, 'GET /api/apps/app1/tables': { body: [] }, 'GET /api/apps': busy });
    renderApp(<App />, '/apps/app1');
    const user = userEvent.setup();
    expect(await screen.findByRole('alert')).toHaveTextContent(APPS_UNREAD);
    mockApi({ ...base, ...home, 'GET /api/apps/app1/tables': { body: [] } });
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(NO_TABLES)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New table' })).toBeInTheDocument();
  });

  test('a session that ended shows the sign-in dialog and no alert of the page', async () => {
    mockApi({ ...base, ...home, 'GET /api/apps': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in' } } } });
    renderApp(<App />, '/apps/app1');
    expect(await screen.findByRole('link', { name: 'Tractors' })).toBeInTheDocument();
    expect(await screen.findByRole('dialog', { name: 'Your session ended' })).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(APPS_UNREAD))).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});

test('an app missing from the apps list read is not one the reader designs', async () => {
  mockApi({ ...base, 'GET /api/apps': { body: [{ id: 'app2', name: 'Barn' }] }, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } },
    'GET /api/apps/app1/reports': { body: [] } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderApp(<App />, '/apps/app1', client);
  expect(await screen.findByRole('link', { name: 'Tractors' })).toBeInTheDocument();
  await vi.waitFor(() => expect(client.getQueryState(['apps'])?.status).toBe('success'));
  expect(screen.queryByRole('button', { name: 'New table' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Roles' })).toBeNull();
});

test('the app page ends with its automations, after the tables', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/automations': { body: summaries } });
  renderApp(<App />, '/apps/app1');
  await screen.findByRole('group', { name: 'Add net to inventory, place 1 of 3' });
  expect(screen.getAllByRole('heading').map((h) => h.textContent).slice(-2)).toEqual(['Tables', 'Automations']);
});

test('the designer\'s Save marker is cleared at once and still puts focus on the Automations heading once the section is drawn', async () => {
  const routes = { ...base, 'GET /api/apps/app1/reports': { body: [] }, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } },
    'GET /api/apps/app1/automations': { body: summaries } };
  mockApi(routes);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderApp(<><App /><Where /></>, '/', client);
  await screen.findByRole('heading', { name: 'Your apps' });
  // The apps list, which says whether the section is drawn at all, is read again and comes only after the marker is gone.
  client.removeQueries({ queryKey: ['apps'] });
  const gate = mockApiGated(routes, ['GET /api/apps']);
  await act(async () => where.to('/apps/app1', SAVED_AUTOMATION));
  expect(await screen.findByRole('link', { name: 'Tractors' })).toBeInTheDocument();
  await vi.waitFor(() => expect(where.state).toBeNull());
  expect(where.path).toBe('/apps/app1');
  expect(screen.queryByRole('heading', { name: 'Automations' })).toBeNull();
  await act(async () => { gate('GET /api/apps').release(); });
  await screen.findByRole('group', { name: 'Add net to inventory, place 1 of 3' });
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Automations' })).toHaveFocus());
  expect(screen.getByRole('heading', { level: 1 })).not.toHaveFocus();
});
