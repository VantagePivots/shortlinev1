import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link } from 'react-router-dom';
import { pausedLine } from '@shortline/shared/billing';
import { SUPPORT_EMAIL } from '@shortline/shared/site';
import { App } from '../App';
import { api } from '../api/client';
import { seeAs } from '../roles/seeAs';
import { mockApi, owner, renderApp } from '../test-utils';
import { standing, usage } from './fixtures';

const base = (s: object) => ({ 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [] }, 'GET /api/account/members': { body: [] }, 'GET /api/account/standing': { body: s } });
const line = () => screen.findByRole('status', { name: 'Account' });
const standingReads = () => fetchMock.mock.calls.filter((c) => String(c[0]) === '/api/account/standing').length;

afterEach(() => { seeAs.stop(); });

test('nothing is said while there is nothing to say, and the line is there for its words to arrive in', async () => {
  mockApi(base(standing()));
  renderApp(<App />, '/');
  expect(await line()).toBeEmptyDOMElement();
});

test.each([
  [usage(4600), 'note', 'You have used 4,600 of your 5,000 records.'],
  [usage(4800), 'warn', 'You have used 4,800 of your 5,000 records. When they are used up, no more can be added.'],
  [usage(5000), 'stop', 'You have used all 5,000 of your records, so no more can be added. Deleting records or moving up a plan makes room.'],
])('as the cap nears the owner sees a line on every page with See plans (%#)', async (u, tone, text) => {
  mockApi(base(standing({ usage: u })));
  renderApp(<App />, '/');
  const el = await line();
  await within(el).findByText(text);
  expect(el).toHaveAttribute('data-tone', tone);
  expect(within(el).getByRole('link', { name: 'See plans' })).toHaveAttribute('href', '/account');
});

test('a role holder is shown no count; a paused account is said to everyone, with a way on for the owner only', async () => {
  mockApi(base(standing({ isOwner: false, usage: null })));
  const first = renderApp(<App />, '/');
  expect(await line()).toBeEmptyDOMElement();
  first.unmount();
  mockApi(base(standing({ state: 'paused', isOwner: false, usage: null })));
  const second = renderApp(<App />, '/');
  expect(await within(await line()).findByText(pausedLine({ owner: false, ownerName: 'Dana Reyes' }, null))).toBeVisible();
  expect(within(await line()).queryByRole('link')).toBeNull();
  second.unmount();
  mockApi(base(standing({ state: 'paused', pausedWhy: 'trial' })));
  renderApp(<App />, '/');
  expect(await within(await line()).findByRole('link', { name: 'Restore the account' })).toHaveAttribute('href', '/account');
});

test('an App admin, whose account page has no plans, is told how full the account is and is sent nowhere', async () => {
  mockApi(base(standing({ isOwner: false, usage: usage(4800) })));
  renderApp(<App />, '/');
  const el = await line();
  await within(el).findByText(/^You have used 4,800 of your 5,000 records\./);
  expect(within(el).queryByRole('link')).toBeNull();
});

test('an account Shortline paused is said to its owner with where to write, and no way on that paying would not give', async () => {
  mockApi(base(standing({ state: 'paused', pausedWhy: 'operator' })));
  renderApp(<App />, '/');
  const el = await line();
  expect(await within(el).findByText(pausedLine({ owner: true }, 'operator'))).toBeVisible();
  expect(el).toHaveTextContent(SUPPORT_EMAIL);
  expect(el).toHaveAttribute('data-tone', 'stop');
  expect(within(el).queryByRole('link')).toBeNull();
});

test('a failing payment and the last week of a trial are said to the owner', async () => {
  mockApi(base(standing({ state: 'past_due', payBy: '2026-12-21' })));
  const first = renderApp(<App />, '/');
  expect(await within(await line()).findByText('A payment for this account failed. Update the payment details by 2026-12-21.')).toBeVisible();
  expect(within(await line()).getByRole('link', { name: 'Update payment details' })).toHaveAttribute('href', '/account');
  first.unmount();
  mockApi(base(standing({ state: 'trial', trialDaysLeft: 1 })));
  renderApp(<App />, '/');
  expect(await within(await line()).findByText('Your trial ends tomorrow.')).toBeVisible();
  expect(within(await line()).getByRole('link', { name: 'Add payment details' })).toHaveAttribute('href', '/account');
});

test('a refused save reads the standing again, so the line says what is true now', async () => {
  const routes = { ...base(standing({ usage: usage(4999) })), 'POST /api/tables/t1/records': { status: 403, body: { error: { code: 'forbidden', message: 'refused' } } } };
  mockApi(routes);
  renderApp(<App />, '/');
  await within(await line()).findByText(/You have used 4,999 of your 5,000 records\./);
  mockApi({ ...routes, 'GET /api/account/standing': { body: standing({ usage: usage(5000) }) } });
  await expect(api('POST', '/api/tables/t1/records', { values: {} })).rejects.toMatchObject({ code: 'forbidden' });
  await within(await line()).findByText(/^You have used all 5,000 of your records/);
});

