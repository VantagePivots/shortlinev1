import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { appReload, AuthProvider, useAuth } from './AuthProvider';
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

const SIGNED_OUT = { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } };

test('a 401 from a later call keeps the page under a dialog; signing in as the same person closes it and fetches again what failed', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': SIGNED_OUT });
  renderApp(<App />, '/');
  const dialog = await screen.findByRole('dialog', { name: 'Your session ended' });
  expect(within(dialog).getByText('Sign in to carry on. What you typed is kept.')).toBeInTheDocument();
  expect(within(dialog).getByLabelText('Email')).toHaveValue('ben@example.com');
  await vi.waitFor(() => expect(within(dialog).getByLabelText('Password')).toHaveFocus());
  // The page stays where it was; nothing moved to the sign-in page.
  expect(screen.getByRole('heading', { name: 'Your apps' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Sign in' })).not.toBeInTheDocument();
  mockApi({ 'POST /api/auth/login': { body: {} }, 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] } });
  const user = userEvent.setup();
  await user.type(within(dialog).getByLabelText('Password'), 'correct horse 1');
  await user.click(within(dialog).getByRole('button', { name: 'Sign in' }));
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(await screen.findByRole('link', { name: 'Shop' })).toBeInTheDocument();
  const login = fetchMock.mock.calls.find((c) => c[1]?.method === 'POST');
  expect(JSON.parse(String(login?.[1]?.body))).toEqual({ email: 'ben@example.com', password: 'correct horse 1' });
});

test('the dialog stays through Escape, keeps Tab inside it, and a wrong password is shown in it', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': SIGNED_OUT,
    'POST /api/auth/login': { status: 401, body: { error: { code: 'unauthenticated', message: 'Email or password is incorrect' } } } });
  renderApp(<App />, '/');
  const dialog = await screen.findByRole('dialog', { name: 'Your session ended' });
  const user = userEvent.setup();
  await user.keyboard('{Escape}');
  expect(screen.getByRole('dialog', { name: 'Your session ended' })).toBeInTheDocument();
  for (let i = 0; i < 6; i++) {
    await user.tab();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
  }
  await user.type(within(dialog).getByLabelText('Password'), 'wrong');
  await user.click(within(dialog).getByRole('button', { name: 'Sign in' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Email or password is incorrect');
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(within(dialog).getByRole('button', { name: 'Sign in' })).toBeEnabled();
});

test('two 401s at once open one dialog', async () => {
  function Probe() {
    const call = () => void api('GET', '/api/apps').catch(() => undefined);
    return <button type="button" onClick={() => { call(); call(); }}>Call twice</button>;
  }
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': SIGNED_OUT });
  renderApp(<Probe />, '/');
  await userEvent.setup().click(await screen.findByRole('button', { name: 'Call twice' }));
  await screen.findByRole('dialog', { name: 'Your session ended' });
  await vi.waitFor(() => expect(fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/apps'))).toHaveLength(2));
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
});

test('someone else signing in through the dialog loads the app afresh at /apps', async () => {
  const reload = vi.spyOn(appReload, 'to').mockImplementation(() => undefined);
  try {
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': SIGNED_OUT });
    renderApp(<App />, '/');
    const dialog = await screen.findByRole('dialog', { name: 'Your session ended' });
    mockApi({ 'POST /api/auth/login': { body: {} }, 'GET /api/me': { body: { ...owner, userId: 'u2', email: 'sam@example.com' } } });
    const user = userEvent.setup();
    const email = within(dialog).getByLabelText('Email');
    await user.clear(email);
    await user.type(email, 'sam@example.com');
    await user.type(within(dialog).getByLabelText('Password'), 'correct horse 1');
    await user.click(within(dialog).getByRole('button', { name: 'Sign in' }));
    await vi.waitFor(() => expect(reload).toHaveBeenCalledWith('/apps'));
    expect(reload).toHaveBeenCalledTimes(1);
  } finally {
    reload.mockRestore();
  }
});

test('Sign out in the dialog, with nothing typed, goes to the sign-in page', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': SIGNED_OUT });
  renderApp(<App />, '/');
  const dialog = await screen.findByRole('dialog', { name: 'Your session ended' });
  await userEvent.setup().click(within(dialog).getByRole('link', { name: 'Sign out' }));
  expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('a 401 on a cold load, with nobody signed in, shows the sign-in page and no dialog', async () => {
  mockApi({ 'GET /api/me': SIGNED_OUT });
  renderApp(<App />, '/');
  expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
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

test('refresh after a session ended closes the dialog, and a later sign-out leaves nobody signed in and no dialog', async () => {
  function Probe() {
    const { me, refresh, signOut } = useAuth();
    return (
      <>
        <p>{me ? 'In' : 'Out'}</p>
        <button type="button" onClick={() => void refresh()}>Refresh</button>
        <button type="button" onClick={() => void signOut()}>Leave</button>
        <button type="button" onClick={() => void api('GET', '/api/apps').catch(() => undefined)}>Call</button>
      </>
    );
  }
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': SIGNED_OUT });
  renderApp(<Probe />, '/');
  const user = userEvent.setup();
  await screen.findByText('In');
  await user.click(screen.getByRole('button', { name: 'Call' }));
  await screen.findByRole('dialog', { name: 'Your session ended' });
  mockApi({ 'GET /api/me': { body: owner }, 'POST /api/auth/logout': { status: 204 } });
  // Accepting an invite refreshes who is signed in; the page behind the dialog is pressed here as the invite page would.
  await user.click(screen.getByRole('button', { name: 'Refresh' }));
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await screen.findByText('In');
  await user.click(screen.getByRole('button', { name: 'Leave' }));
  await screen.findByText('Out');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});
