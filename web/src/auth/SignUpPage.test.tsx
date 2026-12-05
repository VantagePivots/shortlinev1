import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, renderApp } from '../test-utils';

async function signUp() {
  mockApi({ 'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } },
    'POST /api/auth/signup': { status: 201, body: { ok: true } } });
  renderApp(<App />, '/signup');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Business name'), 'Calaway Farms');
  await user.type(screen.getByLabelText('Email'), 'ben@example.com');
  await user.type(screen.getByLabelText('Password'), 'correct horse 1');
  await user.click(screen.getByRole('button', { name: 'Sign up' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Check your email');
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
