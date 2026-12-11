import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import type { AppMember } from '@tabulary/shared';
import { App } from '../App';
import { peopleKey } from '../people/api';
import { mockApi, mockApiGated, mockApiHolding, owner, renderApp } from '../test-utils';
import { roleRoutes } from './fixtures';
import { PEOPLE_ROLES_STALE, ROLE_BEING_READ } from './PeoplePage';

const members: AppMember[] = [
  { userId: 'u1', name: 'Ben Calaway', email: 'ben@example.com', pending: false, role: 'owner' },
  { userId: 'u-dana', name: 'Dana Reyes', email: 'dana@example.com', pending: false, role: 'admin' },
  { userId: 'u-miguel', name: 'Miguel Ortiz', email: 'miguel@example.com', pending: false, role: 'role1' },
  { userId: 'u-new', name: 'sam@example.com', email: 'sam@example.com', pending: true, role: null },
];
const routes = { ...roleRoutes, 'GET /api/apps/app1/members': { body: members } };
const PUT = 'PUT /api/apps/app1/members/u-new';
const sent = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'PUT').map((c) => [String(c[0]), JSON.parse(String(c[1]?.body))]);
const roleOf = (name: string) => screen.getByLabelText(`Role of ${name}`, { exact: true });

test('everyone in the account with their place in this app; the owner gives a role, App admin or none', async () => {
  mockApi(routes);
  renderApp(<App />, '/apps/app1/people');
  expect(await screen.findByRole('heading', { level: 1, name: 'People' })).toBeInTheDocument();
  expect(screen.getByText('The owner and App admins can change everything in this app. Everyone else needs a role to open it.')).toBeInTheDocument();
  const lines = await screen.findAllByRole('listitem');
  expect(lines.map((li) => within(li).getByRole('heading', { level: 2 }).textContent)).toEqual(['Ben Calaway', 'Dana Reyes', 'Miguel Ortiz', 'sam@example.com']);
  expect([within(lines[0]!).getByText('Owner'), within(lines[3]!).getByText('Invited')]).toHaveLength(2);
  expect(within(lines[0]!).queryByRole('combobox')).toBeNull();
  expect([...roleOf('Miguel Ortiz').querySelectorAll('option')].map((o) => o.textContent)).toEqual(['No role', 'Office', 'Shop crew', 'App admin']);
  expect([(roleOf('Dana Reyes') as HTMLSelectElement).value, (roleOf('Miguel Ortiz') as HTMLSelectElement).value, (roleOf('sam@example.com') as HTMLSelectElement).value]).toEqual(['admin', 'role1', '']);
  // An email is shown under a name, not under itself.
  expect([within(lines[2]!).queryByText('miguel@example.com') !== null, within(lines[3]!).getAllByText('sam@example.com')]).toEqual([true, [expect.anything()]]);
});

test('a choice is saved at once: the list is held and keeps focus while it is out, and the page then says what the person now has', async () => {
  const gate = mockApiHolding({ ...routes, [PUT]: { body: { ...members[3]!, role: 'role1' } } }, PUT);
  renderApp(<App />, '/apps/app1/people');
  const user = userEvent.setup();
  const select = await screen.findByLabelText('Role of sam@example.com');
  const status = within(screen.getByRole('main')).getByRole('status');
  expect(status).toBeEmptyDOMElement();
  await user.selectOptions(select, 'Shop crew');
  expect([select.getAttribute('aria-disabled'), document.activeElement]).toEqual(['true', select]);
  gate.release();
  await waitFor(() => expect(status).toHaveTextContent('sam@example.com now has the role Shop crew.'));
  expect(sent()).toEqual([['/api/apps/app1/members/u-new', { role: 'role1' }]]);
  expect(select).toHaveFocus();
});

test('a save that is refused puts the choice back and says why under its line, as a new alert each time', async () => {
  mockApi({ ...routes, [PUT]: { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { role: 'Choose App admin, a role of this app, or no role' } } } } });
  renderApp(<App />, '/apps/app1/people');
  const user = userEvent.setup();
  const select = await screen.findByLabelText('Role of sam@example.com');
  await user.selectOptions(select, 'Office');
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent('Not saved. Choose App admin, a role of this app, or no role');
  expect(select).toHaveValue('');
  await user.selectOptions(select, 'Office');
  await waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
});

