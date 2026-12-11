import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigate } from 'react-router-dom';
import { App } from '../App';
import { QueryClient } from '@tanstack/react-query';
import { mockApi, mockApiGated, owner, renderApp } from '../test-utils';
import { APPS_UNREAD, NO_TABLES, SAVED_HOME } from './AppPage';

const tables = [{ id: 't1', appId: 'app1', name: 'Tractors', labelFieldId: null, fields: [] }];
const base = {
  'GET /api/me': { body: owner },
  'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] },
  'GET /api/account/members': { body: [] },
  'GET /api/apps/app1/tables': { body: tables },
  'GET /api/apps/app1/forms': { body: [] },
};

test('the app page lists its tables as cards under a plain heading with no rename button', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1');
  const title = await screen.findByRole('heading', { level: 1, name: 'Shop' });
  expect(within(title).queryByRole('button')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Rename app Shop' })).toBeNull();
  expect(await screen.findByRole('link', { name: 'Tractors' })).toHaveAttribute('href', '/tables/t1');
});

test('the owner sees none of the design actions on the app page: no table, delete, roles, people, examples or automations', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 8 } } });
  renderApp(<App />, '/apps/app1');
  await screen.findByRole('link', { name: 'Tractors' });
  await screen.findByRole('link', { name: 'Build' });
  for (const name of ['New table', 'Delete app', 'Rename app Shop']) expect([name, screen.queryByRole('button', { name })]).toEqual([name, null]);
  for (const name of ['Roles', 'People', 'New table from a file', 'New form', 'New report', 'Choose reports']) expect([name, screen.queryByRole('link', { name })]).toEqual([name, null]);
  expect(screen.queryByRole('button', { name: 'Remove the example records' })).toBeNull();
  expect(screen.queryByRole('heading', { name: 'Automations' })).toBeNull();
  expect(screen.queryByText('Choose reports to show here.')).toBeNull();
  const asked = fetchMock.mock.calls.map((c) => String(c[0]));
  expect(asked.some((u) => u.includes('/automations') || u.includes('/examples'))).toBe(false);
});

test('a designer has one quiet Build link at the foot of the page: a text link with the wrench, not a button', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1');
  const link = await screen.findByRole('link', { name: 'Build' });
  expect(link).toHaveAttribute('href', '/apps/app1/build');
  expect(link).toHaveClass('quiet-link');
  expect(link).not.toHaveClass('button');
  expect(link.querySelector('svg')).not.toBeNull();
  expect(screen.getAllByRole('link', { name: 'Build' })).toHaveLength(1);
  // Last on the page, after the tables.
  const tablesList = screen.getByRole('link', { name: 'Tractors' });
  expect(tablesList.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(link.closest('section')?.className).toContain('app-page');
});

test('the page runs Forms, then Reports (the tiles under their heading), then Tables', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/forms': { body: [{ id: 'fm1', tableId: 't1', name: 'Load entry', tableName: 'Tractors' }] },
    'GET /api/apps/app1/reports': { body: [{ id: 'rep1', tableId: 't1', tableName: 'Tractors', name: 'By year', kind: 'list', columns: [], uses: [] }] },
    'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } } });
  renderApp(<App />, '/apps/app1');
  await screen.findByRole('link', { name: 'Open By year' });
  await screen.findByRole('link', { name: 'Fill in Load entry' });
  expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Forms', 'Reports', 'Tables']);
});

test('an app with no tables says so and gives a designer a primary link, Start building, to Build', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/tables': { body: [] } });
  renderApp(<App />, '/apps/app1');
  expect(await screen.findByText('This app has no tables yet.')).toBeInTheDocument();
  expect(NO_TABLES).toBe('This app has no tables yet.');
  const start = screen.getByRole('link', { name: 'Start building' });
  expect(start).toHaveAttribute('href', '/apps/app1/build');
  expect(start).toHaveClass('button', 'primary');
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
  expect(headings.filter((h) => ['Forms', 'Reports', 'Tables'].includes(h ?? ''))).toEqual(['Forms', 'Tables']);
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
  await screen.findByRole('heading', { level: 1, name: 'Shop' });
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
  // The marker is taken from the entry; the address stays.
  await vi.waitFor(() => expect(where.state).toBeNull());
  expect(where.path).toBe('/apps/app1');
  where.to('/tables/t1');
  await vi.waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: 'Shop' })).not.toBeInTheDocument());
  where.go(-1);
  await screen.findByRole('heading', { level: 1, name: 'Shop' });
  expect(await screen.findByRole('link', { name: 'Tractors' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 1 })).not.toHaveFocus();
  expect(where.path).toBe('/apps/app1');
  expect(where.state).toBeNull();
});

