import { screen, waitFor } from '@testing-library/react';
import { AppListPage } from './AppListPage';
import { standing } from '../account/fixtures';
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

test('the owner of a paused account is offered no New app, and still sees the people of the account', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': { body: apps }, 'GET /api/account/members': { body: [] },
    'GET /api/account/standing': { body: standing({ state: 'paused', pausedWhy: 'trial' }) } });
  renderApp(<AppListPage />);
  expect(await screen.findByRole('link', { name: 'Shop' })).toBeVisible();
  expect(await screen.findByRole('heading', { name: 'People' })).toBeVisible();
  await waitFor(() => expect(screen.queryByRole('link', { name: 'New app' })).toBeNull());
});

test('a paused owner with no app is not told to use a New app that is not there', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [] }, 'GET /api/account/members': { body: [] },
    'GET /api/account/standing': { body: standing({ state: 'paused', pausedWhy: 'trial' }) } });
  renderApp(<AppListPage />);
  await screen.findByRole('heading', { name: 'People' });
  await waitFor(() => expect(screen.queryByText(/Use New app/)).toBeNull());
  expect(screen.queryByRole('link', { name: 'New app' })).toBeNull();
});

test('the owner of an account that is not paused is offered New app, and is told to use it when there is no app', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [] }, 'GET /api/account/members': { body: [] },
    'GET /api/account/standing': { body: standing() } });
  renderApp(<AppListPage />);
  expect(await screen.findByRole('link', { name: 'New app' })).toHaveAttribute('href', '/apps/new');
  expect(screen.getByText('You have no apps yet. Use New app to make your first one.')).toBeVisible();
});