test('an App admin gives roles and cannot give or take App admin; someone who may not design is told the page is not there', async () => {
  mockApi({ ...routes, 'GET /api/me': { body: { ...owner, userId: 'u-dana', isOwner: false } }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'admin' }] } });
  const first = renderApp(<App />, '/apps/app1/people');
  expect([...(await screen.findByLabelText('Role of Miguel Ortiz')).querySelectorAll('option')].map((o) => o.textContent)).toEqual(['No role', 'Office', 'Shop crew']);
  expect(screen.queryByLabelText('Role of Dana Reyes')).toBeNull();
  expect(within(screen.getAllByRole('listitem')[1]!).getByText('App admin')).toBeInTheDocument();
  first.unmount();
  fetchMock.mockClear();
  mockApi({ ...routes, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] } });
  renderApp(<App />, '/apps/app1/people');
  expect(await screen.findByText("This page doesn't exist or you don't have access to it.")).toBeInTheDocument();
  // Nothing of the app's design is asked for.
  const asked = fetchMock.mock.calls.map((c) => String(c[0]));
  expect([asked.includes('/api/apps/app1/members'), asked.includes('/api/apps/app1/roles')]).toEqual([false, false]);
});

test('a save that may go through again offers Try again under its line, held while it is out, and then says what was saved', async () => {
  const gate = mockApiGated({ ...routes, [PUT]: { body: { ...members[3]!, role: 'admin' } } }, [PUT]);
  const put = gate(PUT);
  put.after = { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } };
  put.release();
  renderApp(<App />, '/apps/app1/people');
  const user = userEvent.setup();
  const select = await screen.findByLabelText('Role of sam@example.com');
  await user.selectOptions(select, 'App admin');
  const line = screen.getAllByRole('listitem')[3]!;
  expect(await within(line).findByRole('alert')).toHaveTextContent('Not saved. Someone else is changing this app. Try again.');
  expect(select).toHaveValue('');
  const retry = within(line).getByRole('button', { name: 'Try again' });
  put.after = null;
  await user.click(retry);
  expect([retry.getAttribute('aria-disabled'), document.activeElement]).toEqual(['true', retry]);
  put.release();
  await waitFor(() => expect(within(screen.getByRole('main')).getByRole('status')).toHaveTextContent('sam@example.com is now an App admin.'));
  expect(sent()).toEqual([['/api/apps/app1/members/u-new', { role: 'admin' }], ['/api/apps/app1/members/u-new', { role: 'admin' }]]);
  expect(within(line).queryByRole('alert')).toBeNull();
  await vi.waitFor(() => expect(select).toHaveFocus());
});

