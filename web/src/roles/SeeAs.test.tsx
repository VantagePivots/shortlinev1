import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import { App } from '../App';
import { appReload } from '../auth/AuthProvider';
import { mockApi, mockApiHolding, owner, renderApp } from '../test-utils';
import { api } from '../api/client';
import { record, table } from '../tables/fixtures';
import { RecordGrid } from '../tables/RecordGrid';
import { roleRoutes } from './fixtures';
import { seeAs, seeAsHeader } from './seeAs';

const members = [
  { userId: 'u1', name: 'Ben Calaway', email: 'ben@example.com', pending: false, role: 'owner' },
  { userId: 'u-dana', name: 'Dana Reyes', email: 'dana@example.com', pending: false, role: 'role1' },
  { userId: 'u-miguel', name: 'Miguel Ortiz', email: 'miguel@example.com', pending: false, role: 'role1' },
];
const routes = { ...roleRoutes, 'GET /api/apps/app1/members': { body: members }, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } },
  'GET /api/apps/app1/forms': { body: [] }, 'GET /api/account/members': { body: [] } };
const headerOf = (path: string) => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith(path)).map((c) => new Headers(c[1]?.headers).get('x-shortline-see-as')).at(-1);
/** Seeing Shop as Shop crew, started by the owner (`u1`). */
const shopCrew = { appId: 'app1', appName: 'Shop', roleId: 'role1', roleName: 'Shop crew', userId: null, userName: null, people: [], by: 'u1' };

afterEach(() => { seeAs.stop(); });

test('requests carry the header only while seeing as a role, with the person when one is chosen', async () => {
  mockApi(routes);
  expect(seeAsHeader()).toEqual({});
  await api('GET', '/api/apps');
  expect(headerOf('/api/apps')).toBeNull();
  seeAs.start(shopCrew);
  expect(seeAsHeader()).toEqual({ 'x-shortline-see-as': 'app1/role1' });
  seeAs.as({ userId: 'u-miguel', name: 'Miguel Ortiz' });
  await api('GET', '/api/apps');
  expect(headerOf('/api/apps')).toBe('app1/role1/u-miguel');
  expect(JSON.parse(sessionStorage.getItem('shortline.seeAs')!)).toMatchObject({ roleId: 'role1', userId: 'u-miguel' });
  seeAs.stop();
  expect([seeAsHeader(), sessionStorage.getItem('shortline.seeAs')]).toEqual([{}, null]);
});

test('See the app as this role opens the app as the first person who holds it, under a banner, with nothing to change; Stop comes back to the roles', async () => {
  mockApi(routes);
  renderApp(<App />, '/apps/app1/roles');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'See the app as Shop crew' }));
  const banner = await screen.findByRole('region', { name: 'Seeing as a role' });
  expect(banner).toHaveTextContent('Seeing Shop as Shop crew, as Dana Reyes. Nothing in Shop can be changed until you stop.');
  // The app page, as its owner would never see it: no design control, although the apps list still says owner.
  expect(await screen.findByRole('heading', { level: 1, name: 'Shop' })).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Shop' })).toHaveFocus());
  expect([screen.queryByRole('button', { name: 'New table' }), screen.queryByRole('link', { name: 'Roles' })]).toEqual([null, null]);
  await waitFor(() => expect(headerOf('/api/apps/app1/tables')).toBe('app1/role1/u-dana'));
  // Another of its people, then yourself.
  const who = within(banner).getByLabelText('Seeing as');
  expect([...who.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Yourself', 'Dana Reyes', 'Miguel Ortiz']);
  await user.selectOptions(who, 'Miguel Ortiz');
  await waitFor(() => expect(headerOf('/api/apps/app1/tables')).toBe('app1/role1/u-miguel'));
  await user.selectOptions(who, 'Yourself');
  expect(banner).toHaveTextContent('Seeing Shop as Shop crew. Nothing in Shop can be changed until you stop.');
  await waitFor(() => expect(headerOf('/api/apps/app1/tables')).toBe('app1/role1'));
  await user.click(within(banner).getByRole('button', { name: 'Stop' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Roles' })).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Roles' })).toHaveFocus());
  expect(screen.queryByRole('region', { name: 'Seeing as a role' })).toBeNull();
  await waitFor(() => expect(headerOf('/api/apps/app1/roles')).toBeNull());
});

