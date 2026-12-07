import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppListPage } from './AppListPage';
import { mockApi, owner, renderApp } from '../test-utils';

test('the owner sees who is in the account and who is still invited, with the way to each app\'s people', async () => {
  mockApi({
    'GET /api/me': { body: owner },
    'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] },
    'GET /api/account/members': {
      body: [
        { userId: 'u1', email: 'ben@example.com', isOwner: true, pending: false },
        { userId: 'u2', email: 'sam@example.com', isOwner: false, pending: true },
      ],
    },
  });
  renderApp(<AppListPage />);
  expect(await screen.findByRole('heading', { name: 'People' })).toBeInTheDocument();
  expect(await screen.findByText('Invited')).toBeInTheDocument();
  expect(screen.queryByLabelText('Admin of Shop')).toBeNull();
  expect(screen.getByRole('link', { name: 'People of Shop' })).toHaveAttribute('href', '/apps/app1/people');
});

test('an invitation carries the name typed with it', async () => {
  mockApi({
    'GET /api/me': { body: owner },
    'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] },
    'GET /api/account/members': { body: [{ userId: 'u1', email: 'ben@example.com', isOwner: true, pending: false }] },
    'POST /api/account/invites': { status: 201, body: { ok: true } },
  });
  renderApp(<AppListPage />);
  const user = userEvent.setup();
  const sent = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => JSON.parse(String(c[1]?.body)));
  await user.type(await screen.findByLabelText('Name'), 'Miguel Ortiz');
  await user.type(screen.getByLabelText('Invite by email'), 'miguel@example.com');
  await user.click(screen.getByRole('button', { name: 'Invite' }));
  expect(await screen.findByText('Invitation sent to miguel@example.com.')).toBeInTheDocument();
  expect(screen.getByLabelText('Name')).toHaveValue('');
  await user.type(screen.getByLabelText('Invite by email'), 'rosa@example.com');
  await user.click(screen.getByRole('button', { name: 'Invite' }));
  await waitFor(() => expect(sent()).toEqual([{ email: 'miguel@example.com', name: 'Miguel Ortiz' }, { email: 'rosa@example.com' }]));
});
