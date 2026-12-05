import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppListPage } from './AppListPage';
import { mockApi, owner, renderApp } from '../test-utils';

test('the owner marks pending members and toggles a member as admin of an app', async () => {
  mockApi({
    'GET /api/me': { body: owner },
    'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] },
    'GET /api/account/members': {
      body: [
        { userId: 'u1', email: 'ben@example.com', isOwner: true, pending: false },
        { userId: 'u2', email: 'sam@example.com', isOwner: false, pending: true },
      ],
    },
    'GET /api/apps/app1/admins': { body: [] },
    'PUT /api/apps/app1/admins/u2': { status: 204, body: undefined },
  });
  renderApp(<AppListPage />);
  expect(await screen.findByRole('heading', { name: 'People' })).toBeInTheDocument();
  expect(await screen.findByText('Invited')).toBeInTheDocument();
  const box = await screen.findByLabelText('Admin of Shop');
  expect(box).not.toBeChecked();
  await userEvent.setup().click(box);
  await waitFor(() => expect(fetchMock.requests().some((r) => r.method === 'PUT' && r.url.endsWith('/api/apps/app1/admins/u2'))).toBe(true));
});

test('when an app\'s admin list fails to load, its checkboxes are disabled and the owner is told', async () => {
  mockApi({
    'GET /api/me': { body: owner },
    'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] },
    'GET /api/account/members': {
      body: [
        { userId: 'u1', email: 'ben@example.com', isOwner: true, pending: false },
        { userId: 'u2', email: 'sam@example.com', isOwner: false, pending: false },
      ],
    },
    'GET /api/apps/app1/admins': { status: 500, body: { error: { code: 'invalid', message: 'Something went wrong. Try again.' } } },
  });
  renderApp(<AppListPage />);
  expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load who administers Shop. Check your connection and try again.");
  expect(await screen.findByLabelText('Admin of Shop')).toBeDisabled();
});
