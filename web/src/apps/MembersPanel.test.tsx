import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppListPage } from './AppListPage';
import { THROTTLE_MESSAGES } from '@shortline/shared/auth';
import { mockApi, mockApiGated, mockApiHolding, owner, renderApp } from '../test-utils';

test('the owner sees who is in the account and who is still invited, with the way to each app\'s people', async () => {
  mockApi({
    'GET /api/me': { body: owner },
    'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] },
    'GET /api/account/members': {
      body: [
        { userId: 'u1', email: 'ben@example.com', isOwner: true, pending: false },
        { userId: 'u2', email: 'sam@example.com', isOwner: false, pending: true },
      ],
    },
  });
  renderApp(<AppListPage />);
  expect(await screen.findByRole('heading', { name: 'People' })).toBeInTheDocument();
  expect(await screen.findByText('Invited')).toBeInTheDocument();
  expect(screen.queryByLabelText('Admin of Shop')).toBeNull();
  expect(screen.getByRole('link', { name: 'People of Shop' })).toHaveAttribute('href', '/apps/app1/people');
});

test('an invitation carries the name typed with it', async () => {
  mockApi({
    'GET /api/me': { body: owner },
    'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] },
    'GET /api/account/members': { body: [{ userId: 'u1', email: 'ben@example.com', isOwner: true, pending: false }] },
    'POST /api/account/invites': { status: 201, body: { ok: true } },
  });
  renderApp(<AppListPage />);
  const user = userEvent.setup();
  const sent = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => JSON.parse(String(c[1]?.body)));
  await user.type(await screen.findByLabelText('Name'), 'Miguel Ortiz');
  await user.type(screen.getByLabelText('Invite by email'), 'miguel@example.com');
  await user.click(screen.getByRole('button', { name: 'Invite' }));
  expect(await screen.findByText('Invitation sent to miguel@example.com.')).toBeInTheDocument();
  expect(screen.getByLabelText('Name')).toHaveValue('');
  await user.type(screen.getByLabelText('Invite by email'), 'rosa@example.com');
  await user.click(screen.getByRole('button', { name: 'Invite' }));
  await waitFor(() => expect(sent()).toEqual([{ email: 'miguel@example.com', name: 'Miguel Ortiz' }, { email: 'rosa@example.com' }]));
});

const people = [
  { userId: 'u1', email: 'ben@example.com', isOwner: true, pending: false },
  { userId: 'u2', email: 'sam@example.com', isOwner: false, pending: true },
  { userId: 'u3', email: 'rosa@example.com', isOwner: false, pending: false },
];
const panel = () => within(screen.getByRole('region', { name: 'People' }));

test('a person who has not joined can be sent the invitation again; a person who has joined has no button; a refusal is said and the people are read again', async () => {
  const gate = mockApiHolding({
    'GET /api/me': { body: owner },
    'GET /api/apps': { body: [] },
    'GET /api/account/members': { body: people },
    'POST /api/account/invites/u2/resend': { status: 204 },
  }, 'POST /api/account/invites/u2/resend');
  renderApp(<AppListPage />);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'People' });
  const again = await panel().findByRole('button', { name: 'Send again: the invitation to sam@example.com' });
  expect(again).toHaveTextContent('Send again');
  // Only the person still invited has the button.
  expect(panel().getAllByRole('button', { name: /^Send again: the invitation to / })).toEqual([again]);
  const status = panel().getByRole('status', { name: 'Invitations' });
  expect(status).toBeEmptyDOMElement();
  await user.click(again);
  expect(again).toHaveAttribute('aria-disabled', 'true');
  expect(again).not.toBeDisabled();
  expect(again).toHaveFocus();
  await user.click(again);
  const resent = () => fetchMock.requests().filter((r) => r.url.endsWith('/resend'));
  expect(resent().map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual(['POST /api/account/invites/u2/resend']);
  gate.release();
  await vi.waitFor(() => expect(status).toHaveTextContent('The invitation was sent to sam@example.com again.'));
  expect(panel().getByRole('status', { name: 'Invitations' })).toBe(status);
  expect(again).not.toHaveAttribute('aria-disabled');
  expect(again).toHaveFocus();

  // Refused: the person joined meanwhile. The refusal is said, the people are read again, and focus is not left on the page.
  const reads = () => fetchMock.requests().filter((r) => r.url.endsWith('/api/account/members')).length;
  const before = reads();
  mockApi({
    'GET /api/me': { body: owner },
    'GET /api/apps': { body: [] },
    'GET /api/account/members': { body: people.map((p) => ({ ...p, pending: false })) },
    'POST /api/account/invites/u2/resend': { status: 409, body: { error: { code: 'conflict', message: 'That person has already joined' } } },
  });
  await user.click(again);
  expect(await panel().findByRole('alert')).toHaveTextContent('That person has already joined');
  await vi.waitFor(() => expect(reads()).toBe(before + 1));
  await vi.waitFor(() => expect(panel().queryByRole('button', { name: /^Send again: the invitation to / })).toBeNull());
  expect(status).toBeEmptyDOMElement();
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'People' })).toHaveFocus());
});

