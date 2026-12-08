import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppListPage } from './AppListPage';
import { mockApi, owner, renderApp } from '../test-utils';

const apps = [{ id: 'app1', name: 'Shop' }, { id: 'app2', name: 'Barn' }];

test('the app list shows apps and hides New app from non-owners', async () => {
  mockApi({ 'GET /api/me': { body: { ...owner, isOwner: false } }, 'GET /api/apps': { body: apps } });
  renderApp(<AppListPage />);
  const shop = await screen.findByRole('link', { name: 'Shop' });
  expect(shop).toHaveAttribute('href', '/apps/app1');
  expect(screen.getByRole('link', { name: 'Barn' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'New app' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'People' })).not.toBeInTheDocument();
  // The account's people are read by the owner only.
  expect(fetchMock.mock.calls.map((c) => String(c[0]))).not.toContain('/api/account/members');
});

test('creating an app with a taken name shows the conflict message by the name box', async () => {
  mockApi({
    'GET /api/me': { body: owner },
    'GET /api/apps': { body: apps },
    'GET /api/account/members': { body: [{ userId: 'u1', email: 'ben@example.com', isOwner: true, pending: false }] },
    'POST /api/apps': { status: 409, body: { error: { code: 'conflict', message: 'An app named "Shop" already exists' } } },
  });
  renderApp(<AppListPage />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'New app' }));
  const name = screen.getByLabelText('App name');
  await user.type(name, 'Shop');
  await user.click(screen.getByRole('button', { name: 'Create' }));
  const message = await screen.findByText('An app named "Shop" already exists');
  expect(name).toHaveAccessibleDescription('An app named "Shop" already exists');
  expect(message.id).toBe(name.getAttribute('aria-describedby'));
});

test('a member with no apps is told to ask for a role', async () => {
  mockApi({ 'GET /api/me': { body: { ...owner, isOwner: false } }, 'GET /api/apps': { body: [] } });
  renderApp(<AppListPage />);
  expect(await screen.findByText("You don't have a role in any app yet. Ask the account owner or an app's admin to give you one.")).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'New app' })).toBeNull();
});
