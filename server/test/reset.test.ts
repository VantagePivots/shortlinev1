import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
const post = (h: Harness, url: string, payload: object, cookie?: string) => h.app.inject({ method: 'POST', url, payload, ...(cookie ? { headers: { cookie } } : {}) });
const login = (h: Harness, email: string, password: string) => post(h, '/api/auth/login', { email, password });
const linkTo = async (h: Harness, email: string, path: string) => {
  const mail = await h.sentTo(email);
  const url = new URL(mail.text.match(/https?:\S+/)![0]);
  expect(url.pathname).toBe(path);
  return { token: url.searchParams.get('token')!, mail };
};
const INVALID = { error: { code: 'invalid', message: 'This link no longer works. Ask for a new one.' } };

test('a forgotten password: a link by email, a new password, and the old one no longer works', async () => {
  const h = await makeHarness();
  await h.signUpVerified('dana@example.com', 'Calaway Farms');
  expect((await post(h, '/api/auth/forgot', { email: ' Dana@Example.com ' })).statusCode).toBe(202);
  const { token, mail } = await linkTo(h, 'dana@example.com', '/reset');
  expect(mail.subject).toBe('Choose a new Shortline password');
  expect(mail.text).toMatch(/^Someone asked to choose a new password for the Shortline account of this address\. If it was you, use this link:\n\nhttp:\/\/localhost:5173\/reset\?token=\S+\n\nIt works for one hour, and once\. If it was not you, nothing has changed and you can ignore this email\.\n\n--\nShortline \(http:\/\/localhost:5173\) sent this to dana@example\.com because a new password was asked for at this address\.$/);
  for (const [password, words] of [['short', 'Use at least 10 characters'], ['x'.repeat(201), 'Keep the password under 200 characters']] as const) {
    expect((await post(h, '/api/auth/reset', { token, password })).json().error.fields).toEqual({ password: words });
  }
  expect((await post(h, '/api/auth/reset', { token, password: 'a new long password' })).statusCode).toBe(204);
  expect([(await login(h, 'dana@example.com', 'correct horse 1')).statusCode, (await login(h, 'dana@example.com', 'a new long password')).statusCode]).toEqual([401, 200]);
  const told = await h.sentTo('dana@example.com');
  expect([told.subject, /^The password of your Shortline account was changed on \d{4}-\d{2}-\d{2}\. If it was you, there is nothing to do\.\n\nIf it was not you, choose a new password now: http:\/\/localhost:5173\/forgot\n\n--\n/.test(told.text)]).toEqual(['Your Shortline password was changed', true]);
  // Only its hash was ever kept.
  expect((await h.pool.query("select count(*)::int as n from core.email_tokens where token_hash = $1", [token])).rows).toEqual([{ n: 0 }]);
});

test('a reset link works once, for an hour, and only the newest', async () => {
  const h = await makeHarness();
  await h.signUpVerified('dana@example.com');
  const ask = async () => { expect((await post(h, '/api/auth/forgot', { email: 'dana@example.com' })).statusCode).toBe(202); return (await linkTo(h, 'dana@example.com', '/reset')).token; };
  const first = await ask();
  const second = await ask();
  expect((await post(h, '/api/auth/reset', { token: first, password: 'a new long password' })).json()).toEqual(INVALID);
  expect((await post(h, '/api/auth/reset', { token: second, password: 'a new long password' })).statusCode).toBe(204);
  expect((await post(h, '/api/auth/reset', { token: second, password: 'another long password' })).json()).toEqual(INVALID);
  const late = await ask();
  expect((await h.pool.query("select round(extract(epoch from expires_at - now()) / 60)::int as minutes from core.email_tokens where purpose = 'reset' and used_at is null")).rows).toEqual([{ minutes: 60 }]);
  await h.pool.query("update core.email_tokens set expires_at = now() - interval '1 second' where purpose = 'reset' and used_at is null");
  expect((await post(h, '/api/auth/reset', { token: late, password: 'another long password' })).json()).toEqual(INVALID);
  for (const token of ['', 'nope', null, 5]) expect((await post(h, '/api/auth/reset', { token, password: 'another long password' })).json()).toEqual(INVALID);
  // A verification link is no reset link, and the other way round.
  await post(h, '/api/auth/signup', { email: 'new@example.com', password: 'correct horse 1', accountName: 'New' });
  const verify = (await linkTo(h, 'new@example.com', '/verify')).token;
  expect((await post(h, '/api/auth/reset', { token: verify, password: 'another long password' })).json()).toEqual(INVALID);
  // Four reset emails are over the hourly limit: the count is cleared so this asks for a fourth.
  await h.pool.query('delete from core.throttle');
  expect((await post(h, '/api/auth/verify', { token: await ask() })).statusCode).toBe(422);
});

