import { act, screen, waitFor, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import type { AppDef, AppFormSummary, AutomationSummary, TableDef } from '@tabulary/shared';
import { App } from '../App';
import { automationKey } from '../automations/api';
import { importKey } from '../import/api';
import { roleKey } from '../roles/api';
import { AppRail } from './AppRail';
import { loadsView, appTables } from '../reports/fixtures';
import { mockApi, mockApiHolding, owner, renderApp } from '../test-utils';

const original = window.matchMedia;
function desk(matches: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: matches && query === '(min-width: 1024px)', media: query, addEventListener: () => {}, removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}
afterEach(() => {
  window.matchMedia = original;
});

const view = (table: TableDef) => ({ ...table, access: { design: true, add: true, change: true, delete: true, export: true, readOnly: [] } });
const forms: AppFormSummary[] = [
  { id: 'default', tableId: 't12', name: 'All fields', tableName: 'Loads' },
  { id: 'f1', tableId: 't12', name: 'Load entry', tableName: 'Loads' },
];
const reports = [
  { id: 'rp1', tableId: 't12', name: 'Loads by unit', kind: 'summary', columns: [], uses: [], tableName: 'Loads' },
  { id: 'rp2', tableId: 't20', name: 'Open orders', kind: 'list', columns: [], uses: [], tableName: 'Work Orders' },
];
const automations: AutomationSummary[] = [
  { id: 'au1', tableId: 't12', tableName: 'Loads', name: 'Add net weight', trigger: 'added', enabled: true, offReason: null, failedInARow: 0 },
];
const shop: AppDef = { id: 'app1', name: 'Shop', role: 'owner' };
const loadsId = loadsView.table.id;
const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [shop] }, 'GET /api/account/members': { body: [] },
  'GET /api/apps/app1/tables': { body: appTables.map(view) }, 'GET /api/apps/app1/forms': { body: forms },
  'GET /api/apps/app1/reports': { body: reports }, 'GET /api/apps/app1/automations': { body: automations },
  'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } },
  [`GET /api/tables/${loadsId}`]: { body: view(loadsView.table) }, [`GET /api/tables/${loadsId}/records`]: { body: { items: [], nextCursor: null } },
  [`GET /api/tables/${loadsId}/records/9`]: { status: 404 },
  'GET /api/reports/rp1': { body: loadsView }, 'GET /api/reports/rp1/run': { status: 404 },
};
const rail = () => screen.findByRole('navigation', { name: 'This app' });
const names = (nav: HTMLElement) => within(nav).getAllByRole('link').map((a) => a.textContent);
const asked = (part: string) => fetchMock.mock.calls.map((c) => `${(c[1] as RequestInit | undefined)?.method ?? 'GET'} ${String(c[0])}`).filter((u) => u.includes(part));

test('on the app page the rail names the app and lists what the page lists, for a person who designs it', async () => {
  desk(true);
  mockApi(base);
  renderApp(<App />, '/apps/app1');
  const nav = await rail();
  await within(nav).findByRole('link', { name: 'Add net weight' });
  expect(names(nav)).toEqual([
    'Shop', 'Equipment', 'Farm Units', 'Loads', 'Work Orders', 'All fields', 'Load entry', 'Loads by unit', 'Open orders',
    'Add net weight', 'Run log', 'Roles', 'People', 'All apps']);
  expect(within(nav).getByRole('link', { name: 'Shop' })).toHaveAttribute('href', '/apps/app1');
  expect(within(nav).getByRole('link', { name: 'Loads' })).toHaveAttribute('href', `/tables/${loadsId}`);
  expect(within(nav).getByRole('link', { name: 'Load entry' })).toHaveAttribute('href', '/forms/f1');
  expect(within(nav).getByRole('link', { name: 'Open orders' })).toHaveAttribute('href', '/reports/rp2');
  expect(within(nav).getByRole('link', { name: 'Add net weight' })).toHaveAttribute('href', '/automations/au1/edit');
  expect(within(nav).getByRole('link', { name: 'Run log' })).toHaveAttribute('href', '/apps/app1/automations/runs');
  expect(within(nav).getByRole('link', { name: 'Roles' })).toHaveAttribute('href', '/apps/app1/roles');
  expect(within(nav).getByRole('link', { name: 'People' })).toHaveAttribute('href', '/apps/app1/people');
  expect(within(nav).getByRole('link', { name: 'All apps' })).toHaveAttribute('href', '/apps');
  for (const group of ['Tables', 'Forms', 'Reports', 'Automations']) expect(within(nav).getByText(group)).toBeInTheDocument();
  // On the app's own page the app is the page a person is on.
  expect(within(nav).getAllByRole('link').filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.textContent)).toEqual(['Shop']);
});

