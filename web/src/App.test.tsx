import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigate } from 'react-router-dom';
import { App } from './App';
import { mockApi, mockApiHolding, owner, renderApp } from './test-utils';

test('a failed sign out keeps the user signed in and says so', async () => {
  mockApi({
    'GET /api/me': { body: owner },
    'GET /api/apps': { body: [] },
    'GET /api/account/members': { body: [] },
    'POST /api/auth/logout': { status: 500, body: { error: { code: 'invalid', message: 'Something went wrong. Try again.' } } },
  });
  renderApp(<App />, '/');
  await userEvent.setup().click(await screen.findByRole('button', { name: 'Sign out' }));
  expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't sign out. Check your connection and try again.");
  expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Your apps' })).toBeInTheDocument();
});

test('the list of apps is at /apps, and the app sends / and any address it does not know there', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [] }, 'GET /api/account/members': { body: [] } });
  for (const path of ['/apps', '/', '/nowhere']) {
    const view = renderApp(<App />, path);
    expect(await screen.findByRole('heading', { name: 'Your apps' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Shortline' })).toHaveAttribute('href', '/apps');
    view.unmount();
  }
});

test('someone already signed in who opens the sign-in page is taken to their apps', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [] }, 'GET /api/account/members': { body: [] } });
  renderApp(<App />, '/signin');
  expect(await screen.findByRole('heading', { name: 'Your apps' })).toBeVisible();
});

/** Where the router is, and a way to move it, from outside the page. */
const where = { path: '', to: (_path: string) => {}, back: () => {} };
function Where() {
  const l = useLocation();
  const navigate = useNavigate();
  where.path = l.pathname;
  where.to = (path) => void navigate(path);
  where.back = () => void navigate(-1);
  return null;
}

const signedOut = { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } };

test('signing in takes the person to their apps once: going back leaves the list for the page before sign-in', async () => {
  mockApi({ 'GET /api/me': signedOut });
  renderApp(<><App /><Where /></>, '/forgot');
  await screen.findByRole('heading', { name: 'Forgot your password' });
  act(() => where.to('/signin'));
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Email'), 'ben@example.com');
  mockApi({ 'POST /api/auth/login': { body: {} }, 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [] }, 'GET /api/account/members': { body: [] } });
  await user.type(screen.getByLabelText('Password'), 'correct horse 1');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  expect(await screen.findByRole('heading', { name: 'Your apps' })).toBeVisible();
  expect(where.path).toBe('/apps');
  act(() => where.back());
  await vi.waitFor(() => expect(where.path).toBe('/forgot'));
});

test('the sign-in page shows no form while it is still read who is signed in, then the apps or the form', async () => {
  const held = mockApiHolding({ 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [] }, 'GET /api/account/members': { body: [] } }, 'GET /api/me');
  const view = renderApp(<><App /><Where /></>, '/signin');
  expect(await screen.findByText('Loading...')).toBeInTheDocument();
  expect(screen.queryByLabelText('Email')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
  held.release();
  expect(await screen.findByRole('heading', { name: 'Your apps' })).toBeVisible();
  expect(where.path).toBe('/apps');
  view.unmount();

  const out = mockApiHolding({ 'GET /api/me': signedOut }, 'GET /api/me');
  renderApp(<><App /><Where /></>, '/signin');
  expect(await screen.findByText('Loading...')).toBeInTheDocument();
  expect(screen.queryByLabelText('Email')).toBeNull();
  out.release();
  expect(await screen.findByLabelText('Email')).toBeVisible();
  expect(where.path).toBe('/signin');
});
