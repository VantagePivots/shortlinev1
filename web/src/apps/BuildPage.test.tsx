import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigate } from 'react-router-dom';
import { QueryClient } from '@tanstack/react-query';
import { App } from '../App';
import { SAVED_AUTOMATION } from '../automations/AutomationsSection';
import { summaries } from '../automations/fixtures';
import { mockApi, mockApiGated, owner, renderApp } from '../test-utils';
import { NO_TABLES } from './AppPage';
import { NO_FORMS, NO_FORMS_NO_TABLES, NO_REPORTS, NO_REPORTS_NO_TABLES } from './BuildLists';
import { ROLES_LINE, PEOPLE_LINE } from './BuildPage';
import { SAVED_HOME } from './AppPage';

const tables = [
  { id: 't1', appId: 'app1', name: 'Tractors', labelFieldId: null, fields: [] },
  { id: 't2', appId: 'app1', name: 'Loads', labelFieldId: null, fields: [] },
];
const forms = [{ id: 'fm1', tableId: 't1', name: 'Load entry', tableName: 'Tractors' }];
const reports = [{ id: 'rep1', tableId: 't2', tableName: 'Loads', name: 'By year', kind: 'list', columns: [], uses: [] }];
const base = {
  'GET /api/me': { body: owner },
  'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] },
  'GET /api/account/members': { body: [] },
  'GET /api/apps/app1/tables': { body: tables },
  'GET /api/apps/app1/forms': { body: forms },
  'GET /api/apps/app1/reports': { body: reports },
  'GET /api/apps/app1/automations': { body: [] },
  'GET /api/apps/app1/examples': { body: { count: 0 } },
};
const memberApps = { 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] } };
const box = (name: string) => screen.getByRole('region', { name });
const patchOrDelete = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'PATCH' || c[1]?.method === 'DELETE');

const where = { path: '', state: null as unknown, to: (_path: string, _state?: unknown) => {} };
function Where() {
  const location = useLocation();
  const navigate = useNavigate();
  where.path = `${location.pathname}${location.search}`;
  where.state = location.state;
  where.to = (path, state) => void navigate(path, { state });
  return null;
}