test('the owner takes App admin away; the app\'s people are read again for the person pickers', async () => {
  mockApi({ ...routes, 'PUT /api/apps/app1/members/u-dana': { body: { ...members[1]!, role: null } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(peopleKey('app1'), []);
  renderApp(<App />, '/apps/app1/people', client);
  await userEvent.setup().selectOptions(await screen.findByLabelText('Role of Dana Reyes'), 'No role');
  await waitFor(() => expect(within(screen.getByRole('main')).getByRole('status')).toHaveTextContent('Dana Reyes now has no role in this app.'));
  expect(sent()).toEqual([['/api/apps/app1/members/u-dana', { role: null }]]);
  expect(client.getQueryState(peopleKey('app1'))?.isInvalidated).toBe(true);
});

test('with no roles yet the page says to make one first, and still offers No role and App admin', async () => {
  const noRoles = members.map((m) => (m.role === 'role1' ? { ...m, role: null } : m));
  mockApi({ ...routes, 'GET /api/apps/app1/roles': { body: [] }, 'GET /api/apps/app1/members': { body: noRoles } });
  renderApp(<App />, '/apps/app1/people');
  expect(await screen.findByText('Make a role first, then give it to people here.')).toBeInTheDocument();
  // A button of its own, on its own line, not a link inside the sentence.
  expect(screen.getByRole('link', { name: 'New role' })).toHaveAttribute('href', '/apps/app1/roles/new');
  expect(screen.getByRole('link', { name: 'New role' })).toHaveClass('button');
  expect(screen.getByText('Make a role first, then give it to people here.')).not.toContainElement(screen.getByRole('link', { name: 'New role' }));
  expect(screen.getByRole('link', { name: 'Roles' })).toHaveAttribute('href', '/apps/app1/roles');
  expect(screen.getByRole('link', { name: 'Back to Build' })).toHaveAttribute('href', '/apps/app1/build');
  expect([...(await screen.findByLabelText('Role of Miguel Ortiz')).querySelectorAll('option')].map((o) => o.textContent)).toEqual(['No role', 'App admin']);
});

test('people with the same name are told apart by their email', async () => {
  const twin: AppMember = { userId: 'u-dana2', name: 'Dana Reyes', email: 'dana.r@example.com', pending: false, role: null };
  mockApi({ ...routes, 'GET /api/apps/app1/members': { body: [...members, twin] } });
  renderApp(<App />, '/apps/app1/people');
  expect(await screen.findByLabelText('Role of Dana Reyes (dana@example.com)')).toHaveValue('admin');
  expect(screen.getByLabelText('Role of Dana Reyes (dana.r@example.com)')).toHaveValue('');
});

test('when the people cannot be read the page says why, and Try again reads them', async () => {
  const gate = mockApiGated(routes, ['GET /api/apps/app1/members']);
  const read = gate('GET /api/apps/app1/members');
  // The server's answer to a fault of its own.
  read.after = { status: 500, body: { error: { code: 'invalid', message: 'Something went wrong' } } };
  read.release();
  renderApp(<App />, '/apps/app1/people');
  expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
  read.after = null;
  const retry = screen.getByRole('button', { name: 'Try again' });
  await userEvent.setup().click(retry);
  expect(retry).toHaveAttribute('aria-disabled', 'true');
  read.release();
  expect(await screen.findByLabelText('Role of Miguel Ortiz')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'People' })).toHaveFocus());
});

const gets = (path: string) => fetchMock.mock.calls.filter((c) => (c[1]?.method ?? 'GET') === 'GET' && String(c[0]) === path).length;
const busy = { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } };
const withNine = members.map((m) => (m.userId === 'u-miguel' ? { ...m, role: 'role9' } : m));

test('a role the roles list has not read yet is never shown as No role: the line waits, held, until the roles are read again', async () => {
  const gate = mockApiGated({ ...routes, 'GET /api/apps/app1/members': { body: withNine } }, ['GET /api/apps/app1/roles']);
  const read = gate('GET /api/apps/app1/roles');
  read.release();
  renderApp(<App />, '/apps/app1/people');
  const select = await screen.findByLabelText('Role of Miguel Ortiz');
  expect([select.querySelector('option:checked')?.textContent, select.getAttribute('aria-disabled')]).toEqual(['Role being read...', 'true']);
  read.after = { body: [{ id: 'role2', name: 'Office', people: 1 }, { id: 'role1', name: 'Shop crew', people: 3 }, { id: 'role9', name: 'Mechanics', people: 1 }] };
  read.release();
  await waitFor(() => expect(select.querySelector('option:checked')?.textContent).toBe('Mechanics'));
  expect([select.getAttribute('aria-disabled'), gets('/api/apps/app1/roles')]).toEqual([null, 2]);
});

test('when the roles read again still lack it, the people are read again', async () => {
  const gate = mockApiGated({ ...routes, 'GET /api/apps/app1/members': { body: withNine } }, ['GET /api/apps/app1/members']);
  const read = gate('GET /api/apps/app1/members');
  read.release();
  renderApp(<App />, '/apps/app1/people');
  const select = await screen.findByLabelText('Role of Miguel Ortiz');
  expect(select.querySelector('option:checked')?.textContent).toBe('Role being read...');
  read.after = { body: members };
  read.release();
  await waitFor(() => expect(select).toHaveValue('role1'));
  expect([select.getAttribute('aria-disabled'), gets('/api/apps/app1/roles'), gets('/api/apps/app1/members')]).toEqual([null, 2, 2]);
});

