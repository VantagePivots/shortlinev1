// server/test/throttle.test.ts
import { THROTTLE_MESSAGES } from '@shortline/shared/auth';
import { THROTTLES, networkOf, throttle } from '../src/auth/throttle.js';
import { purgeOld } from '../src/auth/purge.js';
import { trackHarnesses, type Harness } from './harness.js';

// Each sign-up hashes a password and these tests make dozens, some ten at once: a loaded machine, or the CI's, may take well over
// the default 20 seconds for one, which is no failure.
vi.setConfig({ testTimeout: 120_000 });

const makeHarness = trackHarnesses();
const post = (h: Harness, url: string, payload: object, headers: Record<string, string> = {}) => h.app.inject({ method: 'POST', url, payload, headers });
const signup = (h: Harness, email: string, headers?: Record<string, string>) => post(h, '/api/auth/signup', { email, password: 'correct horse 1', accountName: 'Farm' }, headers);
const refused = (words: string) => [429, { error: { code: 'rate_limited', message: words } }];
const answer = (r: { statusCode: number; json(): unknown }) => [r.statusCode, r.json()];

test('the limits are stated once, and their words say them', () => {
  expect(Object.values(THROTTLES).map((t) => [t.what, t.limit, t.minutes])).toEqual([['signup-net', 10, 60], ['verify-mail', 3, 60], ['reset-mail', 3, 60], ['invite-account', 20, 60], ['invite-address', 3, 1440], ['invite-signup', 3, 1440], ['billing-checkout', 10, 60]]);
  expect([THROTTLES.verifyMail.words === THROTTLE_MESSAGES.verifyMail, THROTTLES.resetMail.words === THROTTLE_MESSAGES.resetMail, THROTTLES.signUpNet.words === THROTTLE_MESSAGES.signUp, THROTTLES.inviteAccount.words.includes('20 invitations'), THROTTLES.inviteAddress.words.includes('three times'), THROTTLES.inviteSignUp.words === THROTTLES.inviteAddress.words]).toEqual([true, true, true, true, true, true]);
});

test('a count is kept for its window and its key only', async () => {
  const h = await makeHarness();
  let now = new Date('2026-12-07T12:00:00Z');
  const t = { what: 'test', limit: 2, minutes: 60, words: 'Too often.' };
  await throttle(h.pool, t, 'A@Example.com', () => now);
  await throttle(h.pool, t, 'a@example.com', () => now);
  await expect(throttle(h.pool, t, 'a@example.com ', () => now)).rejects.toMatchObject({ code: 'rate_limited', message: 'Too often.' });
  await throttle(h.pool, t, 'b@example.com', () => now);
  await throttle(h.pool, { ...t, what: 'other' }, 'a@example.com', () => now);
  now = new Date(now.getTime() + 3_600_001);
  await throttle(h.pool, t, 'a@example.com', () => now);
  // A refusal is not itself counted.
  expect((await h.pool.query("select count(*)::int as n from core.throttle where what = 'test' and key = 'a@example.com'")).rows).toEqual([{ n: 3 }]);
});

test('each throttle refuses past its limit in words and lets everyone else through', async () => {
  const h = await makeHarness();
  // Reset links: three to one address in an hour, whether or not it has an account.
  for (const email of ['dana@example.com', 'nobody@example.com']) {
    for (let i = 0; i < 3; i += 1) expect((await post(h, '/api/auth/forgot', { email })).statusCode).toBe(202);
    expect(answer(await post(h, '/api/auth/forgot', { email }))).toEqual(refused(THROTTLE_MESSAGES.resetMail));
  }
  expect((await post(h, '/api/auth/forgot', { email: 'someone@example.com' })).statusCode).toBe(202);
  // Verification emails: the sign-up is the first.
  expect((await signup(h, 'ben@example.com')).statusCode).toBe(201);
  for (let i = 0; i < 2; i += 1) expect((await post(h, '/api/auth/resend-verification', { email: 'ben@example.com' })).statusCode).toBe(202);
  expect(answer(await post(h, '/api/auth/resend-verification', { email: 'BEN@example.com' }))).toEqual(refused(THROTTLE_MESSAGES.verifyMail));
  // Invitations: three to one address in a day, twenty of one account in an hour; another account is not held up.
  const o = await h.signUpVerified('dana@example.com');
  const invite = (email: string, cookie = o.cookie) => post(h, '/api/account/invites', { email }, { cookie });
  expect((await invite('sam@example.com')).statusCode).toBe(201);
  const sam = (await h.pool.query<{ id: string }>("select id from core.users where email = 'sam@example.com'")).rows[0]!.id;
  for (let i = 0; i < 2; i += 1) expect((await post(h, `/api/account/invites/${sam}/resend`, {}, { cookie: o.cookie })).statusCode).toBe(204);
  expect(answer(await post(h, `/api/account/invites/${sam}/resend`, {}, { cookie: o.cookie }))).toEqual(refused(THROTTLE_MESSAGES.inviteAddress));
  for (let i = 0; i < 17; i += 1) expect((await invite(`p${i}@example.com`)).statusCode).toBe(201);
  expect(answer(await invite('one-more@example.com'))).toEqual(refused(THROTTLE_MESSAGES.inviteAccount));
  expect((await h.pool.query("select count(*)::int as n from core.users where email = 'one-more@example.com'")).rows).toEqual([{ n: 0 }]);
  const other = await h.signUpVerified('other@example.com');
  expect((await invite('theirs@example.com', other.cookie)).statusCode).toBe(201);
});

