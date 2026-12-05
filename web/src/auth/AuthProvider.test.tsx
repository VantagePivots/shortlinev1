import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider, useAuth } from './AuthProvider';
import { App } from '../App';
import { api } from '../api/client';
import { mockApi, owner, renderApp } from '../test-utils';

function RefreshButton() {
  const { me, refresh } = useAuth();
  return (
    <>
      <p>{me ? `Signed in as ${me.email}` : 'Nobody'}</p>
      <button type="button" onClick={() => void refresh()}>Refresh</button>
    </>
  );
}

test('refresh clears the previous user\'s cached data before loading who is signed in', async () => {
  mockApi({ 'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['apps'], [{ id: 'old', name: 'Someone else\'s app' }]);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AuthProvider><RefreshButton /></AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText('Nobody');
  expect(client.getQueryData(['apps'])).toBeDefined();

  mockApi({ 'GET /api/me': { body: { ...owner, email: 'sam@example.com' } } });
  await userEvent.setup().click(screen.getByRole('button', { name: 'Refresh' }));
  expect(await screen.findByText('Signed in as sam@example.com')).toBeInTheDocument();
  expect(client.getQueryData(['apps'])).toBeUndefined();
  expect(client.getQueryCache().getAll()).toHaveLength(0);
});

test('a server error from /api/me shows the message and Try again, not the sign-in page', async () => {
  mockApi({ 'GET /api/me': { status: 500, body: { error: { code: 'invalid', message: 'Something went wrong' } } } });
  renderApp(<App />, '/');
  expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
  expect(screen.queryByRole('heading', { name: 'Sign in' })).not.toBeInTheDocument();
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [] } });
  await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('heading', { name: 'Your apps' })).toBeInTheDocument();
});

test('a lost connection on /api/me says so', async () => {
  fetchMock.mockReject(new TypeError('Failed to fetch'));
  renderApp(<App />, '/');
  expect(await screen.findByRole('alert')).toHaveTextContent("Can't reach Shortline. Check your connection and try again.");
});

test('a 401 from a later call ends the session with a message, and signing in clears it', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } });
  renderApp(<App />, '/');
  expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('Your session ended. Sign in to continue.');
  mockApi({ 'POST /api/auth/login': { body: {} }, 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [] } });
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Email'), 'ben@example.com');
  await user.type(screen.getByLabelText('Password'), 'correct horse 1');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('heading', { name: 'Your apps' });
  expect(screen.queryByText('Your session ended. Sign in to continue.')).not.toBeInTheDocument();
});

test('signing in after a failed first load shows the apps, not the load error', async () => {
  mockApi({ 'GET /api/me': { status: 500, body: { error: { code: 'invalid', message: 'Something went wrong' } } } });
  renderApp(<App />, '/signin');
  await screen.findByRole('heading', { name: 'Sign in' });
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  mockApi({ 'POST /api/auth/login': { body: {} }, 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [] } });
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Email'), 'ben@example.com');
  await user.type(screen.getByLabelText('Password'), 'correct horse 1');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  expect(await screen.findByRole('heading', { name: 'Your apps' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('refresh after a session ended clears the notice, so a later sign-out does not show it', async () => {
  function Probe() {
    const { me, notice, refresh, signOut } = useAuth();
    return (
      <>
        <p>{me ? 'In' : 'Out'}</p>
        <p>{notice ?? 'No notice'}</p>
        <button type="button" onClick={() => void refresh()}>Refresh</button>
        <button type="button" onClick={() => void signOut()}>Leave</button>
        <button type="button" onClick={() => void api('GET', '/api/apps').catch(() => undefined)}>Call</button>
      </>
    );
  }
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } });
  renderApp(<Probe />, '/');
  const user = userEvent.setup();
  await screen.findByText('In');
  await user.click(screen.getByRole('button', { name: 'Call' }));
  await screen.findByText('Your session ended. Sign in to continue.');
  mockApi({ 'GET /api/me': { body: owner }, 'POST /api/auth/logout': { status: 204 } });
  await user.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText('In');
  await screen.findByText('No notice');
  await user.click(screen.getByRole('button', { name: 'Leave' }));
  await screen.findByText('Out');
  expect(screen.getByText('No notice')).toBeInTheDocument();
});