test('a change made while that person\'s save is out is ignored', async () => {
  const gate = mockApiHolding({ ...routes, [PUT]: { body: { ...members[3]!, role: 'role2' } } }, PUT);
  renderApp(<App />, '/apps/app1/people');
  const select = await screen.findByLabelText('Role of sam@example.com');
  await userEvent.setup().selectOptions(select, 'Office');
  fireEvent.change(select, { target: { value: 'role1' } });
  expect(select).toHaveValue('role2');
  gate.release();
  await waitFor(() => expect(within(screen.getByRole('main')).getByRole('status')).toHaveTextContent('sam@example.com now has the role Office.'));
  expect(sent()).toEqual([['/api/apps/app1/members/u-new', { role: 'role2' }]]);
});

test('a role deleted meanwhile: the refusal reads the roles again, the role leaves the list, and there is nothing to try again', async () => {
  const gate = mockApiGated({ ...routes, [PUT]: { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { role: 'Choose App admin, a role of this app, or no role' } } } } },
    ['GET /api/apps/app1/roles']);
  const read = gate('GET /api/apps/app1/roles');
  read.release();
  renderApp(<App />, '/apps/app1/people');
  const select = await screen.findByLabelText('Role of sam@example.com');
  read.after = { body: [{ id: 'role1', name: 'Shop crew', people: 3 }] };
  read.release();
  await userEvent.setup().selectOptions(select, 'Office');
  const line = screen.getAllByRole('listitem')[3]!;
  expect(await within(line).findByRole('alert')).toHaveTextContent('Not saved. Choose App admin, a role of this app, or no role');
  await waitFor(() => expect([...select.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['No role', 'Shop crew', 'App admin']));
  expect([within(line).queryByRole('button', { name: 'Try again' }), gets('/api/apps/app1/roles')]).toEqual([null, 2]);
  expect(select).toHaveValue('');
});

test('the line over a stale page says which read failed', async () => {
  const gate = mockApiGated({ ...routes, [PUT]: { body: { ...members[3]!, role: 'role1' } } }, ['GET /api/apps/app1/roles']);
  const read = gate('GET /api/apps/app1/roles');
  read.release();
  renderApp(<App />, '/apps/app1/people');
  await userEvent.setup().selectOptions(await screen.findByLabelText('Role of sam@example.com'), 'Shop crew');
  read.after = busy;
  read.release();
  expect(await screen.findByRole('alert')).toHaveTextContent("The roles couldn't be read again, so the roles offered may be out of date. Someone else is changing this app. Try again.");
});

test('while the apps are read the page says it is loading and offers no way into design pages', async () => {
  const gate = mockApiGated(routes, ['GET /api/apps']);
  renderApp(<App />, '/apps/app1/people');
  await waitFor(() => expect(within(screen.getByRole('main')).getByRole('status')).toHaveTextContent('Loading people...'));
  expect(screen.queryByRole('link', { name: 'Roles' })).toBeNull();
  gate('GET /api/apps').release();
  expect(await screen.findByRole('link', { name: 'Roles' })).toBeInTheDocument();
});

test('after the apps could not be read, Try again puts focus on the page it draws', async () => {
  mockApi({ ...routes, 'GET /api/apps': busy });
  renderApp(<App />, '/apps/app1/people');
  const user = userEvent.setup();
  expect(await screen.findByRole('alert')).toHaveTextContent("Your apps couldn't be read");
  // A full tap tall, as every Try again is.
  expect(screen.getByRole('button', { name: 'Try again' })).toHaveClass('tap');
  mockApi(routes);
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'People' })).toHaveFocus());
  expect(await screen.findByLabelText('Role of Miguel Ortiz')).toBeInTheDocument();
});