test('behind the proxy a visitor is counted by their own address: the eleventh sign-up from one is refused, and another visitor is not', async () => {
  const h = await makeHarness({ trustProxy: true });
  const from = (ip: string) => ({ 'x-forwarded-for': ip });
  for (let i = 0; i < 10; i += 1) expect((await signup(h, `a${i}@example.com`, from('203.0.113.7'))).statusCode).toBe(201);
  expect(answer(await signup(h, 'a10@example.com', from('203.0.113.7')))).toEqual(refused(THROTTLE_MESSAGES.signUp));
  expect((await signup(h, 'b0@example.com', from('203.0.113.8'))).statusCode).toBe(201);
  expect((await h.pool.query("select count(*)::int as n from core.users where email = 'a10@example.com'")).rows).toEqual([{ n: 0 }]);
});

test('the purge removes what is no longer needed and nothing that is', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  await h.pool.query(`insert into core.login_failures (email, failed_at) values ('x@example.com', now() - interval '3 days'), ('x@example.com', now() - interval '1 hour')`);
  await h.pool.query(`insert into core.throttle (what, key, at) values ('t', 'k', now() - interval '3 days'), ('t', 'k', now())`);
  await h.pool.query(`insert into core.sessions (id, user_id, token_hash, expires_at) values (gen_random_uuid(), $1, 'old', now() - interval '1 minute')`, [o.userId]);
  await h.pool.query(`insert into core.email_tokens (id, user_id, purpose, token_hash, expires_at, used_at) values
    (gen_random_uuid(), $1, 'reset', 'used-long-ago', now() + interval '1 hour', now() - interval '8 days'),
    (gen_random_uuid(), $1, 'reset', 'ended-long-ago', now() - interval '8 days', null),
    (gen_random_uuid(), $1, 'reset', 'open', now() + interval '1 hour', null)`, [o.userId]);
  expect(await purgeOld(h.pool)).toBe(5);
  expect((await h.pool.query(`select (select count(*) from core.login_failures)::int as failures, (select count(*) from core.throttle where what = 't')::int as counts,
    (select count(*) from core.sessions)::int as sessions, (select count(*) from core.email_tokens where purpose = 'reset')::int as links`)).rows).toEqual([{ failures: 1, counts: 1, sessions: 1, links: 1 }]);
  expect(await purgeOld(h.pool)).toBe(0);
});

test('a loopback address is never counted for sign-ups, and the verification count is by the address', async () => {
  const h = await makeHarness();
  for (let i = 0; i < 12; i += 1) expect((await signup(h, `l${i}@example.com`)).statusCode).toBe(201);
  expect((await h.pool.query("select count(*)::int as n from core.throttle where what = 'signup-net'")).rows).toEqual([{ n: 0 }]);
  const proxied = await makeHarness({ trustProxy: true });
  for (const ip of ['::1', '::ffff:127.0.0.1', '127.0.0.1']) {
    for (let i = 0; i < 11; i += 1) expect((await signup(proxied, `${ip.replace(/[^0-9a-f]/g, '')}-${i}@example.com`, { 'x-forwarded-for': ip })).statusCode).toBe(201);
  }
});

test('a sign-up for an address over the verification throttle is refused, whether or not it has an account', async () => {
  const h = await makeHarness();
  await h.signUpVerified('dana@example.com');
  await post(h, '/api/auth/resend-verification', { email: 'dana@example.com' });
  expect((await signup(h, 'dana@example.com')).statusCode).toBe(201);
  expect(answer(await signup(h, 'dana@example.com'))).toEqual(refused(THROTTLE_MESSAGES.verifyMail));
  expect(answer(await signup(h, 'fresh@example.com'))).toEqual([201, { ok: true }]);
  for (let i = 0; i < 2; i += 1) await post(h, '/api/auth/resend-verification', { email: 'fresh@example.com' });
  expect(answer(await signup(h, 'fresh@example.com'))).toEqual(refused(THROTTLE_MESSAGES.verifyMail));
  expect((await h.pool.query("select count(*)::int as n from core.users where email = 'fresh@example.com'")).rows).toEqual([{ n: 1 }]);
});