test('the rail asks for what the app page asks for, once: nothing is fetched twice', async () => {
  desk(true);
  mockApi(base);
  renderApp(<App />, '/apps/app1');
  await within(await rail()).findByRole('link', { name: 'Add net weight' });
  for (const path of ['/api/apps/app1/tables', '/api/apps/app1/forms', '/api/apps/app1/reports', '/api/apps/app1/automations']) {
    expect(asked(path)).toHaveLength(1);
  }
  expect(asked('/api/apps').filter((u) => u.endsWith('/api/apps'))).toHaveLength(1);
});

test('a member is offered no automations, roles or people, and the rail does not ask for the automations', async () => {
  desk(true);
  mockApi({ ...base, 'GET /api/apps': { body: [{ ...shop, role: 'member' }] } });
  renderApp(<App />, '/apps/app1');
  const nav = await rail();
  await within(nav).findByRole('link', { name: 'Load entry' });
  expect(names(nav)).toEqual(['Shop', 'Equipment', 'Farm Units', 'Loads', 'Work Orders', 'All fields', 'Load entry', 'Loads by unit', 'Open orders', 'All apps']);
  expect(within(nav).queryByText('Automations')).not.toBeInTheDocument();
  expect(asked('/api/apps/app1/automations')).toHaveLength(0);
});

test('forms are listed only for tables the person may add records to, as on the app page', async () => {
  desk(true);
  const readOnly = { ...view(loadsView.table), access: { design: false, add: false, change: false, delete: false, export: true, readOnly: [] } };
  mockApi({ ...base, 'GET /api/apps': { body: [{ ...shop, role: 'member' }] }, 'GET /api/apps/app1/tables': { body: [readOnly] } });
  renderApp(<App />, '/apps/app1');
  const nav = await rail();
  await within(nav).findByRole('link', { name: 'Loads' });
  expect(within(nav).queryByText('Forms')).not.toBeInTheDocument();
  expect(within(nav).queryByRole('link', { name: 'Load entry' })).not.toBeInTheDocument();
});

test('on a table the app is found from the table the page loads, and the table is current', async () => {
  desk(true);
  mockApi(base);
  renderApp(<App />, `/tables/${loadsId}`);
  const nav = await rail();
  await within(nav).findByRole('link', { name: 'Open orders' });
  expect(within(nav).getAllByRole('link').filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.textContent)).toEqual(['Loads']);
  // The table is read once, by the page; the rail only watches what the page loaded.
  expect(asked(`/api/tables/${loadsId}`).filter((u) => u.endsWith(`/api/tables/${loadsId}`))).toHaveLength(1);
});

test('on a report the report is current; on a form the form', async () => {
  desk(true);
  mockApi({ ...base, 'GET /api/forms/f1': { body: { form: { ...forms[1]!, fields: [] }, table: view(loadsView.table), timeZone: 'UTC' } } });
  const first = renderApp(<App />, '/reports/rp1');
  let nav = await rail();
  await within(nav).findByRole('link', { name: 'Open orders' });
  expect(within(nav).getAllByRole('link').filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.textContent)).toEqual(['Loads by unit']);
  first.unmount();
  renderApp(<App />, '/forms/f1');
  nav = await rail();
  await within(nav).findByRole('link', { name: 'Open orders' });
  expect(within(nav).getAllByRole('link').filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.textContent)).toEqual(['Load entry']);
});

test('on the run log, roles and people the matching link is current', async () => {
  desk(true);
  mockApi(base);
  for (const [path, link] of [['/apps/app1/automations/runs', 'Run log'], ['/apps/app1/roles', 'Roles'], ['/apps/app1/people', 'People']] as const) {
    const shown = renderApp(<App />, path);
    const nav = await rail();
    await within(nav).findByRole('link', { name: 'Open orders' });
    expect(within(nav).getAllByRole('link').filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.textContent)).toEqual([link]);
    shown.unmount();
  }
});

