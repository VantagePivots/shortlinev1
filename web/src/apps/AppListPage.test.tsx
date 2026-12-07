import { screen } from '@testing-library/react';
import { AppListPage } from './AppListPage';
import { mockApi, owner, renderApp } from '../test-utils';

const apps = [{ id: 'app1', name: 'Shop' }, { id: 'app2', name: 'Barn' }];

test('the app list shows apps and hides New app from non-owners', async () => {
  mockApi({ 'GET /api/me': { body: { ...owner, isOwner: false } }, 'GET /api/apps': { body: apps } });
  renderApp(<AppListPage />);
  const shop = await screen.findByRole('link', { name: 'Shop' });
  expect(shop).toHaveAttribute('href', '/apps/app1');
  expect(screen.getByRole('link', { name: 'Barn' })).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'New app' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'People' })).not.toBeInTheDocument();
  // The account's people are read by the owner only.
  expect(fetchMock.mock.calls.map((c) => String(c[0]))).not.toContain('/api/account/members');
});

test('a member with no apps is told to ask for a role', async () => {
  mockApi({ 'GET /api/me': { body: { ...owner, isOwner: false } }, 'GET /api/apps': { body: [] } });
  renderApp(<AppListPage />);
  expect(await screen.findByText("You don't have a role in any app yet. Ask the account owner or an app's admin to give you one.")).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'New app' })).toBeNull();
});
