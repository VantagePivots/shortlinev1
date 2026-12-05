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
  const token = new URL(h.mailer.sent[0]!.text.match(/https?:\S+/)![0]).searchParams.get('token');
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
  const token = new URL(h.mailer.sent[0]!.text.match(/https?:\S+/)![0]).searchParams.get('token');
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
  expect(dup.statusCode).toBe(409);
  expect(dup.json().error.message).toBe('An account with that email already exists');
});

test('/api/me without a session is 401', async () => {
  const h = await makeHarness();
  const res = await h.app.inject({ method: 'GET', url: '/api/me' });
  expect(res.statusCode).toBe(401);
  expect(res.json().error.code).toBe('unauthenticated');
});
