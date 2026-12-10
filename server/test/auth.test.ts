import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

const BAD = 'Email or password is incorrect';

test('sign up, verify, sign in, read /api/me', async () => {
  const h = await makeHarness();
  const body = { email: 'ben@example.com', password: 'correct horse 1', accountName: 'Calaway Farms' };
  expect((await h.app.inject({ method: 'POST', url: '/api/auth/signup', payload: body })).statusCode).toBe(201);
  const early = await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: body });
  expect(early.json().error.code).toBe('email_unverified');
  expect(early.json().error.message).toBe('Check your email to verify your address first');
  const token = new URL((await h.sentTo('ben@example.com')).text.match(/https?:\S+/)![0]).searchParams.get('token');
  expect((await h.app.inject({ method: 'POST', url: '/api/auth/verify', payload: { token } })).statusCode).toBe(204);
  const login = await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: body });
  const cookie = login.headers['set-cookie'] as string;
  expect(cookie).toMatch(/^sl_session=.+HttpOnly/);
  expect(cookie).toMatch(/SameSite=Lax/);
  const me = await h.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
  expect(me.json()).toMatchObject({ email: 'ben@example.com', accountName: 'Calaway Farms', isOwner: true });
});

test('wrong password and unknown email give the same answer', async () => {
  const h = await makeHarness();
  await h.signUpVerified('ben@example.com');
  const wrong = await h.app.inject({ method: 'POST', url: '/api/auth/login',
    payload: { email: 'ben@example.com', password: 'not the password' } });
  const unknown = await h.app.inject({ method: 'POST', url: '/api/auth/login',
    payload: { email: 'nobody@example.com', password: 'not the password' } });
  expect(wrong.statusCode).toBe(401);
  expect(unknown.statusCode).toBe(401);
  expect(wrong.json().error.message).toBe(BAD);
  expect(unknown.json()).toEqual(wrong.json());
});

test('a verify token works once', async () => {
  const h = await makeHarness();
  await h.app.inject({ method: 'POST', url: '/api/auth/signup',
    payload: { email: 'ben@example.com', password: 'correct horse 1', accountName: 'Farm' } });
  const token = new URL((await h.sentTo('ben@example.com')).text.match(/https?:\S+/)![0]).searchParams.get('token');
  expect((await h.app.inject({ method: 'POST', url: '/api/auth/verify', payload: { token } })).statusCode).toBe(204);
  const again = await h.app.inject({ method: 'POST', url: '/api/auth/verify', payload: { token } });
  expect(again.statusCode).toBe(422);
  expect(again.json().error.code).toBe('invalid');
});

test('the eleventh failed sign-in in 15 minutes is rate limited', async () => {
  const h = await makeHarness();
  await h.signUpVerified('ben@example.com');
  const attempt = () => h.app.inject({ method: 'POST', url: '/api/auth/login',
    payload: { email: 'ben@example.com', password: 'wrong wrong wrong' } });
  for (let i = 0; i < 10; i++) expect((await attempt()).statusCode).toBe(401);
  const eleventh = await attempt();
  expect(eleventh.statusCode).toBe(429);
  expect(eleventh.json().error.code).toBe('rate_limited');
});

test('passwords under 10 characters are refused', async () => {
  const h = await makeHarness();
  const res = await h.app.inject({ method: 'POST', url: '/api/auth/signup',
    payload: { email: 'ben@example.com', password: 'short', accountName: 'Farm' } });
  expect(res.statusCode).toBe(422);
  expect(res.json().error.code).toBe('invalid');
  expect(res.json().error.fields.password).toBe('Use at least 10 characters');
});

test('email match ignores case', async () => {
  const h = await makeHarness();
  await h.signUpVerified('Ben@Example.com');
  const login = await h.app.inject({ method: 'POST', url: '/api/auth/login',
    payload: { email: 'ben@example.com', password: 'correct horse 1' } });
  expect(login.statusCode).toBe(200);
  const dup = await h.app.inject({ method: 'POST', url: '/api/auth/signup',
    payload: { email: 'BEN@example.com', password: 'correct horse 1', accountName: 'Other' } });
  expect([dup.statusCode, dup.json()]).toEqual([201, { ok: true }]);
  expect((await h.pool.query("select count(*)::int as n from core.users where email = 'ben@example.com'")).rows).toEqual([{ n: 1 }]);
  expect((await h.sentTo('Ben@Example.com')).subject).toBe('Someone tried to sign up with your address');
});

