import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SignInPage } from './SignInPage';
import { mockApi, renderApp } from '../test-utils';

test('sign-in shows the server message on failure', async () => {
  mockApi({
    'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } },
    'POST /api/auth/login': { status: 401, body: { error: { code: 'unauthenticated', message: 'Email or password is incorrect' } } },
  });
  renderApp(<SignInPage />, '/signin');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Email'), 'ben@example.com');
  await user.type(screen.getByLabelText('Password'), 'wrong password');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect');
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
});