describe('what a person may do in the app', () => {
  const memberOf = { ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] }, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } },
    'GET /api/apps/app1/reports': { body: [{ id: 'rep1', tableId: 't1', tableName: 'Tractors', name: 'By year', kind: 'list', columns: [], uses: [] }] } };

  test('a role holder opens the app without any way to change it; a designer has the Build link only', async () => {
    mockApi(memberOf);
    const first = renderApp(<App />, '/apps/app1');
    expect(await screen.findByRole('heading', { level: 1, name: 'Shop' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Tractors' })).toBeInTheDocument();
    // The app has a report to choose, so only the person's role keeps the invitation away.
    expect(await screen.findByRole('link', { name: 'Open By year' })).toBeInTheDocument();
    for (const name of ['Rename app Shop', 'New table', 'Delete app']) expect([name, screen.queryByRole('button', { name })]).toEqual([name, null]);
    for (const name of ['Choose reports', 'Roles', 'People', 'New table from a file', 'Build']) expect([name, screen.queryByRole('link', { name })]).toEqual([name, null]);
    expect(screen.queryByText('Choose reports to show here.')).toBeNull();
    first.unmount();
    mockApi({ ...memberOf, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'admin' }] } });
    renderApp(<App />, '/apps/app1');
    expect(await screen.findByRole('link', { name: 'Build' })).toHaveAttribute('href', '/apps/app1/build');
    for (const name of ['Roles', 'People', 'Choose reports']) expect([name, screen.queryByRole('link', { name })]).toEqual([name, null]);
    expect(screen.queryByRole('button', { name: 'New table' })).toBeNull();
  });

  test('no design control is drawn while the apps list is still being read', async () => {
    const gate = mockApiGated({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } }, 'GET /api/apps/app1/reports': { body: [] } }, ['GET /api/apps']);
    renderApp(<App />, '/apps/app1');
    expect(await screen.findByRole('link', { name: 'Tractors' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Build' })).toBeNull();
    await act(async () => { gate('GET /api/apps').release(); });
    // The old answers carry no role: the reader is a designer.
    expect(await screen.findByRole('link', { name: 'Build' })).toBeInTheDocument();
  });

  test('an app that is not there for its reader says so and links back to the app list', async () => {
    mockApi({ ...base, 'GET /api/apps': { body: [] }, 'GET /api/apps/app1/tables': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
    renderApp(<App />, '/apps/app1');
    expect(await screen.findByText("This app doesn't exist or you don't have access to it.")).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/apps');
    expect(screen.queryByRole('link', { name: 'Build' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a role that opens no table says so, without telling the person to use New table or to start building', async () => {
    mockApi({ ...memberOf, 'GET /api/apps/app1/tables': { body: [] }, 'GET /api/apps/app1/reports': { body: [] } });
    renderApp(<App />, '/apps/app1');
    expect(await screen.findByText("Your role doesn't open any table of this app yet. Ask the account owner or an app's admin.")).toBeInTheDocument();
    expect(screen.queryByText(/Use New table/)).toBeNull();
    expect(screen.queryByRole('link', { name: 'Start building' })).toBeNull();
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
});

describe('an apps list that could not be read', () => {
  const busy = { status: 503, body: { error: { code: 'busy', message: 'Tabulary is busy. Try again in a moment.' } } };
  const home = { 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } }, 'GET /api/apps/app1/reports': { body: [] } };

  test('says so with Try again, held while the list is read again; once it comes the owner has the design controls and focus is on the heading', async () => {
    const gate = mockApiGated({ ...base, ...home, 'GET /api/apps': busy }, ['GET /api/apps']);
    renderApp(<App />, '/apps/app1');
    const user = userEvent.setup();
    gate('GET /api/apps').release();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(`${APPS_UNREAD} Tabulary is busy. Try again in a moment.`);
    // The tables are still shown, and no design control is drawn meanwhile.
    expect(await screen.findByRole('link', { name: 'Tractors' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Build' })).toBeNull();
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
    expect(await screen.findByRole('link', { name: 'Build' })).toBeInTheDocument();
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
    expect(screen.getByRole('link', { name: 'Start building' })).toBeInTheDocument();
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
  expect(screen.queryByRole('link', { name: 'Build' })).toBeNull();
});

describe('the plain list of reports under the tiles', () => {
  const report = (id: string, name: string) => ({ id, tableId: 't1', tableName: 'Tractors', name, kind: 'list', columns: [], uses: [] });
  const listed = () => [...document.querySelectorAll('.report-links > div li a')].map((a) => a.textContent);
  const open = (home: unknown, reports: unknown[]) => {
    mockApi({ ...base, 'GET /api/apps/app1/reports': { body: reports }, 'GET /api/apps/app1/home': home as { body: unknown } });
    renderApp(<App />, '/apps/app1');
  };

  test('lists only the reports that are not tiles, under their table', async () => {
    open({ body: { reportIds: ['rp1'], version: 1 } }, [report('rp1', 'By year'), report('rp2', 'By make')]);
    await screen.findByRole('heading', { level: 3, name: 'Tractors' });
    expect(listed()).toEqual(['By make']);
  });

  test('draws no list and no table heading when every report is a tile', async () => {
    open({ body: { reportIds: ['rp1', 'rp2'], version: 1 } }, [report('rp1', 'By year'), report('rp2', 'By make')]);
    await screen.findByRole('heading', { level: 2, name: 'Reports' });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(listed()).toEqual([]);
    expect(document.querySelector('.report-links > div h3')).toBeNull();
  });

  test('is the whole section when there are no tiles', async () => {
    open({ body: { reportIds: [], version: 1 } }, [report('rp1', 'By year'), report('rp2', 'By make')]);
    await screen.findByRole('heading', { level: 3, name: 'Tractors' });
    expect(listed()).toEqual(['By year', 'By make']);
  });

  test('lists every report when the tiles could not be read', async () => {
    open({ status: 500, body: { error: { code: 'server', message: 'No' } } }, [report('rp1', 'By year'), report('rp2', 'By make')]);
    await screen.findByRole('heading', { level: 3, name: 'Tractors' });
    expect(listed()).toEqual(['By year', 'By make']);
  });
});
