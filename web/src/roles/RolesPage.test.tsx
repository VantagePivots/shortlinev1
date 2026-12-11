import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, mockApiHolding, renderApp } from '../test-utils';
import { roleRoutes } from './fixtures';

/** The DELETE requests sent, by path. */
const deletes = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'DELETE').map((c) => String(c[0]));

test('the roles of an app with how many people hold each, App admin first, and the ways on from here', async () => {
  mockApi(roleRoutes);
  renderApp(<App />, '/apps/app1/roles');
  expect(await screen.findByRole('heading', { level: 1, name: 'Roles' })).toBeInTheDocument();
  const lines = await screen.findAllByRole('listitem');
  expect(lines.map((li) => li.textContent)).toEqual([
    expect.stringMatching(/^App admin.*Can change everything in this app\. Given on the People page\.$/), expect.stringMatching(/^Office.*1 person/), expect.stringMatching(/^Shop crew.*3 people/)]);
  expect(screen.getByRole('link', { name: 'Edit Shop crew' })).toHaveAttribute('href', '/roles/role1/edit');
  expect(screen.getByRole('link', { name: 'New role' })).toHaveAttribute('href', '/apps/app1/roles/new');
  expect(screen.getByRole('link', { name: 'People' })).toHaveAttribute('href', '/apps/app1/people');
  expect(screen.getByRole('link', { name: 'Back to Build' })).toHaveAttribute('href', '/apps/app1/build');
  expect(within(lines[0]!).queryByRole('button')).toBeNull();
});

test('deleting a role in use asks first, saying what becomes of its people; then the list is read again and focus is on the heading', async () => {
  mockApi({ ...roleRoutes, 'DELETE /api/roles/role1': { status: 204 } });
  renderApp(<App />, '/apps/app1/roles');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete Shop crew' }));
  const dialog = screen.getByRole('alertdialog', { name: 'Delete "Shop crew"? Its 3 people will have no role in this app and will not be able to open it. This can\'t be undone.' });
  mockApi({ ...roleRoutes, 'DELETE /api/roles/role1': { status: 204 }, 'GET /api/apps/app1/roles': { body: [{ id: 'role2', name: 'Office', people: 1 }] } });
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(screen.queryByRole('link', { name: 'Edit Shop crew' })).toBeNull());
  expect(deletes()).toEqual(['/api/roles/role1']);
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Roles' })).toHaveFocus());
});

test('an app with no roles says what a role is for; someone who may not design is told the page is not there', async () => {
  mockApi({ ...roleRoutes, 'GET /api/apps/app1/roles': { body: [] } });
  const first = renderApp(<App />, '/apps/app1/roles');
  expect(await screen.findByText('No roles yet. People who are not the owner or an App admin need a role to open this app.')).toBeInTheDocument();
  first.unmount();
  fetchMock.mockClear();
  mockApi({ ...roleRoutes, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] },
    'GET /api/apps/app1/roles': { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this app" } } } });
  renderApp(<App />, '/apps/app1/roles');
  expect(await screen.findByText("This page doesn't exist or you don't have access to it.")).toBeInTheDocument();
  expect(fetchMock.mock.calls.map((c) => String(c[0]))).not.toContain('/api/apps/app1/roles');
});

test('a role someone else deleted first is gone, which is what was asked: the list is read again; a one-person role and an empty one are asked about in their own words', async () => {
  mockApi({ ...roleRoutes, 'GET /api/apps/app1/roles': { body: [{ id: 'role2', name: 'Office', people: 1 }, { id: 'role3', name: 'Spare', people: 0 }, { id: 'role1', name: 'Shop crew', people: 3 }] } });
  renderApp(<App />, '/apps/app1/roles');
  const user = userEvent.setup();
  expect(await screen.findByText('No people')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Delete Spare' }));
  expect(screen.getByRole('alertdialog', { name: 'Delete "Spare"? This can\'t be undone.' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await user.click(screen.getByRole('button', { name: 'Delete Office' }));
  const dialog = screen.getByRole('alertdialog', { name: 'Delete "Office"? Its 1 person will have no role in this app and will not be able to open it. This can\'t be undone.' });
  mockApi({ ...roleRoutes, 'DELETE /api/roles/role2': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } },
    'GET /api/apps/app1/roles': { body: [{ id: 'role1', name: 'Shop crew', people: 3 }] } });
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(deletes()).toEqual(['/api/roles/role2']);
  expect(screen.queryByRole('link', { name: 'Edit Office' })).toBeNull();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Roles' })).toHaveFocus());
});

test('a list that could not be read again stays under the failure with Try again; once read, focus goes to the heading', async () => {
  mockApi({ ...roleRoutes, 'DELETE /api/roles/role1': { status: 204 } });
  renderApp(<App />, '/apps/app1/roles');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete Shop crew' }));
  // The delete goes through, and the list read after it fails.
  mockApi({ ...roleRoutes, 'DELETE /api/roles/role1': { status: 204 }, 'GET /api/apps/app1/roles': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  expect(await screen.findByRole('alert')).toHaveTextContent("The roles couldn't be read again, so this list may be out of date. Someone else is changing this app. Try again.");
  expect(deletes()).toEqual(['/api/roles/role1']);
  expect(screen.getByRole('link', { name: 'Edit Office' })).toBeInTheDocument();
  mockApi({ ...roleRoutes, 'GET /api/apps/app1/roles': { body: [{ id: 'role2', name: 'Office', people: 1 }] } });
  const again = screen.getByRole('button', { name: 'Try again' });
  await user.click(again);
  await waitFor(() => expect(screen.queryByRole('link', { name: 'Edit Shop crew' })).toBeNull());
  expect(screen.queryByRole('alert')).toBeNull();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Roles' })).toHaveFocus());
});

const noAccess = { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this app" } } };

test('a designer who lost their place while the page was open: the apps are read again, and the page is not there for them, its heading focused', async () => {
  const gate = mockApiHolding({ ...roleRoutes, 'GET /api/apps/app1/roles': noAccess }, 'GET /api/apps/app1/roles');
  renderApp(<App />, '/apps/app1/roles');
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]) === '/api/apps/app1/roles')).toBe(true));
  // Meanwhile given a role in Shop: the apps list says so when read again.
  mockApi({ ...roleRoutes, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] }, 'GET /api/apps/app1/roles': noAccess });
  gate.release();
  expect(await screen.findByText("This page doesn't exist or you don't have access to it.")).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Not found' })).toHaveFocus());
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

test('a roles read refused while the apps still say the reader designs the app says why, with no Try again that cannot work', async () => {
  mockApi({ ...roleRoutes, 'GET /api/apps/app1/roles': noAccess });
  renderApp(<App />, '/apps/app1/roles');
  expect(await screen.findByRole('alert')).toHaveTextContent("You don't have access to this app");
  await vi.waitFor(() => expect(fetchMock.mock.calls.filter((c) => String(c[0]) === '/api/apps')).toHaveLength(2));
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

test('the roles of an app that is gone: the app is not found', async () => {
  mockApi({ ...roleRoutes, 'GET /api/apps/app1/roles': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<App />, '/apps/app1/roles');
  expect(await screen.findByText("This app doesn't exist or you don't have access to it.")).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});