test('two of the role\'s people with one name are told apart by their emails in the Seeing as list', async () => {
  const twin = { userId: 'u-dana2', name: 'Dana Reyes', email: 'dana.r@example.com', pending: false, role: 'role1' };
  mockApi({ ...routes, 'GET /api/apps/app1/members': { body: [...members, twin] } });
  renderApp(<App />, '/apps/app1/roles');
  await userEvent.setup().click(await screen.findByRole('button', { name: 'See the app as Shop crew' }));
  const banner = await screen.findByRole('region', { name: 'Seeing as a role' });
  expect([...within(banner).getByLabelText('Seeing as').querySelectorAll('option')].map((o) => o.textContent))
    .toEqual(['Yourself', 'Dana Reyes (dana@example.com)', 'Miguel Ortiz', 'Dana Reyes (dana.r@example.com)']);
});

test('a role nobody holds is seen as yourself; while its people are read the button is held, and a failure is said on its line with nothing started', async () => {
  const gate = mockApiHolding({ ...routes, 'GET /api/apps/app1/members': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } },
    'GET /api/apps/app1/members');
  renderApp(<App />, '/apps/app1/roles');
  const user = userEvent.setup();
  const office = await screen.findByRole('button', { name: 'See the app as Office' });
  await user.click(office);
  expect(office).toHaveAttribute('aria-disabled', 'true');
  expect(office).toHaveFocus();
  gate.release();
  const line = office.closest('li')!;
  expect(await within(line).findByRole('alert')).toHaveTextContent('Someone else is changing this app. Try again.');
  expect([seeAs.current(), screen.queryByRole('region', { name: 'Seeing as a role' })]).toEqual([null, null]);
  expect(office).not.toHaveAttribute('aria-disabled');

  mockApi(routes);
  await user.click(office);
  const banner = await screen.findByRole('region', { name: 'Seeing as a role' });
  expect(banner).toHaveTextContent('Seeing Shop as Office. Nothing in Shop can be changed until you stop.');
  expect([...within(banner).getByLabelText('Seeing as').querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Yourself']);
  await waitFor(() => expect(headerOf('/api/apps/app1/tables')).toBe('app1/role2'));
});

test('a designer page reached by its address while seeing as a role is not there; the banner is on it, and on another app\'s pages', async () => {
  seeAs.start(shopCrew);
  mockApi({ ...routes, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'owner' }, { id: 'app2', name: 'Barn', role: 'owner' }] },
    'GET /api/apps/app2/tables': { body: [] }, 'GET /api/apps/app2/reports': { body: [] }, 'GET /api/apps/app2/forms': { body: [] }, 'GET /api/apps/app2/home': { body: { reportIds: [], version: 1 } } });
  const first = renderApp(<App />, '/apps/app1/people');
  expect(await screen.findByText("This page doesn't exist or you don't have access to it.")).toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Seeing as a role' })).toBeInTheDocument();
  const asked = fetchMock.mock.calls.map((c) => String(c[0]));
  expect([asked.includes('/api/apps/app1/members'), asked.includes('/api/apps/app1/roles')]).toEqual([false, false]);
  first.unmount();
  renderApp(<App />, '/apps/app2');
  expect(await screen.findByRole('region', { name: 'Seeing as a role' })).toHaveTextContent('Seeing Shop as Shop crew. Nothing in Shop can be changed until you stop.');
  // Another app is designed as ever: the server ignores the header there.
  expect(await screen.findByRole('button', { name: 'New table' })).toBeInTheDocument();
});

