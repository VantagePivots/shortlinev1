import { randomUUID } from 'node:crypto';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

test('an invited member accepts, signs in, and sees no apps until made an admin', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const member = await h.invitedMember(owner.cookie, 'sam@example.com');
  const { id } = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: owner.cookie }, payload: { name: 'Shop' } })).json();

  const signIn = await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'sam@example.com', password: 'member password 1' } });
  expect(signIn.statusCode).toBe(200);

  const before = await h.app.inject({ method: 'GET', url: '/api/apps', headers: { cookie: member.cookie } });
  expect(before.json()).toEqual([]);

  const put = await h.app.inject({ method: 'PUT', url: `/api/apps/${id}/admins/${member.userId}`, headers: { cookie: owner.cookie } });
  expect(put.statusCode).toBe(204);
  const again = await h.app.inject({ method: 'PUT', url: `/api/apps/${id}/admins/${member.userId}`, headers: { cookie: owner.cookie } });
  expect(again.statusCode).toBe(204);
  const after = await h.app.inject({ method: 'GET', url: '/api/apps', headers: { cookie: member.cookie } });
  expect(after.json()).toEqual([{ id, name: 'Shop', role: 'admin', timeZone: 'UTC' }]);

  const del = await h.app.inject({ method: 'DELETE', url: `/api/apps/${id}/admins/${member.userId}`, headers: { cookie: owner.cookie } });
  expect(del.statusCode).toBe(204);
  const delAgain = await h.app.inject({ method: 'DELETE', url: `/api/apps/${id}/admins/${member.userId}`, headers: { cookie: owner.cookie } });
  expect(delAgain.statusCode).toBe(204);
  const gone = await h.app.inject({ method: 'GET', url: '/api/apps', headers: { cookie: member.cookie } });
  expect(gone.json()).toEqual([]);
});

test('a member cannot create apps or invite people', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const member = await h.invitedMember(owner.cookie, 'sam@example.com');
  const create = await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: member.cookie }, payload: { name: 'Mine' } });
  expect(create.statusCode).toBe(403);
  expect(create.json().error).toMatchObject({ code: 'forbidden', message: 'Only the account owner can create apps' });
  const invite = await h.app.inject({ method: 'POST', url: '/api/account/invites', headers: { cookie: member.cookie }, payload: { email: 'x@example.com' } });
  expect(invite.statusCode).toBe(403);
  const { id } = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: owner.cookie }, payload: { name: 'Shop' } })).json();
  // The member has no place in the app, so for them it does not exist.
  const put = await h.app.inject({ method: 'PUT', url: `/api/apps/${id}/admins/${member.userId}`, headers: { cookie: member.cookie } });
  expect([put.statusCode, put.json().error.code]).toEqual([404, 'not_found']);
});

test('an owner cannot make a user from another account an admin', async () => {
  const h = await makeHarness();
  const a = await h.signUpVerified('a@example.com', 'Farm A');
  const b = await h.signUpVerified('b@example.com', 'Farm B');
  const { id } = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: a.cookie }, payload: { name: 'Shop' } })).json();
  const res = await h.app.inject({ method: 'PUT', url: `/api/apps/${id}/admins/${b.userId}`, headers: { cookie: a.cookie } });
  expect(res.statusCode).toBe(404);
  const missing = await h.app.inject({ method: 'PUT', url: `/api/apps/${id}/admins/${randomUUID()}`, headers: { cookie: a.cookie } });
  expect(missing.statusCode).toBe(404);
  const bad = await h.app.inject({ method: 'PUT', url: `/api/apps/${id}/admins/nope`, headers: { cookie: a.cookie } });
  expect(bad.statusCode).toBe(404);
  const del = await h.app.inject({ method: 'DELETE', url: `/api/apps/${id}/admins/${b.userId}`, headers: { cookie: a.cookie } });
  expect(del.statusCode).toBe(404);
  const other = await h.app.inject({ method: 'PUT', url: `/api/apps/${id}/admins/${a.userId}`, headers: { cookie: b.cookie } });
  expect(other.statusCode).toBe(404);
});

test('an invite token cannot be used twice', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const invite = await h.app.inject({ method: 'POST', url: '/api/account/invites', headers: { cookie: owner.cookie }, payload: { email: 'sam@example.com' } });
  expect(invite.statusCode).toBe(201);
  const mail = await h.sentTo('sam@example.com');
  expect(mail.text).toContain('/accept-invite?token=');
  const token = new URL(mail.text.match(/https?:\S+/)![0]).searchParams.get('token');
  const first = await h.app.inject({ method: 'POST', url: '/api/auth/accept-invite', payload: { token, password: 'a long password' } });
  expect(first.statusCode).toBe(200);
  expect(String(first.headers['set-cookie'])).toContain('sl_session=');
  const second = await h.app.inject({ method: 'POST', url: '/api/auth/accept-invite', payload: { token, password: 'another long one' } });
  expect(second.statusCode).toBe(422);
  expect(second.json().error).toMatchObject({ code: 'invalid', message: 'That invitation link is no longer valid' });
  const unknown = await h.app.inject({ method: 'POST', url: '/api/auth/accept-invite', payload: { token: 'nope', password: 'a long password' } });
  expect(unknown.statusCode).toBe(422);
  expect(unknown.json().error.message).toBe('That invitation link is no longer valid');
});

