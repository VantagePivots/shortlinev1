import { trackHarnesses, type Harness } from './harness.js';

// A password is hashed on purpose slowly, so the tests here watch when it is hashed and can hold one hash until told.
const hashing = vi.hoisted(() => ({ calls: 0, hold: null as Promise<void> | null }));
vi.mock('../src/auth/passwords.js', async (original) => {
  const real = await original<typeof import('../src/auth/passwords.js')>();
  return {
    ...real,
    hashPassword: async (plain: string) => {
      hashing.calls += 1;
      // Only a password being chosen is held, so the held one is the new password of the change below.
      if (hashing.hold && plain === 'held new password') await hashing.hold;
      return real.hashPassword(plain);
    },
  };
});

const makeHarness = trackHarnesses();
const post = (h: Harness, url: string, payload: object, cookie?: string) => h.app.inject({ method: 'POST', url, payload, ...(cookie ? { headers: { cookie } } : {}) });
const login = (h: Harness, email: string, password: string) => post(h, '/api/auth/login', { email, password });

beforeEach(() => { hashing.calls = 0; hashing.hold = null; });

test('a reset or an invitation link that no longer works is refused before any password is hashed', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  await post(h, '/api/account/invites', { email: 'sam@example.com' }, o.cookie);
  const before = hashing.calls;
  const reset = await post(h, '/api/auth/reset', { token: 'not-a-link', password: 'a new long password' });
  const accept = await post(h, '/api/auth/accept-invite', { token: 'not-a-link', password: 'a new long password' });
  expect([reset.statusCode, accept.statusCode]).toEqual([422, 422]);
  expect(reset.json().error.message).toBe('This link no longer works. Ask for a new one.');
  expect(accept.json().error.message).toBe('That invitation link is no longer valid');
  expect(hashing.calls).toBe(before);
  // A link that works is hashed for once, as before.
  const link = (await h.sentTo('sam@example.com')).text.match(/token=(\S+)/)![1]!;
  expect((await post(h, '/api/auth/accept-invite', { token: link, password: 'a new long password' })).statusCode).toBe(200);
  expect(hashing.calls).toBe(before + 1);
});

test('a password changed while another change was being made is not overwritten: the second says the current password is wrong', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  let release!: () => void;
  hashing.hold = new Promise<void>((resolve) => { release = resolve; });
  // The first has checked the current password and is hashing its new one; a reset from another device lands meanwhile.
  const first = post(h, '/api/account/password', { current: 'correct horse 1', password: 'held new password' }, o.cookie);
  await vi.waitFor(() => expect(hashing.calls).toBeGreaterThan(1));
  const { hashPassword } = await vi.importActual<typeof import('../src/auth/passwords.js')>('../src/auth/passwords.js');
  await h.pool.query("update core.users set password_hash = $1 where email = 'dana@example.com'", [await hashPassword('changed elsewhere 1')]);
  release();
  const answer = await first;
  expect([answer.statusCode, answer.json().error.fields]).toEqual([422, { current: 'That is not your current password' }]);
  expect([(await login(h, 'dana@example.com', 'held new password')).statusCode, (await login(h, 'dana@example.com', 'changed elsewhere 1')).statusCode]).toEqual([401, 200]);
  // Nobody was signed out or told by the change that did not happen.
  expect((await h.pool.query('select count(*)::int as n from core.sessions where user_id = $1', [o.userId])).rows[0].n).toBeGreaterThan(0);
});

test('a reset also verifies an address that was waiting to be, and clears the failed sign-ins held against it', async () => {
  const h = await makeHarness();
  expect((await post(h, '/api/auth/signup', { email: 'dana@example.com', password: 'correct horse 1', accountName: 'Calaway Farms' })).statusCode).toBe(201);
  expect((await login(h, 'dana@example.com', 'correct horse 1')).json().error.code).toBe('email_unverified');
  for (let i = 0; i < 3; i += 1) await login(h, 'dana@example.com', 'wrong password');
  expect((await h.pool.query("select count(*)::int as n from core.login_failures where email = 'dana@example.com'")).rows[0].n).toBe(3);
  await post(h, '/api/auth/forgot', { email: 'dana@example.com' });
  const mail = await h.sentTo('dana@example.com');
  const token = new URL(mail.text.match(/https?:\S+/)![0]).searchParams.get('token');
  expect((await post(h, '/api/auth/reset', { token, password: 'a new long password' })).statusCode).toBe(204);
  expect((await h.pool.query("select email_verified_at is not null as verified from core.users where email = 'dana@example.com'")).rows).toEqual([{ verified: true }]);
  expect((await h.pool.query("select count(*)::int as n from core.login_failures where email = 'dana@example.com'")).rows[0].n).toBe(0);
  expect((await login(h, 'dana@example.com', 'a new long password')).statusCode).toBe(200);
});