test('each refusal of a sending again is a new alert, and the button stays where it was with focus', async () => {
  mockApi({
    'GET /api/me': { body: owner },
    'GET /api/apps': { body: [] },
    'GET /api/account/members': { body: people },
    'POST /api/account/invites/u2/resend': { status: 429, body: { error: { code: 'rate_limited', message: THROTTLE_MESSAGES.inviteAddress } } },
  });
  renderApp(<AppListPage />);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'People' });
  const again = await panel().findByRole('button', { name: 'Send again: the invitation to sam@example.com' });
  await user.click(again);
  const first = await panel().findByRole('alert');
  expect(first).toHaveTextContent('That address was sent an invitation three times today. Try again tomorrow.');
  await vi.waitFor(() => expect(again).not.toHaveAttribute('aria-disabled'));
  expect(again).toHaveFocus();
  await user.click(again);
  await vi.waitFor(() => expect(panel().getByRole('alert')).not.toBe(first));
  expect(panel().getByRole('alert')).toHaveTextContent(THROTTLE_MESSAGES.inviteAddress);
  expect(again).toHaveFocus();
});

test('an invitation is taken back after a question: the dialog names the address, Cancel sends nothing, and the people are read again with the words said', async () => {
  const routes: Parameters<typeof mockApi>[0] = {
    'GET /api/me': { body: owner },
    'GET /api/apps': { body: [] },
    'GET /api/account/members': { body: people },
    'DELETE /api/account/invites/u2': { status: 204 },
  };
  const gate = mockApiGated(routes, ['DELETE /api/account/invites/u2']);
  renderApp(<AppListPage />);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'People' });
  const take = await panel().findByRole('button', { name: 'Take back: the invitation to sam@example.com' });
  expect(take).toHaveTextContent('Take back');
  expect(take.getAttribute('aria-label')!.startsWith(take.textContent!)).toBe(true);
  expect(panel().getAllByRole('button', { name: /^Take back: the invitation to / })).toEqual([take]);
  const deletes = () => fetchMock.requests().filter((r) => r.method === 'DELETE');

  // Cancel: nothing is sent, and focus goes back to the button.
  await user.click(take);
  const dialog = await screen.findByRole('alertdialog', { name: 'Take back the invitation of sam@example.com? The link stops working and any role they were given in an app is removed.' });
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(take).toHaveFocus();
  expect(deletes()).toEqual([]);

  // Confirm: held while out (both buttons of the panel, the dialog's too), one request.
  await user.click(take);
  const confirm = within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Take back' });
  await user.click(confirm);
  expect(confirm).toHaveAttribute('aria-disabled', 'true');
  expect(confirm).not.toBeDisabled();
  expect(panel().getByRole('button', { name: 'Send again: the invitation to sam@example.com' })).toHaveAttribute('aria-disabled', 'true');
  await user.click(confirm);
  expect(deletes().map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual(['DELETE /api/account/invites/u2']);
  routes['GET /api/account/members'] = { body: people.filter((p) => p.userId !== 'u2') };
  gate('DELETE /api/account/invites/u2').release();
  await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  await vi.waitFor(() => expect(panel().getByRole('status', { name: 'Invitations' })).toHaveTextContent('The invitation of sam@example.com was taken back.'));
  expect(panel().queryByText('sam@example.com')).toBeNull();
  expect(panel().queryByRole('button', { name: /^Take back: / })).toBeNull();
  // The button pressed is gone: focus is not left on the page body.
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'People' })).toHaveFocus());
});