test('asking says the same thing whoever the address is, and writes nothing for an address nobody has', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  await post(h, '/api/account/invites', { email: 'invited@example.com' }, o.cookie);
  await h.mail.drain();
  const before = h.mailer.sent.length;
  const answers = [];
  for (const email of ['dana@example.com', 'nobody@example.com', 'invited@example.com']) {
    for (const url of ['/api/auth/forgot', '/api/auth/resend-verification']) { const r = await post(h, url, { email }); answers.push([r.statusCode, r.body]); }
  }
  expect(new Set(answers.map((a) => JSON.stringify(a)))).toEqual(new Set([JSON.stringify([202, '{"ok":true}'])]));
  await h.mail.drain();
  // One mail in all: the reset link of the one person who has a password. Nobody is told an address is unknown.
  expect(h.mailer.sent.slice(before).map((m) => [m.to, m.subject])).toEqual([['dana@example.com', 'Choose a new Shortline password']]);
  expect((await post(h, '/api/auth/forgot', { email: 'not an address' })).json().error.fields).toEqual({ email: 'Enter a valid email address' });
});

test('a reset ends every session of the person; a change of password ends every other one', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  const cookieOf = async (password: string) => String((await login(h, 'dana@example.com', password)).headers['set-cookie']).split(';')[0]!;
  const phone = await cookieOf('correct horse 1');
  const me = (cookie: string) => h.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } }).then((r) => r.statusCode);
  // Changed while signed in: this device stays, the other is signed out.
  expect((await post(h, '/api/account/password', { current: 'wrong password', password: 'a new long password' }, o.cookie)).json().error.fields).toEqual({ current: 'That is not your current password' });
  expect((await post(h, '/api/account/password', { current: 'correct horse 1', password: 'short' }, o.cookie)).json().error.fields).toEqual({ password: 'Use at least 10 characters' });
  expect((await post(h, '/api/account/password', { current: 'correct horse 1', password: 'a new long password' }, o.cookie)).statusCode).toBe(204);
  expect([await me(o.cookie), await me(phone)]).toEqual([200, 401]);
  expect((await h.sentTo('dana@example.com')).subject).toBe('Your Shortline password was changed');
  expect((await post(h, '/api/account/password', { current: 'x', password: 'y' })).statusCode).toBe(401);
  // Reset from a link: every device is signed out, this one too.
  const tablet = await cookieOf('a new long password');
  await post(h, '/api/auth/forgot', { email: 'dana@example.com' });
  const { token } = await linkTo(h, 'dana@example.com', '/reset');
  expect((await post(h, '/api/auth/reset', { token, password: 'a third long password' })).statusCode).toBe(204);
  expect([await me(o.cookie), await me(tablet)]).toEqual([401, 401]);
  // Another person of the account keeps theirs.
  const sam = await h.invitedMember((await cookieOf('a third long password')), 'sam@example.com');
  await post(h, '/api/auth/forgot', { email: 'dana@example.com' });
  await post(h, '/api/auth/reset', { token: (await linkTo(h, 'dana@example.com', '/reset')).token, password: 'a fourth long password' });
  expect(await me(sam.cookie)).toBe(200);
});

test('a verification email is sent again with a new link, and the older link stops working', async () => {
  const h = await makeHarness();
  await post(h, '/api/auth/signup', { email: 'ben@example.com', password: 'correct horse 1', accountName: 'Calaway Farms' });
  const first = (await linkTo(h, 'ben@example.com', '/verify')).token;
  expect((await post(h, '/api/auth/resend-verification', { email: 'ben@example.com' })).statusCode).toBe(202);
  const second = (await linkTo(h, 'ben@example.com', '/verify')).token;
  expect(second).not.toBe(first);
  expect((await post(h, '/api/auth/verify', { token: first })).statusCode).toBe(422);
  expect((await post(h, '/api/auth/verify', { token: second })).statusCode).toBe(204);
  // Verified, there is nothing to send again.
  await post(h, '/api/auth/resend-verification', { email: 'ben@example.com' });
  await h.mail.drain();
  expect(h.mailer.sent.filter((m) => m.subject === 'Verify your email address')).toHaveLength(2);
});
