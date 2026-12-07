import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import type { AppMember } from '@shortline/shared';
import { App } from '../App';
import { peopleKey } from '../people/api';
import { mockApi, mockApiGated, mockApiHolding, owner, renderApp } from '../test-utils';
import { roleRoutes } from './fixtures';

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
  const status = screen.getByRole('status');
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
  mockApi({ ...routes, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] } });
  renderApp(<App />, '/apps/app1/people');
  expect(await screen.findByText("This page doesn't exist or you don't have access to it.")).toBeInTheDocument();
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
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('sam@example.com is now an App admin.'));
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
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Dana Reyes now has no role in this app.'));
  expect(sent()).toEqual([['/api/apps/app1/members/u-dana', { role: null }]]);
  expect(client.getQueryState(peopleKey('app1'))?.isInvalidated).toBe(true);
});

test('with no roles yet the page says to make one first, and still offers No role and App admin', async () => {
  mockApi({ ...routes, 'GET /api/apps/app1/roles': { body: [] } });
  renderApp(<App />, '/apps/app1/people');
  expect(await screen.findByText('Make a role first, then give it to people here.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'New role' })).toHaveAttribute('href', '/apps/app1/roles/new');
  expect(screen.getByRole('link', { name: 'Roles' })).toHaveAttribute('href', '/apps/app1/roles');
  expect(screen.getByRole('link', { name: 'Back to Shop' })).toHaveAttribute('href', '/apps/app1');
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
  read.after = { status: 500, body: { error: { code: 'internal', message: 'Something went wrong. Try again.' } } };
  read.release();
  renderApp(<App />, '/apps/app1/people');
  expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Try again.');
  read.after = null;
  const retry = screen.getByRole('button', { name: 'Try again' });
  await userEvent.setup().click(retry);
  expect(retry).toHaveAttribute('aria-disabled', 'true');
  read.release();
  expect(await screen.findByLabelText('Role of Miguel Ortiz')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'People' })).toHaveFocus());
});
