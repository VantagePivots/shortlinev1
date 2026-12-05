import { screen, within } from '@testing-library/react';
import { VerifyPage } from './VerifyPage';
import { mockApi, renderApp } from '../test-utils';

const signedOut = { 'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } };

test('a used or expired link shows the server message and points to sign in', async () => {
  mockApi({
    ...signedOut,
    'POST /api/auth/verify': { status: 422, body: { error: { code: 'invalid', message: 'This verification link is no longer valid' } } },
  });
  renderApp(<VerifyPage />, '/verify?token=used');
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('This verification link is no longer valid If you already verified your email, sign in.');
  expect(within(alert).getByRole('link', { name: 'sign in' })).toHaveAttribute('href', '/signin');
});

test('a good link says the email is verified', async () => {
  mockApi({ ...signedOut, 'POST /api/auth/verify': { status: 204 } });
  renderApp(<VerifyPage />, '/verify?token=good');
  expect(await screen.findByText('Your email is verified. You can sign in now.')).toBeInTheDocument();
});