test('while the page is still finding out its app the rail holds its place, empty and marked busy, then fills', async () => {
  desk(true);
  const gate = mockApiHolding(base, `GET /api/tables/${loadsId}`);
  renderApp(<App />, `/tables/${loadsId}`);
  const nav = await rail();
  expect(nav).toHaveAttribute('aria-busy', 'true');
  expect(within(nav).queryAllByRole('link')).toHaveLength(0);
  await act(async () => gate.release());
  await within(nav).findByRole('link', { name: 'Open orders' });
  await waitFor(() => expect(nav).not.toHaveAttribute('aria-busy', 'true'));
});

test('a table that is not there has no rail once the page says so', async () => {
  desk(true);
  mockApi({ ...base, [`GET /api/tables/${loadsId}`]: { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<App />, `/tables/${loadsId}`);
  await screen.findByRole('heading', { name: 'Not found' });
  await waitFor(() => expect(screen.queryByRole('navigation', { name: 'This app' })).not.toBeInTheDocument());
});

test('under desk width there is no rail at all, and the page is as it was', async () => {
  desk(false);
  mockApi(base);
  renderApp(<App />, '/apps/app1');
  await screen.findByRole('heading', { level: 1, name: /Shop/ });
  await screen.findByRole('link', { name: 'Fill in Load entry' });
  expect(screen.queryByRole('navigation', { name: 'This app' })).not.toBeInTheDocument();
  expect(document.querySelector('.rail')).toBeNull();
});

test('where matchMedia is missing there is no rail', async () => {
  // @ts-expect-error a browser without matchMedia
  window.matchMedia = undefined;
  mockApi(base);
  renderApp(<App />, '/apps/app1');
  await screen.findByRole('heading', { level: 1, name: /Shop/ });
  expect(screen.queryByRole('navigation', { name: 'This app' })).not.toBeInTheDocument();
});

test.each(['/account', '/apps', '/signin'])('%s has no rail at desk width', async (path) => {
  desk(true);
  mockApi({ ...base, 'GET /api/account': { body: {} } });
  renderApp(<App />, path);
  await waitFor(() => expect(document.querySelector('main')?.textContent).not.toBe(''));
  expect(screen.queryByRole('navigation', { name: 'This app' })).not.toBeInTheDocument();
});

describe('pages that take their app from what they loaded', () => {
  const seeded = (key: readonly unknown[], data: unknown) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(key, data);
    return client;
  };
  const marked = (nav: HTMLElement) => within(nav).getAllByRole('link').filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.textContent);

  test('an import into a table marks that table; an import into a new table marks nothing', async () => {
    desk(true);
    mockApi(base);
    const into = { id: 'i1', appId: 'app1', target: { kind: 'table', tableId: loadsId, tableName: 'Loads', fields: [], cannot: [] } };
    const first = renderApp(<AppRail />, '/imports/i1', seeded(importKey('i1'), into));
    const nav1 = await rail();
    await within(nav1).findByRole('link', { name: 'Open orders' });
    expect(marked(nav1)).toEqual(['Loads']);
    first.unmount();
    renderApp(<AppRail />, '/imports/i2', seeded(importKey('i2'), { ...into, id: 'i2', target: { kind: 'new' } }));
    const nav = await rail();
    await within(nav).findByRole('link', { name: 'Open orders' });
    expect(marked(nav)).toEqual([]);
  });

  test('an automation being edited is marked, and a role being edited marks Roles', async () => {
    desk(true);
    mockApi(base);
    const first = renderApp(<AppRail />, '/automations/au1/edit', seeded(automationKey('au1'), { automation: { id: 'au1' }, table: view(loadsView.table), timeZone: 'UTC' }));
    let nav = await rail();
    await within(nav).findByRole('link', { name: 'Add net weight' });
    expect(marked(nav)).toEqual(['Add net weight']);
    first.unmount();
    renderApp(<AppRail />, '/roles/ro1/edit', seeded(roleKey('ro1'), { id: 'ro1', appId: 'app1' }));
    nav = await rail();
    await within(nav).findByRole('link', { name: 'Open orders' });
    expect(marked(nav)).toEqual(['Roles']);
  });
});