describe('the page', () => {
  test('is headed Build with the app name under it, and its boxes run Tables, Forms, Reports, Automations, People and roles', async () => {
    mockApi(base);
    renderApp(<App />, '/apps/app1/build');
    const heading = await screen.findByRole('heading', { level: 1, name: 'Build' });
    expect(heading.nextElementSibling).toHaveTextContent('Shop');
    expect(heading.nextElementSibling).toHaveClass('build-of');
    await screen.findByRole('link', { name: 'Edit Load entry' });
    await screen.findByRole('heading', { name: 'Automations' });
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Tables', 'Forms', 'Reports', 'Automations', 'People and roles', 'This app']);
    // No example records, so no box for them.
    expect(screen.queryByRole('heading', { name: 'Example records' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to Shop' })).toHaveAttribute('href', '/apps/app1');
  });

  test('every box keeps its actions in the heading row, beside its h2', async () => {
    mockApi(base);
    renderApp(<App />, '/apps/app1/build');
    await screen.findByRole('link', { name: 'Edit Load entry' });
    await screen.findByRole('heading', { name: 'Automations' });
    for (const [title, action] of [['Tables', 'New table'], ['Reports', 'Choose reports'], ['Automations', 'New automation']] as const) {
      const head = screen.getByRole('heading', { level: 2, name: title }).closest('.build-head')!;
      expect(within(head as HTMLElement).getByRole(action === 'New table' ? 'button' : 'link', { name: action })).toBeInTheDocument();
    }
    for (const title of ['Tables', 'Forms', 'Reports', 'Automations', 'People and roles']) {
      expect(screen.getByRole('heading', { level: 2, name: title }).closest('.build-box')).not.toBeNull();
    }
  });

  test('Tables lists each table with Edit fields, which opens it with ?fields=1, and offers New table and New table from a file', async () => {
    mockApi(base);
    renderApp(<App />, '/apps/app1/build');
    const tablesBox = within(await screen.findByRole('region', { name: 'Tables' }));
    const links = await tablesBox.findAllByRole('link', { name: 'Edit fields' });
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['/tables/t1?fields=1', '/tables/t2?fields=1']);
    expect(links[0]).toHaveAccessibleDescription('Tractors');
    expect(tablesBox.getByRole('button', { name: 'New table' })).toBeInTheDocument();
    expect(tablesBox.getByRole('link', { name: 'New table from a file' })).toHaveAttribute('href', '/apps/app1/import');
  });

  test('New table creates a table and lists it', async () => {
    mockApi({ ...base, 'POST /api/apps/app1/tables': { status: 201, body: { id: 't3', appId: 'app1', name: 'Barns', labelFieldId: null, fields: [] } } });
    renderApp(<App />, '/apps/app1/build');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'New table' }));
    await user.type(screen.getByLabelText('Table name'), 'Barns');
    mockApi({ ...base, 'GET /api/apps/app1/tables': { body: [...tables, { id: 't3', appId: 'app1', name: 'Barns', labelFieldId: null, fields: [] }] },
      'POST /api/apps/app1/tables': { status: 201, body: { id: 't3', appId: 'app1', name: 'Barns', labelFieldId: null, fields: [] } } });
    await user.click(screen.getByRole('button', { name: 'Create' }));
    const tablesBox = within(await screen.findByRole('region', { name: 'Tables' }));
    await vi.waitFor(() => expect(tablesBox.getAllByRole('link', { name: 'Edit fields' })).toHaveLength(3));
    const post = fetchMock.mock.calls.find((c) => c[1]?.method === 'POST');
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ name: 'Barns' });
  });

  test('a taken table name shows the message by the name box', async () => {
    mockApi({ ...base, 'POST /api/apps/app1/tables': { status: 409, body: { error: { code: 'conflict', message: 'A table named "Tractors" already exists' } } } });
    renderApp(<App />, '/apps/app1/build');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'New table' }));
    const name = screen.getByLabelText('Table name');
    await user.type(name, 'Tractors');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await screen.findByText('A table named "Tractors" already exists');
    expect(name).toHaveAccessibleDescription('A table named "Tractors" already exists');
  });

  test('Forms lists each form under its table with Edit, a New form for every table, and Delete after a question', async () => {
    mockApi({ ...base, 'DELETE /api/forms/fm1': { status: 204 } });
    renderApp(<App />, '/apps/app1/build');
    const formsBox = within(await screen.findByRole('region', { name: 'Forms' }));
    expect(await formsBox.findByRole('link', { name: 'Edit Load entry' })).toHaveAttribute('href', '/forms/fm1/edit');
    expect(formsBox.getAllByRole('link', { name: 'New form' }).map((l) => l.getAttribute('href'))).toEqual(['/tables/t1/forms/new', '/tables/t2/forms/new']);
    expect(formsBox.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Tractors', 'Loads']);
    expect(formsBox.queryByText(NO_FORMS)).toBeNull();
    const user = userEvent.setup();
    await user.click(formsBox.getByRole('button', { name: 'Delete Load entry' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Delete "Load entry"? This can\'t be undone.' });
    mockApi({ ...base, 'GET /api/apps/app1/forms': { body: [] }, 'DELETE /api/forms/fm1': { status: 204 } });
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(await formsBox.findByText(NO_FORMS)).toBeInTheDocument();
    expect(patchOrDelete().map((c) => [c[1]?.method, String(c[0])])).toEqual([['DELETE', '/api/forms/fm1']]);
    await vi.waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'Forms' })).toHaveFocus());
  });

  test('Reports lists each report with Edit and Delete, New report for every table, and Choose reports', async () => {
    mockApi({ ...base, 'DELETE /api/reports/rep1': { status: 204 } });
    renderApp(<App />, '/apps/app1/build');
    const reportsBox = within(await screen.findByRole('region', { name: 'Reports' }));
    expect(await reportsBox.findByRole('link', { name: 'Edit By year' })).toHaveAttribute('href', '/reports/rep1/edit');
    expect(reportsBox.getAllByRole('link', { name: 'New report' }).map((l) => l.getAttribute('href'))).toEqual(['/tables/t1/reports/new', '/tables/t2/reports/new']);
    expect(reportsBox.getByRole('link', { name: 'Choose reports' })).toHaveAttribute('href', '/apps/app1/home');
    const user = userEvent.setup();
    await user.click(reportsBox.getByRole('button', { name: 'Delete By year' }));
    const dialog = screen.getByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(patchOrDelete()).toEqual([]);
    await user.click(reportsBox.getByRole('button', { name: 'Delete By year' }));
    mockApi({ ...base, 'GET /api/apps/app1/reports': { body: [] }, 'DELETE /api/reports/rep1': { status: 204 } });
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    expect(await reportsBox.findByText(NO_REPORTS)).toBeInTheDocument();
    // With no report there is nothing to choose among.
    expect(reportsBox.queryByRole('link', { name: 'Choose reports' })).toBeNull();
    expect(reportsBox.getAllByRole('link', { name: 'New report' })).toHaveLength(2);
  });

  test('a delete the server refuses is said in the dialog, and the item stays', async () => {
    mockApi({ ...base, 'DELETE /api/forms/fm1': { status: 403, body: { error: { code: 'forbidden', message: 'Not yours to delete' } } } });
    renderApp(<App />, '/apps/app1/build');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Delete Load entry' }));
    const dialog = screen.getByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Not yours to delete');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('link', { name: 'Edit Load entry' })).toBeInTheDocument();
  });

  test('Automations is today\'s section whole: its list, New automation and the run log link', async () => {
    mockApi({ ...base, 'GET /api/apps/app1/automations': { body: summaries } });
    renderApp(<App />, '/apps/app1/build');
    expect(await screen.findByRole('group', { name: 'Add net to inventory, place 1 of 3' })).toBeInTheDocument();
    const auto = within(screen.getByRole('region', { name: 'Automations' }));
    expect(auto.getByRole('link', { name: 'New automation' })).toHaveAttribute('href', '/apps/app1/automations/new');
    expect(auto.getByRole('link', { name: 'Run log' })).toHaveAttribute('href', '/apps/app1/automations/runs');
  });

  test('People and roles links to both pages with one line each on what it is for', async () => {
    mockApi(base);
    renderApp(<App />, '/apps/app1/build');
    const people = within(await screen.findByRole('region', { name: 'People and roles' }));
    expect(people.getByRole('link', { name: 'Roles' })).toHaveAttribute('href', '/apps/app1/roles');
    expect(people.getByRole('link', { name: 'People' })).toHaveAttribute('href', '/apps/app1/people');
    expect(people.getByText(ROLES_LINE)).toBeInTheDocument();
    expect(people.getByText(PEOPLE_LINE)).toBeInTheDocument();
  });

  test('the owner can rename the app here; an admin can rename it but has no Delete app', async () => {
    mockApi({ ...base, 'PATCH /api/apps/app1': { body: { id: 'app1', name: 'Store' } } });
    const first = renderApp(<App />, '/apps/app1/build');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Rename app Shop' }));
    const name = screen.getByLabelText('App name');
    expect(name).toHaveValue('Shop');
    await user.clear(name);
    await user.type(name, 'Store');
    mockApi({ ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Store' }] }, 'PATCH /api/apps/app1': { body: { id: 'app1', name: 'Store' } } });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('button', { name: 'Rename app Store' })).toBeInTheDocument();
    const [call] = patchOrDelete();
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ name: 'Store' });
    first.unmount();
    mockApi({ ...base, 'GET /api/me': { body: { ...owner, isOwner: false } }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'admin' }] } });
    renderApp(<App />, '/apps/app1/build');
    expect(await screen.findByRole('button', { name: 'Rename app Shop' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete app' })).toBeNull();
  });

  test('a rename the server refuses shows its message by the name box, and Cancel puts the name back', async () => {
    mockApi({ ...base, 'PATCH /api/apps/app1': { status: 409, body: { error: { code: 'conflict', message: 'An app named "Barn" already exists' } } } });
    renderApp(<App />, '/apps/app1/build');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Rename app Shop' }));
    const name = screen.getByLabelText('App name');
    await user.clear(name);
    await user.type(name, 'Barn');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('An app named "Barn" already exists');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Rename app Shop' })).toBeInTheDocument();
  });

  test('the owner deletes the app after confirming and lands on the app list', async () => {
    mockApi({ ...base, 'DELETE /api/apps/app1': { status: 204 } });
    renderApp(<App />, '/apps/app1/build');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Delete app' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Delete "Shop"? This can\'t be undone.' });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    mockApi({ ...base, 'GET /api/apps': { body: [] }, 'DELETE /api/apps/app1': { status: 204 } });
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByRole('heading', { name: 'Your apps' })).toBeInTheDocument();
    expect(patchOrDelete().map((c) => [c[1]?.method, String(c[0])])).toEqual([['DELETE', '/api/apps/app1']]);
  });

  test('a delete of the app the server refuses shows its message in the dialog', async () => {
    mockApi({ ...base, 'DELETE /api/apps/app1': { status: 403, body: { error: { code: 'forbidden', message: 'Only the account owner can delete apps' } } } });
    renderApp(<App />, '/apps/app1/build');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Delete app' }));
    const dialog = screen.getByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Only the account owner can delete apps');
  });
});