test('a role or person that is gone ends it: the page says so once and is back at the roles', async () => {
  seeAs.start({ ...shopCrew, userId: 'u-dana', userName: 'Dana Reyes' });
  const gone = { status: 409, body: { error: { code: 'conflict', message: 'The role or person you were seeing this app as is no longer there.' } } };
  mockApi({ ...routes, 'GET /api/apps/app1/tables': gone, 'GET /api/apps/app1/home': gone, 'GET /api/apps/app1/forms': gone, 'GET /api/apps/app1/reports': gone });
  renderApp(<App />, '/apps/app1');
  // The status is there, empty, from the moment seeing is drawn; the words come into it when the server's answer does.
  await waitFor(() => expect(screen.getByRole('status', { name: 'Seeing as a role' })).toHaveTextContent('The role or person you were seeing this app as is no longer there, so you are back to designing.'));
  // Shown where the band was, not only heard.
  expect(screen.getByRole('status', { name: 'Seeing as a role' })).toHaveClass('see-as-ended');
  expect(screen.getByRole('status', { name: 'Seeing as a role' })).not.toHaveClass('sr-only');
  expect(await screen.findByRole('heading', { level: 1, name: 'Roles' })).toBeInTheDocument();
  expect(seeAs.current()).toBeNull();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Roles' })).toHaveFocus());
  expect(screen.queryByRole('region', { name: 'Seeing as a role' })).toBeNull();
  // The words stand until the next page, and then no status of the banner's is left beside the page's own.
  await userEvent.setup().click(await screen.findByRole('link', { name: 'Back to Shop' }));
  expect(await screen.findByRole('button', { name: 'New table' })).toBeInTheDocument();
  expect(screen.queryByRole('status', { name: 'Seeing as a role' })).toBeNull();
});

test('seeing that ends because the designer no longer designs the app says so where the band was, and the page not there takes focus', async () => {
  seeAs.start({ ...shopCrew, userId: 'u-dana', userName: 'Dana Reyes' });
  const gone = { status: 409, body: { error: { code: 'conflict', message: ROLE_MESSAGES.seeAsGone } } };
  // Made a holder of a role in Shop meanwhile: the apps list says so.
  mockApi({ ...routes, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] },
    'GET /api/apps/app1/tables': gone, 'GET /api/apps/app1/home': gone, 'GET /api/apps/app1/forms': gone, 'GET /api/apps/app1/reports': gone });
  renderApp(<App />, '/apps/app1');
  const status = await screen.findByRole('status', { name: 'Seeing as a role' });
  await waitFor(() => expect(status).toHaveTextContent('You are no longer seeing Shop as Shop crew: you no longer design this app.'));
  expect(status).toHaveClass('see-as-ended');
  expect(seeAs.current()).toBeNull();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Not found' })).toHaveFocus());
});

test('a designer made a role holder meanwhile is never told they are back to designing: the words wait for a read of the apps after the ending', async () => {
  seeAs.start({ ...shopCrew, userId: 'u-dana', userName: 'Dana Reyes' });
  const gone = { status: 409, body: { error: { code: 'conflict', message: ROLE_MESSAGES.seeAsGone } } };
  // The apps list read while seeing says owner; read again after the ending, it says the designer holds a role.
  let appsReads = 0;
  const routesNow: Record<string, { status?: number; body?: unknown }> = { ...routes,
    'GET /api/apps/app1/tables': gone, 'GET /api/apps/app1/home': gone, 'GET /api/apps/app1/forms': gone, 'GET /api/apps/app1/reports': gone };
  fetchMock.mockResponse(async (req) => {
    const key = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    if (key === 'GET /api/apps') {
      appsReads += 1;
      return JSON.stringify([{ id: 'app1', name: 'Shop', role: appsReads === 1 ? 'owner' : 'member' }]);
    }
    // Answered once the apps list as read while seeing is in the cache.
    if (routesNow[key] === gone) await vi.waitFor(() => expect(appsReads).toBeGreaterThan(0));
    const hit = routesNow[key];
    return hit ? { status: hit.status ?? 200, body: JSON.stringify(hit.body ?? {}) } : { status: 404, body: '{}' };
  });
  const said: string[] = [];
  const watch = new MutationObserver(() => {
    const text = document.querySelector('[aria-label="Seeing as a role"][role="status"]')?.textContent ?? '';
    if (text !== '' && said.at(-1) !== text) said.push(text);
  });
  watch.observe(document.body, { subtree: true, childList: true, characterData: true });
  try {
    renderApp(<App />, '/apps/app1');
    const status = await screen.findByRole('status', { name: 'Seeing as a role' });
    await waitFor(() => expect(status).toHaveTextContent('You are no longer seeing Shop as Shop crew: you no longer design this app.'));
    expect(said.filter((text) => text.includes('back to designing'))).toEqual([]);
    expect(appsReads).toBeGreaterThan(1);
  } finally {
    watch.disconnect();
  }
});