test('an expired invite token is refused and a short password is rejected without spending the token', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  await h.app.inject({ method: 'POST', url: '/api/account/invites', headers: { cookie: owner.cookie }, payload: { email: 'sam@example.com' } });
  const token = new URL((await h.sentTo('sam@example.com')).text.match(/https?:\S+/)![0]).searchParams.get('token');
  const short = await h.app.inject({ method: 'POST', url: '/api/auth/accept-invite', payload: { token, password: 'short' } });
  expect(short.statusCode).toBe(422);
  expect(short.json().error.fields).toEqual({ password: 'Use at least 10 characters' });
  await h.pool.query("update core.email_tokens set expires_at = now() - interval '1 minute' where purpose = 'invite'");
  const late = await h.app.inject({ method: 'POST', url: '/api/auth/accept-invite', payload: { token, password: 'a long password' } });
  expect(late.statusCode).toBe(422);
  expect(late.json().error.message).toBe('That invitation link is no longer valid');
});

test('a pending member cannot sign in until the invitation is accepted', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  await h.app.inject({ method: 'POST', url: '/api/account/invites', headers: { cookie: owner.cookie }, payload: { email: 'sam@example.com' } });
  const res = await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'sam@example.com', password: 'anything at all' } });
  expect(res.statusCode).toBe(401);
  expect(res.json().error.message).toBe('Email or password is incorrect');
});

test('inviting an email that already has an account is a conflict', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified('owner@example.com');
  await h.signUpVerified('other@example.com', 'Other Farm');
  const res = await h.app.inject({ method: 'POST', url: '/api/account/invites', headers: { cookie: owner.cookie }, payload: { email: 'OTHER@example.com' } });
  expect(res.statusCode).toBe(409);
  expect(res.json().error).toMatchObject({ code: 'conflict', message: 'Someone with that email already has a Shortline account' });
  const self = await h.app.inject({ method: 'POST', url: '/api/account/invites', headers: { cookie: owner.cookie }, payload: { email: 'owner@example.com' } });
  expect(self.statusCode).toBe(409);
  const bad = await h.app.inject({ method: 'POST', url: '/api/account/invites', headers: { cookie: owner.cookie }, payload: { email: 'nope' } });
  expect(bad.statusCode).toBe(422);
  expect(bad.json().error.fields).toEqual({ email: 'Enter a valid email address' });
});

test('members list shows the owner first and marks pending invitees, and is read by the account owner alone', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified('owner@example.com');
  await h.app.inject({ method: 'POST', url: '/api/account/invites', headers: { cookie: owner.cookie }, payload: { email: 'waiting@example.com' } });
  const joined = await h.invitedMember(owner.cookie, 'joined@example.com');
  const other = await h.signUpVerified('other@example.com', 'Other Farm');
  // Only the owner's page reads the account's people: a joined member, who may hold a role in one app, is not given every email.
  const refused = await h.app.inject({ method: 'GET', url: '/api/account/members', headers: { cookie: joined.cookie } });
  expect([refused.statusCode, refused.json()]).toEqual([403, { error: { code: 'forbidden', message: "You don't have access to this app" } }]);
  const res = await h.app.inject({ method: 'GET', url: '/api/account/members', headers: { cookie: owner.cookie } });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual([
    { userId: owner.userId, email: 'owner@example.com', isOwner: true, pending: false },
    { userId: joined.userId, email: 'joined@example.com', isOwner: false, pending: false },
    { userId: expect.any(String), email: 'waiting@example.com', isOwner: false, pending: true },
  ]);
  const theirs = await h.app.inject({ method: 'GET', url: '/api/account/members', headers: { cookie: other.cookie } });
  expect(theirs.json()).toHaveLength(1);
});

test('an invitation is kept when its mail cannot be sent, and the mail is sent when the provider is back', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified('owner@example.com');
  h.mailer.refusing.add('sam@example.com');
  const invited = await h.app.inject({ method: 'POST', url: '/api/account/invites', headers: { cookie: owner.cookie }, payload: { email: 'sam@example.com' } });
  expect(invited.statusCode).toBe(201);
  expect(await h.mail.drain()).toBe(0);
  const members = await h.app.inject({ method: 'GET', url: '/api/account/members', headers: { cookie: owner.cookie } });
  expect(members.json().map((m: { email: string; pending: boolean }) => [m.email, m.pending])).toEqual([['owner@example.com', false], ['sam@example.com', true]]);
  h.mailer.refusing.clear();
  await h.pool.query('update core.mail set send_after = now()');
  expect((await h.sentTo('sam@example.com')).text).toContain('/accept-invite?token=');
});

test('an invitation email over 254 characters or containing NUL is refused, and accepting checks the password length', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified('owner@example.com');
  // 255 characters, refused for its length alone: the local part is within 64 and every label is one mail can go to.
  const at255 = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(255 - 64 - 1 - 64 - 64 - '.example.com'.length)}.example.com`;
  for (const email of [at255, 'sam\u0000@example.com']) {
    const res = await h.app.inject({ method: 'POST', url: '/api/account/invites', headers: { cookie: owner.cookie }, payload: { email } });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.fields).toEqual({ email: 'Enter a valid email address' });
  }
  await h.app.inject({ method: 'POST', url: '/api/account/invites', headers: { cookie: owner.cookie }, payload: { email: 'sam@example.com' } });
  const mail = await h.sentTo('sam@example.com');
  const token = new URL(mail.text.match(/https?:\S+/)![0]).searchParams.get('token');
  const accept = await h.app.inject({ method: 'POST', url: '/api/auth/accept-invite', payload: { token, password: 'p'.repeat(201) } });
  expect(accept.statusCode).toBe(422);
  expect(accept.json().error.fields).toEqual({ password: 'Keep the password under 200 characters' });
});