test('signing up with an address that has an account answers as for a new one, makes nothing, and tells that address', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com', 'Calaway Farms');
  await h.app.inject({ method: 'POST', url: '/api/account/invites', headers: { cookie: o.cookie }, payload: { email: 'sam@example.com' } });
  const invited = (await h.sentTo('sam@example.com')).text;
  const count = async () => (await h.pool.query('select (select count(*) from core.accounts)::int as accounts, (select count(*) from core.users)::int as users')).rows[0];
  const before = await count();
  const sent = h.mailer.sent.length;
  const answers = [];
  for (const email of ['new@example.com', 'dana@example.com', 'sam@example.com']) {
    const r = await h.app.inject({ method: 'POST', url: '/api/auth/signup', payload: { email, password: 'correct horse 1', accountName: 'Other' } });
    answers.push([r.statusCode, r.body]);
  }
  expect(new Set(answers.map((a) => JSON.stringify(a)))).toEqual(new Set([JSON.stringify([201, '{"ok":true}'])]));
  // Only the new address made an account and a person.
  expect(await count()).toEqual({ accounts: before.accounts + 1, users: before.users + 1 });
  await h.mail.drain();
  expect(h.mailer.sent.slice(sent).map((m) => [m.to, m.subject])).toEqual([
    ['new@example.com', 'Verify your email address'],
    ['dana@example.com', 'Someone tried to sign up with your address'],
    ["sam@example.com", "You're invited to Calaway Farms on Tabulary"],
  ]);
  expect((await h.sentTo('dana@example.com')).text).toMatch(/^Someone tried to sign up for Tabulary with this address, but you already have an account\. Sign in here:\n\nhttp:\/\/localhost:5173\/signin\n\nIf you have forgotten your password, choose Forgot your password\? on that page\. If it was not you, nothing has changed and you can ignore this email\.\n\n--\nTabulary \(http:\/\/localhost:5173\) sent this to dana@example\.com because someone tried to sign up for Tabulary with this address\.$/);
  // The person invited is sent their invitation again with a new link; the older one stops working.
  const tokenOf = (text: string) => new URL(text.match(/https?:\S+/)![0]).searchParams.get('token');
  const again = (await h.sentTo('sam@example.com')).text;
  expect(tokenOf(again)).not.toBe(tokenOf(invited));
  const accept = (token: string | null) => h.app.inject({ method: 'POST', url: '/api/auth/accept-invite', payload: { token, password: 'member password 1' } });
  expect((await accept(tokenOf(invited))).statusCode).toBe(422);
  expect((await accept(tokenOf(again))).statusCode).toBe(200);
  // Joined, the same sign-up tells them they have an account.
  await h.app.inject({ method: 'POST', url: '/api/auth/signup', payload: { email: 'sam@example.com', password: 'correct horse 1', accountName: 'Other' } });
  expect((await h.sentTo('sam@example.com')).subject).toBe('Someone tried to sign up with your address');
});

test('a sign-up that clashes on anything but the address is not answered as made', async () => {
  const h = await makeHarness();
  await h.signUpVerified('dana@example.com', 'Calaway Farms');
  // A unique key other than the address, so a second account under the same name clashes on it.
  await h.pool.query('create unique index accounts_name_clash on core.accounts (name)');
  const count = async () => (await h.pool.query('select (select count(*) from core.accounts)::int as accounts, (select count(*) from core.users)::int as users')).rows[0];
  const before = await count();
  const r = await h.app.inject({ method: 'POST', url: '/api/auth/signup',
    payload: { email: 'new@example.com', password: 'correct horse 1', accountName: 'Calaway Farms' } });
  expect(r.statusCode).toBe(500);
  expect(await count()).toEqual(before);
  await h.mail.drain();
  expect(h.mailer.sent.filter((m) => m.to === 'new@example.com')).toEqual([]);
});