test('a reload keeps it for this tab; signing out ends it', async () => {
  sessionStorage.setItem('shortline.seeAs', JSON.stringify(shopCrew));
  seeAs.subscribe(() => undefined)();        // any reader finds what the tab kept
  mockApi({ ...routes, 'POST /api/auth/logout': { status: 204 } });
  renderApp(<App />, '/apps/app1');
  expect(await screen.findByRole('region', { name: 'Seeing as a role' })).toHaveTextContent('Seeing Shop as Shop crew. Nothing in Shop can be changed until you stop.');
  await userEvent.setup().click(screen.getByRole('button', { name: 'Sign out' }));
  await waitFor(() => expect(sessionStorage.getItem('shortline.seeAs')).toBeNull());
});

test('what another person left seeing in the tab is not theirs: no banner, no header, and the app is designed as ever', async () => {
  sessionStorage.setItem('shortline.seeAs', JSON.stringify({ ...shopCrew, by: 'u-someone-else' }));
  mockApi(routes);
  renderApp(<App />, '/apps/app1');
  expect(await screen.findByRole('button', { name: 'New table' })).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Seeing as a role' })).toBeNull();
  expect([sessionStorage.getItem('shortline.seeAs'), headerOf('/api/apps/app1/tables')]).toEqual([null, null]);
});

test('while seeing, a record of a table the role truly may not change has no Save, and a change the server refuses says why', async () => {
  seeAs.start(shopCrew);
  const viewOnly = { ...table, access: { design: false, add: false, change: false, delete: false, export: false, readOnly: [] } };
  mockApi({ ...routes, 'GET /api/tables/t1': { body: viewOnly }, 'GET /api/tables/t1/records/r1': { body: record(1) },
    'GET /api/tables/t1/forms': { body: [{ id: 'default', tableId: 't1', name: 'All fields' }] } });
  const first = renderApp(<App />, '/tables/t1/records/r1');
  expect(await screen.findByText('Your role can view this record but not change it.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  first.unmount();

  mockApi({ ...routes, 'GET /api/tables/t1/records': { body: { items: [record(1)], nextCursor: null } },
    'PATCH /api/tables/t1/records/r1': { status: 403, body: { error: { code: 'forbidden', message: ROLE_MESSAGES.seeingAs } } } });
  renderApp(<RecordGrid table={table} />);
  const user = userEvent.setup();
  const year = await screen.findByLabelText('Year for record 1');
  await user.clear(year);
  await user.type(year, '2020{Enter}');
  expect(await screen.findByRole('alert')).toHaveTextContent('You are seeing this app as a role, so nothing can be changed.');
  expect(headerOf('/api/tables/t1/records/r1')).toBe('app1/role1');
  expect(screen.getByLabelText('Name for record 1')).toHaveValue('Tractor 1');
  // Sent again it would be refused again: no retry is offered, and leaving the cell sends nothing; the value typed stays.
  expect(screen.queryByRole('button', { name: 'Try saving again' })).toBeNull();
  await user.click(screen.getByLabelText('Name for record 1'));
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'PATCH')).toHaveLength(1);
  expect(screen.getByLabelText('Year for record 1')).toHaveValue('2020');
});

const seeing = { status: 403, body: { error: { code: 'forbidden', message: ROLE_MESSAGES.seeingAs } } };
const crewRights = { design: false, add: true, change: true, delete: true, export: true, readOnly: [] };

test('while seeing, a record shows what the role may do: Save says nothing can be changed, keeps what was typed and offers no Reload', async () => {
  seeAs.start(shopCrew);
  mockApi({ ...routes, 'GET /api/tables/t1': { body: { ...table, access: crewRights } }, 'GET /api/tables/t1/records/r1': { body: record(1) },
    'GET /api/tables/t1/forms': { body: [{ id: 'default', tableId: 't1', name: 'All fields' }] }, 'PATCH /api/tables/t1/records/r1': seeing,
    'DELETE /api/tables/t1/records/r1': seeing });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Name');
  expect(screen.queryByText('Your role can view this record but not change it.')).toBeNull();
  await user.clear(name);
  await user.type(name, 'Tractor one');
  const save = screen.getByRole('button', { name: 'Save' });
  await user.click(save);
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent(ROLE_MESSAGES.seeingAs);
  // Pressed again: the same words, said again, and still no Reload; what was typed stays.
  await user.click(save);
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  expect(screen.getByRole('alert')).toHaveTextContent(ROLE_MESSAGES.seeingAs);
  expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
  expect(screen.getByLabelText('Name')).toHaveValue('Tractor one');
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'PATCH')).toHaveLength(2);
  // Delete is there, as for the role's people, and refused in the same words.
  await user.click(screen.getByRole('button', { name: 'Delete' }));
  const question = screen.getByRole('alertdialog');
  await user.click(within(question).getByRole('button', { name: 'Delete' }));
  expect(await within(question).findByText(ROLE_MESSAGES.seeingAs)).toBeInTheDocument();
});

