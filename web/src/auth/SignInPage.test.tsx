import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SignInPage } from './SignInPage';
import { AUTH_MESSAGES, THROTTLE_MESSAGES } from '@shortline/shared/auth';
import { mockApi, mockApiHolding, renderApp } from '../test-utils';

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

const unverified = {
  'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } },
  'POST /api/auth/login': { status: 403, body: { error: { code: 'email_unverified', message: 'Check your email to verify your address first' } } },
};

test('the sign-in page links to a forgotten password; an address not yet verified can have its email sent again, and is told so', async () => {
  const gate = mockApiHolding({ ...unverified, 'POST /api/auth/resend-verification': { status: 202, body: { ok: true } } }, 'POST /api/auth/resend-verification');
  renderApp(<SignInPage />, '/signin');
  const user = userEvent.setup();
  expect(await screen.findByRole('link', { name: 'Forgot your password?' })).toHaveAttribute('href', '/forgot');
  expect(screen.queryByRole('button', { name: 'Send the email again' })).toBeNull();
  await user.type(screen.getByLabelText('Email'), 'dana@example.com');
  await user.type(screen.getByLabelText('Password'), 'a long password');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Check your email to verify your address first');
  const again = screen.getByRole('button', { name: 'Send the email again' });
  // The address is the one signed in with, even if the box is changed afterwards.
  await user.clear(screen.getByLabelText('Email'));
  await user.type(screen.getByLabelText('Email'), 'other@example.com');
  await user.click(again);
  expect(again).toHaveAttribute('aria-disabled', 'true');
  expect(again).not.toBeDisabled();
  expect(again).toHaveFocus();
  await user.click(again);
  const resent = () => fetchMock.requests().filter((r) => r.url.endsWith('/api/auth/resend-verification'));
  expect(resent()).toHaveLength(1);
  expect(resent()[0]!.method).toBe('POST');
  expect(await resent()[0]!.clone().json()).toEqual({ email: 'dana@example.com' });
  gate.release();
  expect(await screen.findByText('If that address is waiting to be verified, the email is on its way again.')).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent(AUTH_MESSAGES.verifyAgain);
  expect(again).not.toHaveAttribute('aria-disabled');
  expect(again).toHaveFocus();
});

test('a verification email asked for too often is said in a new alert each time, and the button is let go', async () => {
  mockApi({ ...unverified, 'POST /api/auth/resend-verification': { status: 429, body: { error: { code: 'rate_limited', message: THROTTLE_MESSAGES.verifyMail } } } });
  renderApp(<SignInPage />, '/signin');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Email'), 'dana@example.com');
  await user.type(screen.getByLabelText('Password'), 'a long password');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  const again = await screen.findByRole('button', { name: 'Send the email again' });
  await user.click(again);
  const said = () => screen.getAllByRole('alert').find((a) => a.textContent === THROTTLE_MESSAGES.verifyMail);
  await vi.waitFor(() => expect(said()).toBeDefined());
  expect(said()).toHaveTextContent('Too many requests for that address in the last hour. Try again later.');
  const first = said();
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  expect(again).not.toHaveAttribute('aria-disabled');
  expect(again).toHaveFocus();
  await user.click(again);
  await vi.waitFor(() => expect(said()).not.toBe(first));
  expect(said()).toBeDefined();
});

test('signing in again takes the button away until the address is again found not verified', async () => {
  mockApi(unverified);
  renderApp(<SignInPage />, '/signin');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Email'), 'dana@example.com');
  await user.type(screen.getByLabelText('Password'), 'a long password');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  expect(await screen.findByRole('button', { name: 'Send the email again' })).toBeVisible();
  mockApi({ ...unverified, 'POST /api/auth/login': { status: 401, body: { error: { code: 'unauthenticated', message: 'Email or password is incorrect' } } } });
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  expect(await screen.findByText('Email or password is incorrect')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Send the email again' })).toBeNull();
});

const loginRefused = { status: 401, body: { error: { code: 'unauthenticated', message: 'Email or password is incorrect' } } };

test('while a sign-in is out the button is held, not disabled, and keeps focus; a second press sends nothing', async () => {
  const gate = mockApiHolding({ 'GET /api/me': unverified['GET /api/me'], 'POST /api/auth/login': loginRefused }, 'POST /api/auth/login');
  renderApp(<SignInPage />, '/signin');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Email'), 'ben@example.com');
  await user.type(screen.getByLabelText('Password'), 'wrong password');
  const button = screen.getByRole('button', { name: 'Sign in' });
  await user.click(button);
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(button).not.toBeDisabled();
  expect(button).toHaveFocus();
  await user.click(button);
  await user.type(screen.getByLabelText('Password'), '{Enter}');
  gate.release();
  await screen.findByRole('alert');
  expect(fetchMock.requests().filter((r) => r.url.endsWith('/api/auth/login'))).toHaveLength(1);
  expect(button).not.toHaveAttribute('aria-disabled');
});

test('the same refusal twice is a new alert, so it is read out again; the page opens with focus on its heading', async () => {
  mockApi({ 'GET /api/me': unverified['GET /api/me'], 'POST /api/auth/login': loginRefused });
  renderApp(<SignInPage />, '/signin');
  const user = userEvent.setup();
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in', level: 1 })).toHaveFocus());
  await user.type(screen.getByLabelText('Email'), 'ben@example.com');
  await user.type(screen.getByLabelText('Password'), 'wrong password');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  const first = await screen.findByRole('alert');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  expect(screen.getByRole('alert')).toHaveTextContent('Email or password is incorrect');
});