test.each([
  ['POST', '/api/tables/t1/records'],
  ['DELETE', '/api/tables/t1/records/r1'],
  ['POST', '/api/forms/f1/records'],
  ['POST', '/api/imports/i1/run'],
  ['POST', '/api/apps'],
  ['POST', '/api/apps/a1/examples/remove'],
  ['DELETE', '/api/tables/t1'],
  ['DELETE', '/api/apps/a1'],
])('a saved %s %s that changes how many records there are reads the standing again, so the line is true at once', async (method, path) => {
  const routes = { ...base(standing({ usage: usage(5000) })), [`${method} ${path}`]: { body: {} } };
  mockApi(routes);
  renderApp(<App />, '/');
  await within(await line()).findByText(/^You have used all 5,000 of your records/);
  mockApi({ ...routes, 'GET /api/account/standing': { body: standing({ usage: usage(100) }) } });
  await api(method, path, {});
  await vi.waitFor(() => expect(line()).resolves.toBeEmptyDOMElement());
});

test('a save that does not change the count, and one that fails, read nothing again', async () => {
  mockApi({ ...base(standing({ usage: usage(5000) })), 'PATCH /api/tables/t1/records/r1': { body: {} }, 'POST /api/tables/t1/records': { status: 409, body: { error: { code: 'conflict', message: 'No' } } } });
  renderApp(<App />, '/');
  await within(await line()).findByText(/^You have used all 5,000 of your records/);
  await api('PATCH', '/api/tables/t1/records/r1', {});
  await expect(api('POST', '/api/tables/t1/records', {})).rejects.toMatchObject({ code: 'conflict' });
  expect(standingReads()).toBe(1);
});

test('a move to another page within the minute reads nothing again; one after the minute reads the standing again', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mockApi(base(standing({ usage: usage(4600) })));
    renderApp(<><App /><Link to="/elsewhere">Elsewhere</Link><Link to="/away">Away</Link></>, '/');
    await within(await line()).findByText('You have used 4,600 of your 5,000 records.');
    expect(standingReads()).toBe(1);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole('link', { name: 'Elsewhere' }));
    await screen.findByRole('heading', { name: 'Your apps' });
    expect(standingReads()).toBe(1);

    mockApi(base(standing({ usage: usage(4800) })));
    vi.advanceTimersByTime(60_001);
    await user.click(screen.getByRole('link', { name: 'Away' }));
    await within(await line()).findByText(/^You have used 4,800 of your 5,000 records\./);
    expect(standingReads()).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

test('while a designer sees an app as a role, the line is still their own standing', async () => {
  seeAs.start({ appId: 'app1', appName: 'Shop', roleId: 'role1', roleName: 'Shop crew', userId: null, userName: null, people: [], by: 'u1' });
  mockApi(base(standing({ usage: usage(4800) })));
  renderApp(<App />, '/');
  const el = await line();
  await within(el).findByText(/^You have used 4,800 of your 5,000 records\./);
  expect(within(el).getByRole('link', { name: 'See plans' })).toHaveAttribute('href', '/account');
});

test('a standing that cannot be read shows nothing and is not asked for again', async () => {
  mockApi({ ...base(standing()), 'GET /api/account/standing': { status: 503, body: { error: { code: 'busy', message: 'Busy' } } } });
  renderApp(<App />, '/apps');
  await screen.findByRole('heading', { name: 'Your apps' });
  await vi.waitFor(() => expect(standingReads()).toBe(1));
  expect(await line()).toBeEmptyDOMElement();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(standingReads()).toBe(1);
});

test('someone not signed in is shown no line and asked nothing about an account', async () => {
  mockApi({ 'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } });
  renderApp(<App />, '/signin');
  await screen.findByRole('heading', { name: 'Sign in' });
  expect(screen.queryByRole('status', { name: 'Account' })).toBeNull();
  expect(fetchMock.mock.calls.map((c) => String(c[0] instanceof Request ? c[0].url : c[0])).some((u) => u.includes('/api/account/standing'))).toBe(false);
});

test('the line wraps a word longer than a phone is wide (an owner known only by a long email address), and is not printed', () => {
  const styles = readFileSync(join(__dirname, '../styles.css'), 'utf8');
  expect(/\.account-line \{[^}]*overflow-wrap: anywhere;/.exec(styles)).not.toBeNull();
  expect(styles).toContain("@media print { .account-line { display: none !important; } }");
});