test('while seeing, a new record is offered to a role that may add; its Save says nothing can be changed and keeps what was typed', async () => {
  seeAs.start(shopCrew);
  mockApi({ ...routes, 'GET /api/tables/t1': { body: { ...table, access: crewRights } }, 'POST /api/tables/t1/records': seeing });
  renderApp(<App />, '/tables/t1/records/new');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Name');
  expect(screen.queryByText(ROLE_MESSAGES.cantAdd)).toBeNull();
  await user.type(name, 'Tractor 9');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(ROLE_MESSAGES.seeingAs);
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST')).toHaveLength(2));
  expect(await screen.findByRole('alert')).toHaveTextContent(ROLE_MESSAGES.seeingAs);
  expect(screen.queryByRole('button', { name: /^Reload/ })).toBeNull();
  expect(screen.getByLabelText('Name')).toHaveValue('Tractor 9');
});

test('Stop pressed on the app\'s Roles page, reached while seeing, puts focus on its heading', async () => {
  seeAs.start(shopCrew);
  mockApi(routes);
  renderApp(<App />, '/apps/app1/roles');
  expect(await screen.findByText("This page doesn't exist or you don't have access to it.")).toBeInTheDocument();
  const banner = screen.getByRole('region', { name: 'Seeing as a role' });
  await userEvent.setup().click(within(banner).getByRole('button', { name: 'Stop' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Roles' })).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Roles' })).toHaveFocus());
  expect(seeAs.current()).toBeNull();
});

test('a late answer that the role is gone, to a request of an earlier seeing, does not end the one after it', async () => {
  let release = () => undefined as void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const gone = JSON.stringify({ error: { code: 'conflict', message: ROLE_MESSAGES.seeAsGone } });
  fetchMock.mockResponse(async () => {
    await held;
    return { status: 409, body: gone };
  });
  seeAs.start(shopCrew);
  const late = api('GET', '/api/apps/app1/tables');
  // Stop, and see the app as another role, while the first request is still out.
  seeAs.stop();
  seeAs.start({ ...shopCrew, roleId: 'role2', roleName: 'Office' });
  release();
  await expect(late).rejects.toMatchObject({ code: 'conflict' });
  expect(seeAs.current()).toMatchObject({ roleId: 'role2' });
  // An answer to a request of this seeing ends it.
  await expect(api('GET', '/api/apps/app1/tables')).rejects.toMatchObject({ code: 'conflict' });
  expect(seeAs.current()).toBeNull();
});

