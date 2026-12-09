import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { THROTTLE_MESSAGES } from '@shortline/shared/auth';
import { SUPPORT_EMAIL } from '@shortline/shared/site';
import { App } from '../App';
import { mockApi, mockApiGated, mockApiHolding, renderApp } from '../test-utils';

async function signUp(name?: string) {
  mockApi({ 'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } },
    'POST /api/auth/signup': { status: 201, body: { ok: true } } });
  renderApp(<App />, '/signup');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Business name'), 'Calaway Farms');
  if (name !== undefined) await user.type(screen.getByLabelText('Your name'), name);
  await user.type(screen.getByLabelText('Email'), 'ben@example.com');
  await user.type(screen.getByLabelText('Password'), 'correct horse 1');
  await user.click(screen.getByRole('button', { name: 'Sign up' }));
  // The status line is there while the request is out, and its words arrive in it.
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Check your email'));
  return JSON.parse(String(fetchMock.mock.calls.find((c) => c[1]?.method === 'POST')?.[1]?.body));
}

afterEach(() => { vi.restoreAllMocks(); });

test('sign-up sends the time zone the browser is in', async () => {
  const body = await signUp();
  expect(body).toEqual({ accountName: 'Calaway Farms', email: 'ben@example.com', password: 'correct horse 1',
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
});

test('sign-up still works, without a time zone, when the browser cannot name one', async () => {
  vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(() => { throw new Error('no zone'); });
  const throws = await signUp();
  expect(throws).toEqual({ accountName: 'Calaway Farms', email: 'ben@example.com', password: 'correct horse 1' });
});

test('sign-up leaves the time zone out when the browser gives none', async () => {
  vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(
    () => ({ resolvedOptions: () => ({ timeZone: undefined }) }) as unknown as Intl.DateTimeFormat);
  const body = await signUp();
  expect(body).toEqual({ accountName: 'Calaway Farms', email: 'ben@example.com', password: 'correct horse 1' });
});

test('sign-up sends the name typed, and none when it was left blank', async () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const named = await signUp('Ben Calaway');
  expect(named).toEqual({ accountName: 'Calaway Farms', name: 'Ben Calaway', email: 'ben@example.com', password: 'correct horse 1', timeZone: zone });
  expect(screen.queryByLabelText('Your name')).toBeNull();
  cleanup();
  fetchMock.resetMocks();
  const blank = await signUp();
  expect(blank).toEqual({ accountName: 'Calaway Farms', email: 'ben@example.com', password: 'correct horse 1', timeZone: zone });
});

test('Your name stands above Email, says what a browser may fill in, and shows the server\'s message under it', async () => {
  mockApi({ 'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } },
    'POST /api/auth/signup': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
      fields: { name: "Your name contains a character that can't be used" } } } } });
  renderApp(<App />, '/signup');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Your name');
  expect(name).toHaveAttribute('autocomplete', 'name');
  expect(name.compareDocumentPosition(screen.getByLabelText('Email')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await user.type(name, 'Ben');
  await user.click(screen.getByRole('button', { name: 'Sign up' }));
  await waitFor(() => expect(name).toHaveAccessibleDescription("Your name contains a character that can't be used"));
  expect(screen.queryByRole('alert')).toBeNull();
});