test('a sign-up with the address of someone invited who never joined sends their invitation again, counted apart from the owner, and says nothing of it', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  await post(h, '/api/account/invites', { email: 'sam@example.com' }, { cookie: o.cookie });
  const sent = async () => (await h.pool.query("select count(*)::int as n from core.mail where kind = 'invite'")).rows[0].n;
  const counted = async (what: string) => (await h.pool.query('select count(*)::int as n from core.throttle where what = $1 and key = $2', [what, 'sam@example.com'])).rows[0].n;
  expect(await sent()).toBe(1);
  expect((await signup(h, 'sam@example.com')).statusCode).toBe(201);
  expect(await sent()).toBe(2);
  expect([await counted('invite-address'), await counted('invite-signup')]).toEqual([1, 1]);
  // Three sign-ups are all a stranger gets in an hour, and the owner's own allowance is untouched by them.
  for (let i = 0; i < 2; i += 1) expect((await signup(h, 'sam@example.com')).statusCode).toBe(201);
  expect(await sent()).toBe(4);
  expect(answer(await signup(h, 'sam@example.com'))).toEqual(refused(THROTTLE_MESSAGES.verifyMail));
  // Past the sign-up allowance for the day: the same answer, no mail.
  await h.pool.query("delete from core.throttle where what = 'verify-mail'");
  expect(answer(await signup(h, 'sam@example.com'))).toEqual([201, { ok: true }]);
  expect(await sent()).toBe(4);
  const sam = (await h.pool.query<{ id: string }>("select id from core.users where email = 'sam@example.com'")).rows[0]!.id;
  expect((await post(h, `/api/account/invites/${sam}/resend`, {}, { cookie: o.cookie })).statusCode).toBe(204);
  expect(await counted('invite-address')).toBe(2);
});

test('a burst of requests for one key lets through exactly the limit', async () => {
  const h = await makeHarness();
  for (let round = 0; round < 20; round += 1) {
    const email = `burst${round}@example.com`;
    const answers = await Promise.all(Array.from({ length: 10 }, () => post(h, '/api/auth/forgot', { email })));
    expect(answers.filter((r) => r.statusCode === 202).length, email).toBe(3);
    expect(answers.filter((r) => r.statusCode === 429).length, email).toBe(7);
  }
});

test('a visitor on IPv6 is counted by the first 64 bits of the address, an IPv4-mapped one as its IPv4', async () => {
  expect(['203.0.113.7', '::ffff:203.0.113.7', '2001:db8:1:2:3:4:5:6', '2001:DB8:1:2::9', '2001:db8::1', 'fe80::1%eth0', '::ffff:7f00:1'].map(networkOf)).toEqual([
    '203.0.113.7', '203.0.113.7', '2001:0db8:0001:0002::/64', '2001:0db8:0001:0002::/64', '2001:0db8:0000:0000::/64', 'fe80:0000:0000:0000::/64', '127.0.0.1']);
  const h = await makeHarness({ trustProxy: true });
  const from = (ip: string) => ({ 'x-forwarded-for': ip });
  for (let i = 0; i < 10; i += 1) expect((await signup(h, `v${i}@example.com`, from(`2001:db8:5:6:${i}::1`))).statusCode).toBe(201);
  expect(answer(await signup(h, 'v10@example.com', from('2001:db8:5:6:ffff:1:2:3')))).toEqual(refused(THROTTLE_MESSAGES.signUp));
  expect((await signup(h, 'w0@example.com', from('2001:db8:5:7::1'))).statusCode).toBe(201);
});
test('behind one proxy the visitor is the address the proxy appended, not one the client wrote before it; without a proxy the header is ignored', async () => {
  const behind = await makeHarness({ trustProxy: true });
  expect((await signup(behind, 'p0@example.com', { 'x-forwarded-for': '1.2.3.4, 203.0.113.9' })).statusCode).toBe(201);
  expect((await behind.pool.query("select key from core.throttle where what = 'signup-net'")).rows).toEqual([{ key: '203.0.113.9' }]);
  const open = await makeHarness();
  for (let i = 0; i < 12; i += 1) expect((await signup(open, `q${i}@example.com`, { 'x-forwarded-for': `198.51.100.${i}` })).statusCode).toBe(201);
  expect((await open.pool.query("select count(*)::int as n from core.throttle where what = 'signup-net'")).rows).toEqual([{ n: 0 }]);
});

test('behind a proxy that sends no X-Forwarded-For every visitor reads as this machine: not counted, and the server says so', async () => {
  const h = await makeHarness({ trustProxy: true });
  const warn = vi.spyOn(h.app.log, 'warn');
  expect((await signup(h, 'np0@example.com')).statusCode).toBe(201);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(String(warn.mock.calls[0]![1])).toContain('X-Forwarded-For');
  // Never the visitor's address or the one signing up.
  expect(JSON.stringify(warn.mock.calls)).not.toContain('np0@example.com');
  expect((await h.pool.query("select count(*)::int as n from core.throttle where what = 'signup-net'")).rows).toEqual([{ n: 0 }]);
  // A visitor the proxy named is counted and nothing is said; with no proxy configured a loopback visitor is development.
  expect((await signup(h, 'np1@example.com', { 'x-forwarded-for': '203.0.113.9' })).statusCode).toBe(201);
  expect(warn).toHaveBeenCalledTimes(1);
  const open = await makeHarness();
  const quiet = vi.spyOn(open.app.log, 'warn');
  expect((await signup(open, 'np2@example.com')).statusCode).toBe(201);
  expect(quiet).not.toHaveBeenCalled();
});
