import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
beforeEach(() => window.localStorage.clear());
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
  await within(nav).findByRole('link', { name: 'Load entry' });
  // Forms, then reports, then tables; Build above All apps. No automations, roles or people.
  expect(names(nav)).toEqual([
    'Shop', 'All fields', 'Load entry', 'Loads by unit', 'Open orders', 'Equipment', 'Farm Units', 'Loads', 'Work Orders', 'Build', 'All apps']);
  expect(within(nav).getByRole('link', { name: 'Shop' })).toHaveAttribute('href', '/apps/app1');
  expect(within(nav).getByRole('link', { name: 'Loads' })).toHaveAttribute('href', `/tables/${loadsId}`);
  expect(within(nav).getByRole('link', { name: 'Load entry' })).toHaveAttribute('href', '/forms/f1');
  expect(within(nav).getByRole('link', { name: 'Open orders' })).toHaveAttribute('href', '/reports/rp2');
  expect(within(nav).getByRole('link', { name: 'Build' })).toHaveAttribute('href', '/apps/app1/build');
  for (const gone of ['Add net weight', 'Run log', 'Roles', 'People']) expect(within(nav).queryByRole('link', { name: gone })).not.toBeInTheDocument();
  expect(within(nav).getByRole('link', { name: 'All apps' })).toHaveAttribute('href', '/apps');
  expect(Array.from(nav.querySelectorAll('.rail-group')).map((g) => g.textContent)).toEqual(['Forms', 'Reports', 'Tables']);
  expect(within(nav).queryByText('Automations')).not.toBeInTheDocument();
  // On the app's own page the app is the page a person is on.
  expect(within(nav).getAllByRole('link').filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.textContent)).toEqual(['Shop']);
});

test('the rail asks for what the app page asks for, once: nothing is fetched twice', async () => {
  desk(true);
  mockApi(base);
  renderApp(<App />, '/apps/app1');
  await within(await rail()).findByRole('link', { name: 'Build' });
  for (const path of ['/api/apps/app1/tables', '/api/apps/app1/forms', '/api/apps/app1/reports']) {
    expect(asked(path)).toHaveLength(1);
  }
  expect(asked('/api/apps/app1/automations')).toHaveLength(0);
  expect(asked('/api/apps').filter((u) => u.endsWith('/api/apps'))).toHaveLength(1);
});

test('a member is offered no Build, and the rail does not ask for the automations', async () => {
  desk(true);
  mockApi({ ...base, 'GET /api/apps': { body: [{ ...shop, role: 'member' }] } });
  renderApp(<App />, '/apps/app1');
  const nav = await rail();
  await within(nav).findByRole('link', { name: 'Load entry' });
  expect(names(nav)).toEqual(['Shop', 'All fields', 'Load entry', 'Loads by unit', 'Open orders', 'Equipment', 'Farm Units', 'Loads', 'Work Orders', 'All apps']);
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

test.each([
  '/apps/app1/build', '/apps/app1/automations/runs', '/apps/app1/automations/new', '/apps/app1/roles', '/apps/app1/roles/new', '/apps/app1/people',
  '/apps/app1/home', '/apps/app1/import', `/tables/${loadsId}?fields=1`, `/tables/${loadsId}/forms/new`, `/tables/${loadsId}/reports/new`,
])('on %s, a page of Build, the Build link is the current page', async (path) => {
  desk(true);
  mockApi(base);
  renderApp(<App />, path);
  const nav = await rail();
  await within(nav).findByRole('link', { name: 'Open orders' });
  expect(within(nav).getAllByRole('link').filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.textContent)).toEqual(['Build']);
});

test('a table opened without ?fields=1 is the table, not Build', async () => {
  desk(true);
  mockApi(base);
  renderApp(<App />, `/tables/${loadsId}`);
  const nav = await rail();
  await within(nav).findByRole('link', { name: 'Open orders' });
  expect(within(nav).getAllByRole('link').filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.textContent)).toEqual(['Loads']);
});

