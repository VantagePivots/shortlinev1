import { screen, within } from '@testing-library/react';
import { VerifyPage } from './VerifyPage';
import { mockApi, mockApiHolding, renderApp } from '../test-utils';

const signedOut = { 'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } };

test('a used or expired link shows the server message and points to sign in', async () => {
  mockApi({
    ...signedOut,
    'POST /api/auth/verify': { status: 422, body: { error: { code: 'invalid', message: 'This verification link is no longer valid' } } },
  });
  renderApp(<VerifyPage />, '/verify?token=used');
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('This verification link is no longer valid If you already verified your email, or want the email sent again, sign in.');
  expect(within(alert).getByRole('link', { name: 'sign in' })).toHaveAttribute('href', '/signin');
});

test('a good link says the email is verified', async () => {
  mockApi({ ...signedOut, 'POST /api/auth/verify': { status: 204 } });
  renderApp(<VerifyPage />, '/verify?token=good');
  expect(await screen.findByText('Your email is verified. Sign in to make your first app.')).toBeInTheDocument();
});

test('the heading takes focus on arrival, and the verified line arrives in the status line already there, with the way on', async () => {
  const gate = mockApiHolding({ ...signedOut, 'POST /api/auth/verify': { status: 204 } }, 'POST /api/auth/verify');
  renderApp(<VerifyPage />, '/verify?token=good');
  const status = await screen.findByRole('status');
  expect(status).toHaveTextContent('Checking your link...');
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Verify your email' })).toHaveFocus());
  gate.release();
  await vi.waitFor(() => expect(status).toHaveTextContent('Your email is verified. Sign in to make your first app.'));
  expect(screen.getByRole('status')).toBe(status);
  expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/signin');
});

test('a link with no token says it is not valid and points to sign in', async () => {
  mockApi({
    ...signedOut,
    'POST /api/auth/verify': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { token: 'This verification link is not valid' } } } },
  });
  renderApp(<VerifyPage />, '/verify');
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('This verification link is not valid If you already verified your email, or want the email sent again, sign in.');
  expect(within(alert).getByRole('link', { name: 'sign in' })).toHaveAttribute('href', '/signin');
});
