import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from './App';
import { mockApi, owner, renderApp } from './test-utils';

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