test('a member who opens the Build address gets no Build link in the rail', async () => {
  desk(true);
  mockApi({ ...base, 'GET /api/apps': { body: [{ ...shop, role: 'member' }] } });
  renderApp(<App />, '/apps/app1/build');
  const nav = await rail();
  await within(nav).findByRole('link', { name: 'Open orders' });
  expect(within(nav).queryByRole('link', { name: 'Build' })).not.toBeInTheDocument();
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

  test('an import into a table marks that table; an import into a new table marks Build', async () => {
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
    expect(marked(nav)).toEqual(['Build']);
  });

  test('an automation being edited marks Build, and so does a role being edited', async () => {
    desk(true);
    mockApi(base);
    const first = renderApp(<AppRail />, '/automations/au1/edit', seeded(automationKey('au1'), { automation: { id: 'au1' }, table: view(loadsView.table), timeZone: 'UTC' }));
    let nav = await rail();
    await within(nav).findByRole('link', { name: 'Open orders' });
    expect(marked(nav)).toEqual(['Build']);
    first.unmount();
    renderApp(<AppRail />, '/roles/ro1/edit', seeded(roleKey('ro1'), { id: 'ro1', appId: 'app1' }));
    nav = await rail();
    await within(nav).findByRole('link', { name: 'Open orders' });
    expect(marked(nav)).toEqual(['Build']);
  });
});

