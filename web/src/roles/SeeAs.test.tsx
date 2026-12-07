import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import { App } from '../App';
import { mockApi, mockApiHolding, renderApp } from '../test-utils';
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
  expect(banner).toHaveTextContent('Seeing Shop as Shop crew, as Dana Reyes. Nothing can be changed.');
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
  expect(banner).toHaveTextContent('Seeing Shop as Shop crew. Nothing can be changed.');
  await waitFor(() => expect(headerOf('/api/apps/app1/tables')).toBe('app1/role1'));
  await user.click(within(banner).getByRole('button', { name: 'Stop' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Roles' })).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Roles' })).toHaveFocus());
  expect(screen.queryByRole('region', { name: 'Seeing as a role' })).toBeNull();
  await waitFor(() => expect(headerOf('/api/apps/app1/roles')).toBeNull());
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
  expect(banner).toHaveTextContent('Seeing Shop as Office. Nothing can be changed.');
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
  first.unmount();
  renderApp(<App />, '/apps/app2');
  expect(await screen.findByRole('region', { name: 'Seeing as a role' })).toHaveTextContent('Seeing Shop as Shop crew.');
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
  expect(await screen.findByRole('heading', { level: 1, name: 'Roles' })).toBeInTheDocument();
  expect(seeAs.current()).toBeNull();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Roles' })).toHaveFocus());
  expect(screen.queryByRole('region', { name: 'Seeing as a role' })).toBeNull();
  // The words stand until the next page, and then no status of the banner's is left beside the page's own.
  await userEvent.setup().click(await screen.findByRole('link', { name: 'Back to Shop' }));
  expect(await screen.findByRole('button', { name: 'New table' })).toBeInTheDocument();
  expect(screen.queryByRole('status', { name: 'Seeing as a role' })).toBeNull();
});

test('a reload keeps it for this tab; signing out ends it', async () => {
  sessionStorage.setItem('shortline.seeAs', JSON.stringify(shopCrew));
  seeAs.subscribe(() => undefined)();        // any reader finds what the tab kept
  mockApi({ ...routes, 'POST /api/auth/logout': { status: 204 } });
  renderApp(<App />, '/apps/app1');
  expect(await screen.findByRole('region', { name: 'Seeing as a role' })).toHaveTextContent('Seeing Shop as Shop crew. Nothing can be changed.');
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

test('while seeing, a record of a table the role may not change has no Save, and a change the server refuses says why', async () => {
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
});