test('an invitation that cannot be taken back says so in a new alert, closes the question and reads the people again; a later success clears the old refusal', async () => {
  mockApi({
    'GET /api/me': { body: owner },
    'GET /api/apps': { body: [] },
    'GET /api/account/members': { body: people },
    'DELETE /api/account/invites/u2': { status: 409, body: { error: { code: 'conflict', message: 'That person has already joined' } } },
    'POST /api/account/invites/u2/resend': { status: 204 },
  });
  renderApp(<AppListPage />);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'People' });
  const reads = () => fetchMock.requests().filter((r) => r.url.endsWith('/api/account/members')).length;
  const before = reads();
  await user.click(await panel().findByRole('button', { name: 'Take back: the invitation to sam@example.com' }));
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Take back' }));
  expect(await panel().findByRole('alert')).toHaveTextContent('That person has already joined');
  expect(screen.queryByRole('alertdialog')).toBeNull();
  await vi.waitFor(() => expect(reads()).toBe(before + 1));
  expect(panel().getByRole('status', { name: 'Invitations' })).toBeEmptyDOMElement();
  // A later success leaves no old refusal standing.
  await user.click(panel().getByRole('button', { name: 'Send again: the invitation to sam@example.com' }));
  await vi.waitFor(() => expect(panel().getByRole('status', { name: 'Invitations' })).toHaveTextContent('The invitation was sent to sam@example.com again.'));
  expect(panel().queryByRole('alert')).toBeNull();
});

test('the panel says one thing at a time: an invitation from the form takes away the line about one sent again, and the other way round', async () => {
  mockApi({
    'GET /api/me': { body: owner },
    'GET /api/apps': { body: [] },
    'GET /api/account/members': { body: people },
    'POST /api/account/invites/u2/resend': { status: 204 },
    'POST /api/account/invites': { status: 201, body: { ok: true } },
  });
  renderApp(<AppListPage />);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'People' });
  const again = await panel().findByRole('button', { name: 'Send again: the invitation to sam@example.com' });
  // The name a screen reader or a voice command uses begins with the words the button shows.
  expect(again.getAttribute('aria-label')!.startsWith(again.textContent!)).toBe(true);
  const said = () => panel().getAllByRole('status').map((s) => s.textContent).filter(Boolean);
  // Both lines are there from the start, so each one's words are read out when they come.
  expect(panel().getAllByRole('status').map((s) => s.getAttribute('aria-label')).sort()).toEqual(['Invitation', 'Invitations']);
  await user.click(again);
  await vi.waitFor(() => expect(said()).toEqual(['The invitation was sent to sam@example.com again.']));
  await user.type(panel().getByLabelText('Invite by email'), 'miguel@example.com');
  await user.click(panel().getByRole('button', { name: 'Invite' }));
  await vi.waitFor(() => expect(said()).toEqual(['Invitation sent to miguel@example.com.']));
  await user.click(again);
  await vi.waitFor(() => expect(said()).toEqual(['The invitation was sent to sam@example.com again.']));
});

test('a long address in the status line, or on an auth page, wraps rather than widening the page on a phone', () => {
  // jsdom lays nothing out; the width is measured in the browser tests. This keeps the rules that make it fit.
  const styles = readFileSync(join(__dirname, '../styles.css'), 'utf8');
  expect(/\.members-status \{[^}]*overflow-wrap: anywhere;/.exec(styles)).not.toBeNull();
  expect(/\.auth-page \{[^}]*overflow-wrap: anywhere;/.exec(styles)).not.toBeNull();
  expect(/\.auth-link \{[^}]*min-height: var\(--tap\);/.exec(styles)).not.toBeNull();
});