describe('empty kinds', () => {
  test('say so in one sentence and still offer their New action', async () => {
    mockApi({ ...base, 'GET /api/apps/app1/forms': { body: [] }, 'GET /api/apps/app1/reports': { body: [] } });
    renderApp(<App />, '/apps/app1/build');
    expect(await screen.findByText(NO_FORMS)).toBeInTheDocument();
    expect(screen.getByText(NO_REPORTS)).toBeInTheDocument();
    expect(await screen.findByText('No automations yet.')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'New form' })).toHaveLength(2);
    expect(screen.getAllByRole('link', { name: 'New report' })).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'New automation' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New table' })).toBeInTheDocument();
  });

  test('an app with no tables says so in the Tables box, and has no table to make a form or report of', async () => {
    mockApi({ ...base, 'GET /api/apps/app1/tables': { body: [] }, 'GET /api/apps/app1/forms': { body: [] }, 'GET /api/apps/app1/reports': { body: [] } });
    renderApp(<App />, '/apps/app1/build');
    expect(await within(await screen.findByRole('region', { name: 'Tables' })).findByText(NO_TABLES)).toBeInTheDocument();
    expect(await screen.findByText(NO_FORMS_NO_TABLES)).toBeInTheDocument();
    expect(screen.getByText(NO_REPORTS_NO_TABLES)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New table' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'New table from a file' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'New form' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'New report' })).toBeNull();
  });
});