test('/api/me without a session is 401', async () => {
  const h = await makeHarness();
  const res = await h.app.inject({ method: 'GET', url: '/api/me' });
  expect(res.statusCode).toBe(401);
  expect(res.json().error.code).toBe('unauthenticated');
});

const signup = (h: Awaited<ReturnType<typeof makeHarness>>, payload: Record<string, unknown>) =>
  h.app.inject({ method: 'POST', url: '/api/auth/signup', payload: { email: 'ben@example.com', password: 'correct horse 1', accountName: 'Farm', ...payload } });

test('sign-up email is trimmed, at most 254 characters and free of NUL', async () => {
  const h = await makeHarness();
  // 254 characters that mail can be sent to: a local part of at most 64, then the domain's labels.
  const at254 = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(254 - 64 - 1 - 64 - 64 - '.example.com'.length)}.example.com`;
  // One character over, and only its length is wrong: the local part is within 64 and every label is one mail can go to.
  const at255 = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(255 - 64 - 1 - 64 - 64 - '.example.com'.length)}.example.com`;
  for (const email of [at255, 'ben\u0000@example.com', 'nope']) {
    const res = await signup(h, { email });
    expect(res.statusCode, email).toBe(422);
    expect(res.json().error.fields, email).toEqual({ email: 'Enter a valid email address' });
  }
  expect((await signup(h, { email: `  ${at254}  ` })).statusCode).toBe(201);
  expect((await h.sentTo(at254)).to).toBe(at254);
});

test('the business name follows the name rules', async () => {
  const h = await makeHarness();
  const blank = await signup(h, { accountName: '   ' });
  expect(blank.statusCode).toBe(422);
  expect(blank.json().error.fields).toEqual({ accountName: "Business name can't be blank" });
  const missing = await signup(h, { accountName: undefined });
  expect(missing.json().error.fields).toEqual({ accountName: "Business name can't be blank" });
  const long = await signup(h, { accountName: 'x'.repeat(81) });
  expect(long.json().error.fields).toEqual({ accountName: 'Keep the name under 80 characters' });
  const nul = await signup(h, { accountName: 'Calaway\u0000Farms' });
  expect(nul.json().error.fields).toEqual({ accountName: "Business name contains a character that can't be used" });
  expect((await signup(h, { accountName: `  ${'x'.repeat(80)}  ` })).statusCode).toBe(201);
});

test('passwords over 200 characters or containing NUL are refused', async () => {
  const h = await makeHarness();
  const long = await signup(h, { password: 'p'.repeat(201) });
  expect(long.statusCode).toBe(422);
  expect(long.json().error.fields).toEqual({ password: 'Keep the password under 200 characters' });
  const nul = await signup(h, { password: 'correct horse\u0000 1' });
  expect(nul.statusCode).toBe(422);
  expect(nul.json().error.fields.password).toEqual(expect.any(String));
  expect((await signup(h, { password: 'p'.repeat(200) })).statusCode).toBe(201);
});

test('sign-in refuses an over-long or NUL email and an over-long or NUL password as invalid, not 500', async () => {
  const h = await makeHarness();
  const login = (payload: Record<string, unknown>) => h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'ben@example.com', password: 'whatever 123', ...payload } });
  for (const email of ['ben\u0000@example.com', `${'a'.repeat(255)}@example.com`]) {
    const res = await login({ email });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.fields).toEqual({ email: 'Enter a valid email address' });
  }
  const long = await login({ password: 'p'.repeat(201) });
  expect(long.statusCode).toBe(422);
  expect(long.json().error.fields).toEqual({ password: 'Keep the password under 200 characters' });
  const nul = await login({ password: 'pass\u0000word 1' });
  expect(nul.statusCode).toBe(422);
});