describe('collapsing', () => {
  const toggle = (nav: HTMLElement, name: string) => within(nav).getByRole('button', { name });

  test('the menu button is open by default, names its action, and controls the rail body', async () => {
    desk(true);
    mockApi(base);
    renderApp(<App />, '/apps/app1');
    const nav = await rail();
    await within(nav).findByRole('link', { name: 'Load entry' });
    const button = toggle(nav, 'Collapse the menu');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(button.getAttribute('aria-controls')!)).not.toBeNull();
  });

  test('collapsing shows the open button, the app tile and one button for each group, and is remembered', async () => {
    desk(true);
    mockApi(base);
    const user = userEvent.setup();
    renderApp(<App />, '/apps/app1');
    const nav = await rail();
    await within(nav).findByRole('link', { name: 'Load entry' });
    await user.click(toggle(nav, 'Collapse the menu'));
    expect(window.localStorage.getItem('tabulary.rail')).toBe('closed');
    expect(nav).toHaveAttribute('data-rail', 'closed');
    const open = toggle(nav, 'Open the menu');
    expect(open).toHaveAttribute('aria-expanded', 'false');
    const tile = within(nav).getByRole('link', { name: 'Shop' });
    expect(tile).toHaveAttribute('href', '/apps/app1');
    expect(tile).toHaveAttribute('title', 'Shop');
    expect(tile).toHaveTextContent('S');
    expect(within(nav).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Open the menu', 'Forms', 'Reports', 'Tables']);
    // At the foot of the strip: Build, then All apps, each an icon link.
    const foot = within(nav).getAllByRole('link').map((a) => [a.getAttribute('aria-label'), a.getAttribute('href')]);
    expect(foot).toEqual([['Shop', '/apps/app1'], ['Build', '/apps/app1/build'], ['All apps', '/apps']]);
    expect(within(nav).getByRole('link', { name: 'Build' }).querySelector('svg')).not.toBeNull();
    expect(within(nav).getByRole('link', { name: 'All apps' }).querySelector('svg')).not.toBeNull();
    expect(within(nav).queryByRole('link', { name: 'Open orders' })).not.toBeInTheDocument();
    await user.click(open);
    expect(window.localStorage.getItem('tabulary.rail')).toBe('open');
    expect(within(nav).getByRole('link', { name: 'Open orders' })).toBeInTheDocument();
  });

  test('a stored choice of closed starts the rail collapsed; a failing store leaves it open', async () => {
    desk(true);
    mockApi(base);
    window.localStorage.setItem('tabulary.rail', 'closed');
    const first = renderApp(<App />, '/apps/app1');
    expect((await rail())).toHaveAttribute('data-rail', 'closed');
    first.unmount();
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    try {
      renderApp(<App />, '/apps/app1');
      const nav = await rail();
      expect(nav).toHaveAttribute('data-rail', 'open');
      await within(nav).findByRole('link', { name: 'Load entry' });
      await userEvent.setup().click(toggle(nav, 'Collapse the menu'));
      expect(nav).toHaveAttribute('data-rail', 'closed');
    } finally {
      spy.mockRestore();
      set.mockRestore();
    }
  });

  test('a group button opens its links as a pop-out; only one is open; Escape closes and returns focus', async () => {
    desk(true);
    window.localStorage.setItem('tabulary.rail', 'closed');
    mockApi(base);
    const user = userEvent.setup();
    renderApp(<App />, '/apps/app1');
    const nav = await rail();
    const reportsButton = await within(nav).findByRole('button', { name: 'Reports' });
    expect(reportsButton).toHaveAttribute('aria-expanded', 'false');
    await user.click(reportsButton);
    expect(reportsButton).toHaveAttribute('aria-expanded', 'true');
    const list = within(nav).getByRole('list', { name: 'Reports' });
    expect(within(list).getAllByRole('link').map((a) => a.textContent)).toEqual(['Loads by unit', 'Open orders']);
    await user.click(within(nav).getByRole('button', { name: 'Tables' }));
    expect(reportsButton).toHaveAttribute('aria-expanded', 'false');
    expect(within(nav).queryByRole('list', { name: 'Reports' })).not.toBeInTheDocument();
    expect(within(nav).getByRole('list', { name: 'Tables' })).toBeInTheDocument();
    await user.click(reportsButton);
    await user.keyboard('{Escape}');
    expect(reportsButton).toHaveAttribute('aria-expanded', 'false');
    expect(reportsButton).toHaveFocus();
  });

  test('Escape from inside the pop-out returns focus to its button; a click outside and a focus outside close it', async () => {
    desk(true);
    window.localStorage.setItem('tabulary.rail', 'closed');
    mockApi(base);
    const user = userEvent.setup();
    renderApp(<App />, '/apps/app1');
    const nav = await rail();
    const button = await within(nav).findByRole('button', { name: 'Forms' });
    await user.click(button);
    act(() => within(nav).getByRole('link', { name: 'Load entry' }).focus());
    await user.keyboard('{Escape}');
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await user.click(button);
    await user.click(document.body);
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await user.click(button);
    act(() => within(nav).getByRole('button', { name: 'Open the menu' }).focus());
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  test('following a link in the pop-out goes there and closes it', async () => {
    desk(true);
    window.localStorage.setItem('tabulary.rail', 'closed');
    mockApi(base);
    const user = userEvent.setup();
    renderApp(<App />, '/apps/app1');
    const nav = await rail();
    await user.click(await within(nav).findByRole('button', { name: 'Reports' }));
    await user.click(within(nav).getByRole('link', { name: 'Loads by unit' }));
    const after = await rail();
    await waitFor(() => expect(within(after).getByRole('button', { name: 'Reports' })).toHaveAttribute('data-here', 'true'));
    expect(within(after).queryByRole('list', { name: 'Reports' })).not.toBeInTheDocument();
    expect(after).toHaveAttribute('data-rail', 'closed');
  });

  test('the button of the group that holds the current page is marked', async () => {
    desk(true);
    window.localStorage.setItem('tabulary.rail', 'closed');
    mockApi(base);
    renderApp(<App />, '/reports/rp1');
    const nav = await rail();
    const reports = await within(nav).findByRole('button', { name: 'Reports' });
    await waitFor(() => expect(reports).toHaveAttribute('data-here', 'true'));
    expect(within(nav).getByRole('button', { name: 'Tables' })).not.toHaveAttribute('data-here');
  });

  test('group titles are labels, not links, and stand in the same markup as before', async () => {
    desk(true);
    mockApi(base);
    renderApp(<App />, '/apps/app1');
    const nav = await rail();
    await within(nav).findByRole('link', { name: 'Load entry' });
    expect(within(nav).queryByRole('link', { name: 'Tables' })).not.toBeInTheDocument();
    expect(within(nav).getByRole('list', { name: 'Tables' })).toBeInTheDocument();
    expect(nav.querySelectorAll('.rail-group svg')).toHaveLength(3);
    expect(within(nav).getByRole('link', { name: 'Build' }).querySelector('svg')).not.toBeNull();
  });
});

test('the Build link is current on the Build page and, in the collapsed strip, marks its icon link', async () => {
  desk(true);
  window.localStorage.setItem('tabulary.rail', 'closed');
  mockApi(base);
  renderApp(<App />, '/apps/app1/build');
  const nav = await rail();
  const build = await within(nav).findByRole('link', { name: 'Build' });
  expect(build).toHaveAttribute('aria-current', 'page');
  expect(within(nav).getByRole('link', { name: 'All apps' })).not.toHaveAttribute('aria-current');
});

test('a member has neither Build nor a Build icon in the collapsed strip, but All apps stays', async () => {
  desk(true);
  window.localStorage.setItem('tabulary.rail', 'closed');
  mockApi({ ...base, 'GET /api/apps': { body: [{ ...shop, role: 'member' }] } });
  renderApp(<App />, '/apps/app1');
  const nav = await rail();
  await within(nav).findByRole('link', { name: 'All apps' });
  expect(within(nav).queryByRole('link', { name: 'Build' })).not.toBeInTheDocument();
});