describe('example records', () => {
  test('are a box only while the app has some, with the notice and its button', async () => {
    mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 8 } } });
    renderApp(<App />, '/apps/app1/build');
    const examples = within(await screen.findByRole('region', { name: 'Example records' }));
    expect(examples.getByText(/came with example records/)).toBeInTheDocument();
    expect(examples.getByRole('button', { name: 'Remove the example records' })).toBeInTheDocument();
    const heads = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(heads.indexOf('Example records')).toBe(heads.indexOf('People and roles') + 1);
  });
});

describe('who may open it', () => {
  test('a role holder gets the answer the design pages give, and nothing of Build is read', async () => {
    mockApi({ ...base, ...memberApps });
    renderApp(<App />, '/apps/app1/build');
    expect(await screen.findByText("This page doesn't exist or you don't have access to it.")).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Build' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'New table' })).toBeNull();
    const asked = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(asked.some((u) => u.includes('/automations') || u.includes('/examples') || u.includes('/tables'))).toBe(false);
  });

  test('an app the person holds no place in is not there for them', async () => {
    mockApi({ ...base, 'GET /api/apps': { body: [] } });
    renderApp(<App />, '/apps/app1/build');
    expect(await screen.findByText("This app doesn't exist or you don't have access to it.")).toBeInTheDocument();
  });

  test('nothing is drawn or asked for while the apps list is being read', async () => {
    const gate = mockApiGated(base, ['GET /api/apps']);
    renderApp(<App />, '/apps/app1/build');
    await screen.findByRole('status');
    expect(screen.queryByRole('heading', { name: 'Build' })).toBeNull();
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/tables'))).toBe(false);
    await act(async () => { gate('GET /api/apps').release(); });
    expect(await screen.findByRole('heading', { level: 1, name: 'Build' })).toBeInTheDocument();
  });

  test('a paused account is told so, as the design pages tell it', async () => {
    mockApi({ ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', frozen: true }] } });
    renderApp(<App />, '/apps/app1/build');
    expect(await screen.findByRole('link', { name: 'Back to Shop' })).toHaveAttribute('href', '/apps/app1');
    expect(screen.queryByRole('button', { name: 'New table' })).toBeNull();
  });
});

describe('arriving', () => {
  test('from the report chooser\'s Save, the heading takes focus once and the marker is cleared', async () => {
    mockApi(base);
    renderApp(<><App /><Where /></>, '/');
    await screen.findByRole('heading', { name: 'Your apps' });
    await act(async () => where.to('/apps/app1/build', SAVED_HOME));
    await screen.findByRole('link', { name: 'Edit Load entry' });
    await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Build' })).toHaveFocus());
    await vi.waitFor(() => expect(where.state).toBeNull());
    expect(where.path).toBe('/apps/app1/build');
  });

  test('from the automation designer\'s Save, the marker is cleared at once and focus goes to the Automations heading once the section is drawn', async () => {
    const routes = { ...base, 'GET /api/apps/app1/automations': { body: summaries } };
    mockApi(routes);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderApp(<><App /><Where /></>, '/', client);
    await screen.findByRole('heading', { name: 'Your apps' });
    client.removeQueries({ queryKey: ['apps'] });
    const gate = mockApiGated(routes, ['GET /api/apps']);
    await act(async () => where.to('/apps/app1/build', SAVED_AUTOMATION));
    await vi.waitFor(() => expect(where.state).toBeNull());
    expect(where.path).toBe('/apps/app1/build');
    expect(screen.queryByRole('heading', { name: 'Automations' })).toBeNull();
    await act(async () => { gate('GET /api/apps').release(); });
    await screen.findByRole('group', { name: 'Add net to inventory, place 1 of 3' });
    await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Automations' })).toHaveFocus());
    expect(screen.getByRole('heading', { level: 1 })).not.toHaveFocus();
  });
});
