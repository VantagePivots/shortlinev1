import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AUTH_MESSAGES, THROTTLE_MESSAGES } from '@shortline/shared/auth';
import { App } from '../App';
import { API_TIMEOUT_MS } from '../api/client';
import { mockApi, mockApiHolding, renderApp } from '../test-utils';

const nobody = { 'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } };
const posted = () => fetchMock.requests().filter((r) => r.method === 'POST');

test('asking for a link says the same thing whoever the address is', async () => {
  mockApi({ ...nobody, 'POST /api/auth/forgot': { status: 202, body: { ok: true } } });
  const user = userEvent.setup();
  renderApp(<App />, '/forgot');
  expect(await screen.findByRole('heading', { name: 'Forgot your password' })).toBeVisible();
  expect(screen.getByText("Enter the address you sign in with, and we'll email you a link to choose a new password.")).toBeVisible();
  await user.type(screen.getByLabelText('Email'), 'dana@example.com');
  await user.click(screen.getByRole('button', { name: 'Email me a link' }));
  // The status line is there from the start, so its words are read out when they come.
  expect(await screen.findByText(AUTH_MESSAGES.forgotSent)).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('If that address has a Shortline account, a link to choose a new password is on its way. It works for one hour.');
  expect(screen.queryByLabelText('Email')).toBeNull();
  expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/signin');
  expect(await posted()[0]!.clone().json()).toEqual({ email: 'dana@example.com' });
});

test('an address that is not one is said under the field; too many asks are said above the button, and the form stays', async () => {
  mockApi({ ...nobody, 'POST /api/auth/forgot': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { email: 'Enter a valid email address' } } } } });
  const user = userEvent.setup();
  renderApp(<App />, '/forgot');
  await user.type(await screen.findByLabelText('Email'), 'nope');
  await user.click(screen.getByRole('button', { name: 'Email me a link' }));
  expect(await screen.findByText('Enter a valid email address', { selector: '.field-error' })).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
  mockApi({ ...nobody, 'POST /api/auth/forgot': { status: 429, body: { error: { code: 'rate_limited', message: THROTTLE_MESSAGES.resetMail } } } });
  await user.click(screen.getByRole('button', { name: 'Email me a link' }));
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent('Too many requests for that address in the last hour. Try again later.');
  expect(screen.getByLabelText('Email')).toHaveValue('nope');
  expect(screen.queryByText('Enter a valid email address')).toBeNull();
  // Each refusal is a new alert, so it is read out again.
  await user.click(screen.getByRole('button', { name: 'Email me a link' }));
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  expect(screen.getByRole('alert')).toHaveTextContent(THROTTLE_MESSAGES.resetMail);
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});

test('whatever the server answers short of a failure, the page says the same thing and puts focus in the same place', async () => {
  for (const status of [202, 200, 204]) {
    mockApi({ ...nobody, 'POST /api/auth/forgot': { status, body: { ok: true } } });
    const user = userEvent.setup();
    const page = renderApp(<App />, '/forgot');
    const heading = await screen.findByRole('heading', { name: 'Forgot your password' });
    await vi.waitFor(() => expect(heading).toHaveFocus());
    await user.type(screen.getByLabelText('Email'), `someone-${status}@example.com`);
    await user.click(screen.getByRole('button', { name: 'Email me a link' }));
    expect(await screen.findByText(AUTH_MESSAGES.forgotSent)).toBeVisible();
    // The button pressed is gone with the form: focus goes back to the heading, never to the page.
    await vi.waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByRole('main').textContent).toBe(`Forgot your password${AUTH_MESSAGES.forgotSent}Sign inUse a different address`);
    page.unmount();
  }
});

test('the button is held while the request is out and keeps focus; the form is not sent twice', async () => {
  const gate = mockApiHolding({ ...nobody, 'POST /api/auth/forgot': { status: 202, body: { ok: true } } }, 'POST /api/auth/forgot');
  const user = userEvent.setup();
  renderApp(<App />, '/forgot');
  await user.type(await screen.findByLabelText('Email'), 'dana@example.com');
  const button = screen.getByRole('button', { name: 'Email me a link' });
  await user.click(button);
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(button).not.toBeDisabled();
  expect(button).toHaveFocus();
  await user.click(button);
  await user.keyboard('{Enter}');
  expect(posted()).toHaveLength(1);
  gate.release();
  expect(await screen.findByText(AUTH_MESSAGES.forgotSent)).toBeVisible();
  expect(posted()).toHaveLength(1);
});

test('a request that is never answered is given up after thirty seconds: the page says so, keeps what was typed and lets the button go', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    let answerLate!: () => void;
    mockApi(nobody);
    const answers = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) => {
      if (String(input) !== '/api/auth/forgot') return answers(input, init);
      // An answer that comes long after, whatever the browser was told.
      return new Promise<Response>((resolve) => { answerLate = () => resolve(new Response(JSON.stringify({ ok: true }), { status: 202 })); });
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderApp(<App />, '/forgot');
    await user.type(await screen.findByLabelText('Email'), 'dana@example.com');
    const button = screen.getByRole('button', { name: 'Email me a link' });
    await user.click(button);
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await vi.advanceTimersByTimeAsync(API_TIMEOUT_MS);
    expect(await screen.findByRole('alert')).toHaveTextContent("Can't reach Shortline. Check your connection and try again.");
    expect(screen.getByLabelText('Email')).toHaveValue('dana@example.com');
    expect(button).not.toHaveAttribute('aria-disabled');
    expect(button).toHaveFocus();
    answerLate();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(screen.queryByText(AUTH_MESSAGES.forgotSent)).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent("Can't reach Shortline.");
    expect(screen.getByLabelText('Email')).toHaveValue('dana@example.com');
  } finally {
    vi.useRealTimers();
  }
});

test('a mistyped address is put right without leaving: Use a different address brings the form back with what was typed', async () => {
  mockApi({ ...nobody, 'POST /api/auth/forgot': { status: 202, body: { ok: true } } });
  const user = userEvent.setup();
  renderApp(<App />, '/forgot');
  await user.type(await screen.findByLabelText('Email'), 'dana@exmaple.com');
  await user.click(screen.getByRole('button', { name: 'Email me a link' }));
  await screen.findByText(AUTH_MESSAGES.forgotSent);
  await user.click(screen.getByRole('button', { name: 'Use a different address' }));
  expect(screen.getByLabelText('Email')).toHaveValue('dana@exmaple.com');
  expect(screen.getByRole('button', { name: 'Email me a link' })).toBeVisible();
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});