test('starting, and choosing a person, is said once in the banner\'s status, not again as pages change', async () => {
  mockApi(routes);
  renderApp(<App />, '/apps/app1/roles');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'See the app as Shop crew' }));
  const status = await screen.findByRole('status', { name: 'Seeing as a role' });
  await waitFor(() => expect(status).toHaveTextContent('Seeing Shop as Shop crew, as Dana Reyes. Nothing in Shop can be changed until you stop.'));
  await user.selectOptions(within(screen.getByRole('region', { name: 'Seeing as a role' })).getByLabelText('Seeing as'), 'Miguel Ortiz');
  await waitFor(() => expect(status).toHaveTextContent('Seeing Shop as Shop crew, as Miguel Ortiz. Nothing in Shop can be changed until you stop.'));
  // Another page: the same status element, its words unchanged, so nothing is said again.
  await user.click(screen.getByRole('link', { name: 'Back to your apps' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Your apps' })).toBeInTheDocument();
  expect(screen.getByRole('status', { name: 'Seeing as a role' })).toBe(status);
  expect(status).toHaveTextContent('Seeing Shop as Shop crew, as Miguel Ortiz.');
});

test('the banner shows the whole sentence for a screen reader and, beside it, the short words a phone shows', async () => {
  seeAs.start({ ...shopCrew, userId: 'u-dana', userName: 'Dana Reyes' });
  mockApi(routes);
  renderApp(<App />, '/apps/app1');
  const banner = await screen.findByRole('region', { name: 'Seeing as a role' });
  const text = banner.querySelector('.see-as-text')!;
  expect(text.querySelector('.see-as-full')).toHaveTextContent(/^Seeing Shop as Shop crew, as Dana Reyes\. Nothing in Shop can be changed until you stop\.$/);
  const short = text.querySelector('.see-as-short')!;
  expect([short.textContent, short.getAttribute('aria-hidden')]).toEqual(['Seeing as Shop crew', 'true']);
});

test('Stop held by a leave question on another app\'s page: Stay keeps seeing and the page as they were; Leave stops it', async () => {
  seeAs.start(shopCrew);
  const barnTable = { ...table, appId: 'app2' };
  mockApi({ ...routes, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'owner' }, { id: 'app2', name: 'Barn', role: 'owner' }] },
    'GET /api/apps/app2/tables': { body: [barnTable] }, 'GET /api/tables/t1': { body: barnTable }, 'GET /api/tables/t1/records/r1': { body: record(1) },
    'GET /api/tables/t1/records': { body: { items: [record(1)], nextCursor: null } }, 'GET /api/tables/t1/forms': { body: [{ id: 'default', tableId: 't1', name: 'All fields' }] } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Name');
  await user.clear(name);
  await user.type(name, 'Tractor one');
  const banner = screen.getByRole('region', { name: 'Seeing as a role' });
  await user.click(within(banner).getByRole('button', { name: 'Stop' }));
  const question = await screen.findByRole('alertdialog');
  await user.click(within(question).getByRole('button', { name: 'Stay' }));
  expect(seeAs.current()).toMatchObject({ roleId: 'role1' });
  expect(screen.getByLabelText('Name')).toHaveValue('Tractor one');
  expect(screen.getByRole('region', { name: 'Seeing as a role' })).toBeInTheDocument();
  await user.click(within(screen.getByRole('region', { name: 'Seeing as a role' })).getByRole('button', { name: 'Stop' }));
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Leave' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Roles' })).toBeInTheDocument();
  expect(seeAs.current()).toBeNull();
});

const SIGNED_OUT = { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } };

test('the session ends and the same person signs in through the dialog: seeing goes on', async () => {
  seeAs.start(shopCrew);
  mockApi({ ...routes, 'GET /api/apps/app1/tables': SIGNED_OUT });
  renderApp(<App />, '/apps/app1');
  const dialog = await screen.findByRole('dialog', { name: 'Your session ended' });
  mockApi({ ...routes, 'POST /api/auth/login': { body: {} } });
  const user = userEvent.setup();
  await user.type(within(dialog).getByLabelText('Password'), 'correct horse 1');
  await user.click(within(dialog).getByRole('button', { name: 'Sign in' }));
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(seeAs.current()).toMatchObject({ roleId: 'role1', by: 'u1' });
  expect(screen.getByRole('region', { name: 'Seeing as a role' })).toBeInTheDocument();
  await waitFor(() => expect(headerOf('/api/apps/app1/tables')).toBe('app1/role1'));
});

test('the session ends and someone else signs in through the dialog: seeing ends before anything of the first is shown', async () => {
  const reload = vi.spyOn(appReload, 'to').mockImplementation(() => undefined);
  try {
    seeAs.start(shopCrew);
    mockApi({ ...routes, 'GET /api/apps/app1/tables': SIGNED_OUT });
    renderApp(<App />, '/apps/app1');
    const dialog = await screen.findByRole('dialog', { name: 'Your session ended' });
    mockApi({ 'POST /api/auth/login': { body: {} }, 'GET /api/me': { body: { ...owner, userId: 'u2', email: 'sam@example.com' } } });
    const user = userEvent.setup();
    const email = within(dialog).getByLabelText('Email');
    await user.clear(email);
    await user.type(email, 'sam@example.com');
    await user.type(within(dialog).getByLabelText('Password'), 'correct horse 1');
    await user.click(within(dialog).getByRole('button', { name: 'Sign in' }));
    await vi.waitFor(() => expect(reload).toHaveBeenCalledWith('/apps'));
    // Removed before the reload, so the page loaded for the next person has nothing of it.
    expect([seeAs.current(), sessionStorage.getItem('shortline.seeAs')]).toEqual([null, null]);
    expect(screen.queryByRole('region', { name: 'Seeing as a role' })).toBeNull();
  } finally {
    reload.mockRestore();
  }
});