test('signing up says what the trial is, asks for no card, and links the terms and the privacy notice', async () => {
  mockApi({ 'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } }, 'GET /api/site': { body: { signUpOpen: true } } });
  renderApp(<App />, '/signup');
  expect(await screen.findByText('Free for 30 days on the Starter plan, up to 5,000 records. No card needed.')).toBeVisible();
  expect(screen.getByText(/By signing up you agree to the/)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', '/terms');
  expect(screen.getByRole('link', { name: 'Privacy notice' })).toHaveAttribute('href', '/privacy');
  expect(screen.queryByLabelText(/card/i)).toBeNull();
  expect(screen.getByRole('button', { name: 'Sign up' })).toBeVisible();
});

test('while sign-up is closed the page says so in place of its form; a refusal that arrives after all says so too', async () => {
  const base = { 'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } };
  mockApi({ ...base, 'GET /api/site': { body: { signUpOpen: false } } });
  const first = renderApp(<App />, '/signup');
  expect(await screen.findByRole('status')).toHaveTextContent(`Sign-up is not open yet. To ask about it, write to ${SUPPORT_EMAIL}.`);
  expect(screen.queryByRole('button', { name: 'Sign up' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/signin');
  first.unmount();
  // The state could not be read: the form stays, and the server's own refusal is shown.
  mockApi({ ...base, 'POST /api/auth/signup': { status: 403, body: { error: { code: 'forbidden', message: 'Sign-up is not open yet.' } } } });
  const user = userEvent.setup();
  renderApp(<App />, '/signup');
  await user.type(await screen.findByLabelText('Business name'), 'Calaway Farms');
  await user.type(screen.getByLabelText('Email'), 'dana@example.com');
  await user.type(screen.getByLabelText('Password'), 'correct horse 1');
  await user.click(screen.getByRole('button', { name: 'Sign up' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Sign-up is not open yet.');
  expect(screen.getByLabelText('Email')).toHaveValue('dana@example.com');
});

const signedOut = { 'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } };
const posts = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST');
const siteReads = () => fetchMock.mock.calls.filter((c) => String(c[0] instanceof Request ? c[0].url : c[0]).endsWith('/api/site'));

async function fillIn(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Business name'), 'Calaway Farms');
  await user.type(screen.getByLabelText('Your name'), 'Dana');
  await user.type(screen.getByLabelText('Email'), 'dana@example.com');
  await user.type(screen.getByLabelText('Password'), 'correct horse 1');
}

test('the heading takes focus on arrival, and the form is there and takes typing while the site is still being read', async () => {
  const gate = mockApiHolding({ ...signedOut, 'GET /api/site': { body: { signUpOpen: true } } }, 'GET /api/site');
  renderApp(<App />, '/signup');
  const user = userEvent.setup();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Sign up' })).toHaveFocus());
  await fillIn(user);
  expect(screen.getByLabelText('Email')).toHaveValue('dana@example.com');
  expect(screen.getByRole('button', { name: 'Sign up' })).toBeVisible();
  gate.release();
  await vi.waitFor(() => expect(siteReads()).toHaveLength(1));
  expect(screen.getByLabelText('Email')).toHaveValue('dana@example.com');
  expect(screen.getByRole('button', { name: 'Sign up' })).toBeVisible();
});

test('when the site answers that sign-up is closed while the person is in the form, focus goes to the heading, not the page', async () => {
  const gate = mockApiHolding({ ...signedOut, 'GET /api/site': { body: { signUpOpen: false } } }, 'GET /api/site');
  renderApp(<App />, '/signup');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Business name'), 'Calaway');
  gate.release();
  expect(await screen.findByRole('status')).toHaveTextContent('Sign-up is not open yet.');
  expect(screen.queryByLabelText('Business name')).toBeNull();
  expect(screen.queryByText(/No card needed/)).toBeNull();
  expect(screen.queryByText(/By signing up you agree/)).toBeNull();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Sign up' })).toHaveFocus());
});

test('Sign up is held while the request is out, keeping focus, and a second press or Enter sends nothing more', async () => {
  const gate = mockApiHolding({ ...signedOut, 'GET /api/site': { body: { signUpOpen: true } }, 'POST /api/auth/signup': { status: 201, body: { ok: true } } }, 'POST /api/auth/signup');
  renderApp(<App />, '/signup');
  const user = userEvent.setup();
  await screen.findByLabelText('Business name');
  await fillIn(user);
  const button = screen.getByRole('button', { name: 'Sign up' });
  await user.click(button);
  await vi.waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));
  expect(button).toBeEnabled();
  expect(button).toHaveFocus();
  await user.click(button);
  await user.keyboard('{Enter}');
  expect(posts()).toHaveLength(1);
  gate.release();
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Check your email for a link to finish signing up. It was sent to dana@example.com.'));
  expect(posts()).toHaveLength(1);
});

test('after signing up the words arrive in a status line already there, and focus goes to the heading', async () => {
  const gate = mockApiHolding({ ...signedOut, 'GET /api/site': { body: { signUpOpen: true } }, 'POST /api/auth/signup': { status: 201, body: { ok: true } } }, 'POST /api/auth/signup');
  renderApp(<App />, '/signup');
  const user = userEvent.setup();
  await screen.findByLabelText('Business name');
  await fillIn(user);
  await user.click(screen.getByRole('button', { name: 'Sign up' }));
  const status = await screen.findByRole('status');
  expect(status).toHaveTextContent('');
  gate.release();
  await waitFor(() => expect(status).toHaveTextContent('Check your email for a link to finish signing up.'));
  expect(screen.getByRole('status')).toBe(status);
  expect(screen.queryByLabelText('Email')).toBeNull();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Sign up' })).toHaveFocus());
});

test('a refusal keeps everything typed and puts focus on the first input it names', async () => {
  mockApi({ ...signedOut, 'GET /api/site': { body: { signUpOpen: true } }, 'POST /api/auth/signup': { status: 422, body: { error: { code: 'invalid',
    message: 'Some fields need attention', fields: { password: 'Use at least 10 characters', email: 'Enter a valid email address' } } } } });
  renderApp(<App />, '/signup');
  const user = userEvent.setup();
  await screen.findByLabelText('Business name');
  await fillIn(user);
  await user.click(screen.getByRole('button', { name: 'Sign up' }));
  const email = screen.getByLabelText('Email');
  await vi.waitFor(() => expect(email).toHaveFocus());
  expect(email).toHaveAccessibleDescription('Enter a valid email address');
  expect(screen.getByLabelText('Password')).toHaveAccessibleDescription('Use at least 10 characters');
  expect(screen.getByLabelText('Business name')).toHaveValue('Calaway Farms');
  expect(screen.getByLabelText('Your name')).toHaveValue('Dana');
  expect(email).toHaveValue('dana@example.com');
  expect(screen.getByLabelText('Password')).toHaveValue('correct horse 1');
  expect(screen.getByRole('button', { name: 'Sign up' })).not.toHaveAttribute('aria-disabled');
});

test('too many sign-ups shows the server\'s words, keeps what was typed, and each refusal is a fresh alert', async () => {
  const gated = mockApiGated({ ...signedOut, 'GET /api/site': { body: { signUpOpen: true } } }, ['POST /api/auth/signup']);
  const signUp = gated('POST /api/auth/signup');
  signUp.after = { status: 429, body: { error: { code: 'rate_limited', message: THROTTLE_MESSAGES.signUp } } };
  renderApp(<App />, '/signup');
  const user = userEvent.setup();
  await screen.findByLabelText('Business name');
  await fillIn(user);
  const button = screen.getByRole('button', { name: 'Sign up' });
  signUp.release();
  await user.click(button);
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent('Too many sign-ups from this connection. Try again in an hour.');
  expect(button).toHaveFocus();
  expect(screen.getByLabelText('Email')).toHaveValue('dana@example.com');
  expect(screen.getByLabelText('Password')).toHaveValue('correct horse 1');
  signUp.release();
  await user.click(button);
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  expect(screen.getByRole('alert')).toHaveTextContent(THROTTLE_MESSAGES.signUp);
  expect(posts()).toHaveLength(2);
  expect(siteReads()).toHaveLength(1);
});