test('sign-up keeps a time zone Postgres knows and stores UTC for anything else', async () => {
  const h = await makeHarness();
  const zoneOf = async (email: string) => (await h.pool.query(
    'select a.time_zone from core.accounts a join core.users u on u.account_id = a.id where u.email = $1', [email])).rows[0].time_zone;
  const cases: [unknown, string][] = [
    ['America/Los_Angeles', 'America/Los_Angeles'], ['Pacific/Kiritimati', 'Pacific/Kiritimati'], ['Mars/Olympus_Mons', 'UTC'],
    ["UTC'; drop table core.accounts; --", 'UTC'], [42, 'UTC'], [undefined, 'UTC'], ['x'.repeat(500), 'UTC'], ['', 'UTC'], ['UTC\u0000', 'UTC'],
    ['UTC+25', 'UTC'], ['<x>-99', 'UTC'], ['utc', 'UTC'], ['america/los_angeles', 'UTC'],
  ];
  for (const [i, [timeZone, stored]] of cases.entries()) {
    const email = `tz-${i}@example.com`;
    const res = await h.app.inject({ method: 'POST', url: '/api/auth/signup',
      payload: { email, password: 'correct horse 1', accountName: 'Farm', ...(timeZone === undefined ? {} : { timeZone }) } });
    expect(res.statusCode, String(timeZone)).toBe(201);
    expect(await zoneOf(email)).toBe(stored);
  }
});

test('sign-up stores UTC for a name Postgres lists but the runtime reads differently or not at all', async () => {
  const h = await makeHarness();
  const listed = async (name: string) => (await h.pool.query('select 1 from pg_timezone_names where name = $1', [name])).rowCount;
  // CET and its like are listed by some Postgres builds and not by others (it depends on their time zone data), so only posixrules is checked here.
  expect(await listed('posixrules')).toBe(1);
  const { knownTimeZone } = await import('../src/accounts/timeZone.js');
  for (const name of ['posixrules', 'CET', 'EET', 'WET', 'MET']) expect(await knownTimeZone(h.pool, name), name).toBe('UTC');
  expect(await knownTimeZone(h.pool, 'Europe/Paris')).toBe('Europe/Paris');
  for (const [i, timeZone] of ['posixrules', 'CET'].entries()) {
    const email = `tz-legacy-${i}@example.com`;
    const res = await h.app.inject({ method: 'POST', url: '/api/auth/signup',
      payload: { email, password: 'correct horse 1', accountName: 'Farm', timeZone } });
    expect(res.statusCode).toBe(201);
    const { rows } = await h.pool.query(
      'select a.time_zone from core.accounts a join core.users u on u.account_id = a.id where u.email = $1', [email]);
    expect(rows[0].time_zone, timeZone).toBe('UTC');
  }
});

test('an account stored without a time zone reads back UTC', async () => {
  const h = await makeHarness();
  const { randomUUID } = await import('node:crypto');
  const id = randomUUID();
  await h.pool.query('insert into core.accounts (id, name) values ($1, $2)', [id, 'Old Farm']);
  expect((await h.pool.query('select time_zone from core.accounts where id = $1', [id])).rows[0].time_zone).toBe('UTC');
  const { accountTimeZone } = await import('../src/accounts/timeZone.js');
  expect(await accountTimeZone(h.pool, id)).toBe('UTC');
});

test('a business name with a control character is refused at sign-up; accents, emoji and inner spaces are kept', async () => {
  const h = await makeHarness();
  const signUp = (email: string, accountName: string) => h.app.inject({ method: 'POST', url: '/api/auth/signup',
    payload: { email, password: 'correct horse 1', accountName } });
  for (const [i, bad] of ['Farm\u0000', 'Calaway\tFarms', 'Calaway\nFarms', 'A\u007fB', 'A\u0085B'].entries()) {
    const res = await signUp(`cc-${i}@example.com`, bad);
    expect([res.statusCode, res.json().error.fields], JSON.stringify(bad))
      .toEqual([422, { accountName: "Business name contains a character that can't be used" }]);
  }
  const res = await signUp('ok@example.com', '  Café  Ñandú 🚜 Farms ');
  expect(res.statusCode).toBe(201);
  const stored = (await h.pool.query(
    'select a.name from core.accounts a join core.users u on u.account_id = a.id where u.email = $1', ['ok@example.com'])).rows[0].name;
  expect(stored).toBe('Café  Ñandú 🚜 Farms');
});