test('a person who has left the account: their line goes, focus goes to the heading, and the page says so', async () => {
  const gate = mockApiGated({ ...routes, [PUT]: { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } }, ['GET /api/apps/app1/members']);
  const read = gate('GET /api/apps/app1/members');
  read.release();
  renderApp(<App />, '/apps/app1/people');
  const select = await screen.findByLabelText('Role of sam@example.com');
  read.after = { body: members.slice(0, 3) };
  read.release();
  await userEvent.setup().selectOptions(select, 'Office');
  await waitFor(() => expect(screen.queryByLabelText('Role of sam@example.com')).toBeNull());
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'People' })).toHaveFocus());
  expect(within(screen.getByRole('main')).getByRole('status')).toHaveTextContent('sam@example.com is no longer in this account.');
});

test('while Try again reads the roles again, the line over the page still names the roles', async () => {
  const gate = mockApiGated({ ...routes, [PUT]: { body: { ...members[3]!, role: 'role1' } } }, ['GET /api/apps/app1/roles']);
  const read = gate('GET /api/apps/app1/roles');
  read.release();
  renderApp(<App />, '/apps/app1/people');
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByLabelText('Role of sam@example.com'), 'Shop crew');
  read.after = busy;
  read.release();
  expect(await screen.findByRole('alert')).toHaveTextContent(`${PEOPLE_ROLES_STALE} Someone else is changing this app. Try again.`);
  read.after = null;
  const retry = screen.getByRole('button', { name: 'Try again' });
  await user.click(retry);
  expect(retry).toHaveAttribute('aria-disabled', 'true');
  expect(screen.getByRole('alert')).toHaveTextContent(`${PEOPLE_ROLES_STALE} Someone else is changing this app. Try again.`);
  read.release();
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
});

test('a role that neither the roles read again nor the people read again bring is said, with Try again that reads both once more', async () => {
  const mechanics = [{ id: 'role2', name: 'Office', people: 1 }, { id: 'role1', name: 'Shop crew', people: 3 }, { id: 'role9', name: 'Mechanics', people: 1 }];
  const gate = mockApiGated({ ...routes, 'GET /api/apps/app1/members': { body: withNine } }, ['GET /api/apps/app1/roles']);
  const read = gate('GET /api/apps/app1/roles');
  read.release();
  read.release();
  renderApp(<App />, '/apps/app1/people');
  const user = userEvent.setup();
  const select = await screen.findByLabelText('Role of Miguel Ortiz');
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(new RegExp(`^${PEOPLE_ROLES_STALE.replace(/[.()]/g, '\\$&')}$`));
  expect([select.querySelector('option:checked')?.textContent, gets('/api/apps/app1/roles'), gets('/api/apps/app1/members')]).toEqual([ROLE_BEING_READ, 2, 2]);
  const retry = within(alert.parentElement!).getByRole('button', { name: 'Try again' });
  expect(retry).toHaveClass('tap');
  read.after = { body: mechanics };
  await user.click(retry);
  expect(retry).toHaveAttribute('aria-disabled', 'true');
  await user.click(retry);
  read.release();
  await waitFor(() => expect(select.querySelector('option:checked')?.textContent).toBe('Mechanics'));
  expect([screen.queryByRole('alert'), gets('/api/apps/app1/roles'), gets('/api/apps/app1/members')]).toEqual([null, 3, 3]);
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'People' })).toHaveFocus());
});

test('a designer who lost their place while the page was open: the apps are read again, and the page is not there for them, its heading focused', async () => {
  const noAccess = { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this app" } } };
  const gate = mockApiHolding({ ...routes, 'GET /api/apps/app1/members': noAccess }, 'GET /api/apps/app1/members');
  renderApp(<App />, '/apps/app1/people');
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]) === '/api/apps/app1/members')).toBe(true));
  mockApi({ ...routes, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] }, 'GET /api/apps/app1/members': noAccess });
  gate.release();
  expect(await screen.findByText("This page doesn't exist or you don't have access to it.")).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Not found' })).toHaveFocus());
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});
