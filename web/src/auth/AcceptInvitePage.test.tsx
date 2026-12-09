import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, mockApiHolding, renderApp } from '../test-utils';

const signedOut = { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } };
const sent = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => JSON.parse(String(c[1]?.body)));

async function join(name?: string) {
  renderApp(<App />, '/accept-invite?token=tok1');
  const user = userEvent.setup();
  if (name !== undefined) await user.type(await screen.findByLabelText('Your name'), name);
  await user.type(await screen.findByLabelText('Password'), 'correct horse 1');
  await user.click(screen.getByRole('button', { name: 'Join' }));
}

test('joining sends the password and, when typed, the name', async () => {
  mockApi({ 'GET /api/me': signedOut, 'POST /api/auth/accept-invite': { body: { ok: true } } });
  await join('Miguel Ortiz');
  await waitFor(() => expect(sent()).toEqual([{ token: 'tok1', name: 'Miguel Ortiz', password: 'correct horse 1' }]));
  cleanup();
  fetchMock.resetMocks();
  mockApi({ 'GET /api/me': signedOut, 'POST /api/auth/accept-invite': { body: { ok: true } } });
  await join();
  await waitFor(() => expect(sent()).toEqual([{ token: 'tok1', password: 'correct horse 1' }]));
});

test('a name that is too long is said under Your name', async () => {
  mockApi({ 'GET /api/me': signedOut, 'POST /api/auth/accept-invite': { status: 422, body: { error: { code: 'invalid',
    message: 'Some fields need attention', fields: { name: 'Keep the name under 80 characters' } } } } });
  await join('M'.repeat(81));
  const name = screen.getByLabelText('Your name');
  await waitFor(() => expect(name).toHaveAccessibleDescription('Keep the name under 80 characters'));
  expect(name).toHaveAttribute('autocomplete', 'name');
  expect(name.compareDocumentPosition(screen.getByLabelText('Password')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByLabelText('Password')).toHaveValue('correct horse 1');
});

const dead = { status: 422, body: { error: { code: 'invalid', message: 'That invitation link is no longer valid' } } };

test('while Join is out the button is held, not disabled, and keeps focus; a second press sends nothing', async () => {
  const gate = mockApiHolding({ 'GET /api/me': signedOut, 'POST /api/auth/accept-invite': dead }, 'POST /api/auth/accept-invite');
  await join();
  const button = screen.getByRole('button', { name: 'Join' });
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(button).not.toBeDisabled();
  expect(button).toHaveFocus();
  await userEvent.setup().click(button);
  gate.release();
  await screen.findByRole('alert');
  expect(sent()).toHaveLength(1);
});

test('a dead link says so, says what to do, and the same refusal again is a new alert', async () => {
  mockApi({ 'GET /api/me': signedOut, 'POST /api/auth/accept-invite': dead });
  await join();
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent('That invitation link is no longer valid');
  expect(screen.getByText('Ask whoever invited you to send the invitation again.')).toBeVisible();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Join' }));
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  expect(screen.getByLabelText('Password')).toHaveValue('correct horse 1');
});
