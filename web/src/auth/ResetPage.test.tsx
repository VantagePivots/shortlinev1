import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AUTH_MESSAGES } from '@shortline/shared/auth';
import { App } from '../App';
import { mockApi, mockApiHolding, owner, renderApp } from '../test-utils';

const nobody = { 'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } };

test('a new password is chosen from the link, once', async () => {
  mockApi({ ...nobody, 'POST /api/auth/reset': { status: 204 } });
  const user = userEvent.setup();
  renderApp(<App />, '/reset?token=abc');
  const heading = await screen.findByRole('heading', { name: 'Choose a new password' });
  expect(heading).toBeVisible();
  await vi.waitFor(() => expect(heading).toHaveFocus());
  expect(screen.getByLabelText('New password')).toHaveAttribute('autocomplete', 'new-password');
  expect(screen.getByText('Use at least 10 characters.')).toBeVisible();
  await user.type(screen.getByLabelText('New password'), 'a new long password');
  await user.click(screen.getByRole('button', { name: 'Choose password' }));
  // The status line is there from the start, so its words are read out when they come.
  expect(await screen.findByText(AUTH_MESSAGES.resetDone)).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('Your password is changed. Sign in with the new one.');
  expect(await fetchMock.requests().find((r) => r.url.endsWith('/api/auth/reset'))!.clone().json()).toEqual({ token: 'abc', password: 'a new long password' });
  expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/signin');
  expect(screen.queryByLabelText('New password')).toBeNull();
  // The button pressed went with the form: focus is on the heading, not the page.
  await vi.waitFor(() => expect(heading).toHaveFocus());
});

test('a link that no longer works says so and offers a new one; a password too short is said under the field', async () => {
  mockApi({ ...nobody, 'POST /api/auth/reset': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { password: 'Use at least 10 characters' } } } } });
  const user = userEvent.setup();
  const first = renderApp(<App />, '/reset?token=abc');
  await user.type(await screen.findByLabelText('New password'), 'short');
  await user.click(screen.getByRole('button', { name: 'Choose password' }));
  expect(await screen.findByText('Use at least 10 characters', { selector: '.field-error' })).toBeVisible();
  expect(screen.getByLabelText('New password')).toHaveValue('short');
  mockApi({ ...nobody, 'POST /api/auth/reset': { status: 422, body: { error: { code: 'invalid', message: 'This link no longer works. Ask for a new one.' } } } });
  await user.click(screen.getByRole('button', { name: 'Choose password' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('This link no longer works. Ask for a new one.');
  expect(screen.getByRole('link', { name: 'Ask for a new link' })).toHaveAttribute('href', '/forgot');
  expect(screen.queryByLabelText('New password')).toBeNull();
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Choose a new password' })).toHaveFocus());
  first.unmount();
  fetchMock.mockClear();
  // No link at all: the same, and nothing is sent.
  mockApi(nobody);
  renderApp(<App />, '/reset');
  expect(await screen.findByRole('alert')).toHaveTextContent('This link no longer works. Ask for a new one.');
  expect(screen.getByRole('link', { name: 'Ask for a new link' })).toHaveAttribute('href', '/forgot');
  expect(screen.queryByLabelText('New password')).toBeNull();
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => c[0] === '/api/me')).toBe(true));
  expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'POST')).toBe(false);
});

test('a failure that is not about the link keeps the form and what was typed, and the button is held while the request is out', async () => {
  const gate = mockApiHolding({ ...nobody, 'POST /api/auth/reset': { status: 503, body: { error: { code: 'busy', message: 'Shortline is busy. Try again in a moment.' } } } }, 'POST /api/auth/reset');
  const user = userEvent.setup();
  renderApp(<App />, '/reset?token=abc');
  await user.type(await screen.findByLabelText('New password'), 'a new long password');
  const button = screen.getByRole('button', { name: 'Choose password' });
  await user.click(button);
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(button).toHaveFocus();
  await user.click(button);
  expect(fetchMock.requests().filter((r) => r.method === 'POST')).toHaveLength(1);
  gate.release();
  expect(await screen.findByRole('alert')).toHaveTextContent('Shortline is busy. Try again in a moment.');
  expect(screen.queryByRole('link', { name: 'Ask for a new link' })).toBeNull();
  expect(screen.getByLabelText('New password')).toHaveValue('a new long password');
  expect(button).not.toHaveAttribute('aria-disabled');
  expect(button).toHaveFocus();
});

test('someone signed in on this browser who chooses a new password is signed out here too, as everywhere', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/account/standing': { status: 404 }, 'POST /api/auth/reset': { status: 204 } });
  const user = userEvent.setup();
  renderApp(<App />, '/reset?token=abc');
  expect(await screen.findByRole('button', { name: 'Sign out' })).toBeVisible();
  // The server ends every session of the person once the password is changed.
  mockApi({ ...nobody, 'POST /api/auth/reset': { status: 204 } });
  await user.type(screen.getByLabelText('New password'), 'a new long password');
  await user.click(screen.getByRole('button', { name: 'Choose password' }));
  expect(await screen.findByText(AUTH_MESSAGES.resetDone)).toBeVisible();
  await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull());
  // Signed out plainly: no dialog asking to sign in again over the page.
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/signin');
});
