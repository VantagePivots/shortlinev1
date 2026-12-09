import { resolve } from 'node:path';
import { trackHarnesses } from './harness.js';
import { loadConfig } from '../src/config.js';

const makeHarness = trackHarnesses();

afterEach(() => {
  vi.unstubAllEnvs();
});

const get = (h: { app: { inject: (o: { method: 'GET'; url: string }) => Promise<{ statusCode: number; body: string; json(): unknown }> } }, to: string) =>
  h.app.inject({ method: 'GET', url: `/api/dev/last-email?to=${encodeURIComponent(to)}` });

test('the dev email route answers the last email sent to an address in dev mode', async () => {
  const h = await makeHarness();
  await h.mailer.send({ to: 'a@example.com', subject: 'First', text: 'one' });
  await h.mailer.send({ to: 'b@example.com', subject: 'Other', text: 'other' });
  await h.mailer.send({ to: 'a@example.com', subject: 'Second', text: 'two' });
  const res = await get(h, 'a@example.com');
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ to: 'a@example.com', subject: 'Second', text: 'two' });
});

test('the dev email route is 404 when there is no email for the address', async () => {
  const h = await makeHarness();
  expect((await get(h, 'nobody@example.com')).statusCode).toBe(404);
  const missing = await h.app.inject({ method: 'GET', url: '/api/dev/last-email' });
  expect(missing.statusCode).toBe(404);
});

test('the dev email route is absent unless dev mode is on, and cookies are Secure', async () => {
  const h = await makeHarness({ devMode: false });
  await h.mailer.send({ to: 'a@example.com', subject: 'Hello', text: 'secret link' });
  const res = await get(h, 'a@example.com');
  expect(res.statusCode).toBe(404);
  expect(res.body).not.toContain('secret link');

  const email = 'owner@example.com';
  const password = 'correct horse 1';
  await h.app.inject({ method: 'POST', url: '/api/auth/signup', payload: { email, password, accountName: 'Farm' } });
  const mail = await h.sentTo(email);
  const token = new URL(mail.text.match(/https?:\S+/)![0]).searchParams.get('token');
  await h.app.inject({ method: 'POST', url: '/api/auth/verify', payload: { token } });
  const login = await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  expect(login.statusCode).toBe(200);
  expect(String(login.headers['set-cookie'])).toMatch(/;\s*Secure/i);
});

test('the dev email route sends what is waiting before it answers', async () => {
  const h = await makeHarness();
  await h.app.inject({ method: 'POST', url: '/api/auth/signup', payload: { email: 'ben@example.com', password: 'correct horse 1', accountName: 'Farm' } });
  const res = await get(h, 'ben@example.com');
  expect([res.statusCode, (res.json() as { subject: string }).subject]).toEqual([200, 'Verify your email address']);
});

test('NODE_ENV=production without SHORTLINE_DEV leaves the route absent', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  const h = await makeHarness({ devMode: false });
  await h.mailer.send({ to: 'a@example.com', subject: 'Hello', text: 'secret link' });
  expect((await get(h, 'a@example.com')).statusCode).toBe(404);
});

test('dev mode is on only when SHORTLINE_DEV is exactly 1', () => {
  const base = { DATABASE_URL: 'postgres://x/y', PUBLIC_URL: 'https://example.com', FILES_DIR: '/srv/shortline/files', PAYMENTS: 'standin' };
  for (const value of [undefined, '', '0', 'true', 'yes']) {
    const config = loadConfig({ ...base, ...(value === undefined ? {} : { SHORTLINE_DEV: value }) });
    expect(config.devMode, String(value)).toBe(false);
    expect(config.cookieSecure, String(value)).toBe(true);
  }
  const on = loadConfig({ ...base, SHORTLINE_DEV: '1' });
  expect(on.devMode).toBe(true);
  expect(on.cookieSecure).toBe(false);
});

test('PUBLIC_URL is required unless SHORTLINE_DEV=1', () => {
  const base = { DATABASE_URL: 'postgres://x/y' };
  expect(() => loadConfig(base)).toThrowError('PUBLIC_URL is required unless SHORTLINE_DEV=1');
  expect(() => loadConfig({ ...base, PUBLIC_URL: '' })).toThrowError('PUBLIC_URL is required unless SHORTLINE_DEV=1');
  expect(() => loadConfig({ ...base, SHORTLINE_DEV: '0' })).toThrowError('PUBLIC_URL is required unless SHORTLINE_DEV=1');
  expect(loadConfig({ ...base, PUBLIC_URL: 'https://shortline.example.com', FILES_DIR: '/srv/shortline/files', PAYMENTS: 'standin' }).publicUrl).toBe('https://shortline.example.com');
  expect(loadConfig({ ...base, SHORTLINE_DEV: '1' }).publicUrl).toBe('http://localhost:5173');
  expect(loadConfig({ ...base, SHORTLINE_DEV: '1', PUBLIC_URL: '' }).publicUrl).toBe('http://localhost:5173');
  expect(loadConfig({ ...base, SHORTLINE_DEV: '1', PUBLIC_URL: 'http://10.0.0.5:5173' }).publicUrl).toBe('http://10.0.0.5:5173');
});

test('PUBLIC_URL is kept as an origin, so no emailed link reads //verify, and one with a path or no web address is refused', () => {
  const base = { DATABASE_URL: 'postgres://x/y', FILES_DIR: '/srv/shortline/files', PAYMENTS: 'standin' };
  const read = (url: string) => loadConfig({ ...base, PUBLIC_URL: url }).publicUrl;
  expect(read('https://shortline.example.com/')).toBe('https://shortline.example.com');
  expect(read('http://10.0.0.5:5173/')).toBe('http://10.0.0.5:5173');
  expect(read('HTTPS://Shortline.Example.com')).toBe('https://shortline.example.com');
  for (const bad of ['https://shortline.example.com/app', 'https://shortline.example.com//', 'https://shortline.example.com/?x=1', 'https://shortline.example.com#top', 'shortline.example.com',
    'ftp://shortline.example.com', 'https://me:pw@shortline.example.com', 'https://', 'not a url', 'https://shortline.example.com?']) {
    expect(() => read(bad), bad).toThrowError('PUBLIC_URL must be an address such as https://shortline.example.com, with no path after it');
  }
});

test('the server listens on this machine only unless told otherwise, and on every address in development', () => {
  const base = { DATABASE_URL: 'postgres://x/y', PUBLIC_URL: 'https://example.com', FILES_DIR: '/srv/shortline/files', PAYMENTS: 'standin' };
  expect(loadConfig(base).host).toBe('127.0.0.1');
  expect(loadConfig({ ...base, HOST: '' }).host).toBe('127.0.0.1');
  expect(loadConfig({ ...base, HOST: '0.0.0.0' }).host).toBe('0.0.0.0');
  expect(loadConfig({ ...base, HOST: '10.1.2.3' }).host).toBe('10.1.2.3');
  expect(loadConfig({ DATABASE_URL: 'postgres://x/y', SHORTLINE_DEV: '1' }).host).toBe('0.0.0.0');
});

test('FILES_DIR is required unless SHORTLINE_DEV=1, and the account quota is a whole number of bytes', () => {
  const base = { DATABASE_URL: 'postgres://x/y', PUBLIC_URL: 'https://example.com' };
  expect(() => loadConfig(base)).toThrowError('FILES_DIR is required unless SHORTLINE_DEV=1');
  expect(() => loadConfig({ ...base, FILES_DIR: '' })).toThrowError('FILES_DIR is required unless SHORTLINE_DEV=1');
  expect(loadConfig({ ...base, FILES_DIR: '/srv/shortline/files', PAYMENTS: 'standin' }).filesDir).toBe('/srv/shortline/files');
  expect(loadConfig({ ...base, SHORTLINE_DEV: '1' }).filesDir).toBe(resolve('data/files'));
  expect(loadConfig({ ...base, SHORTLINE_DEV: '1', FILES_DIR: 'kept/here' }).filesDir).toBe(resolve('kept/here'));
  expect(loadConfig({ ...base, SHORTLINE_DEV: '1' }).accountFileQuotaBytes).toBe(5_368_709_120);
  expect(loadConfig({ ...base, SHORTLINE_DEV: '1', ACCOUNT_FILE_QUOTA_BYTES: '1048576' }).accountFileQuotaBytes).toBe(1_048_576);
  for (const bad of ['0', '-1', '1.5', 'lots', '5GB', ' 10']) {
    expect(() => loadConfig({ ...base, SHORTLINE_DEV: '1', ACCOUNT_FILE_QUOTA_BYTES: bad }), bad)
      .toThrowError('ACCOUNT_FILE_QUOTA_BYTES must be a whole number of bytes, 1 or more');
  }
});

test('the dev mail routes: an address can be set to refuse mail and back, and the last email says who it was from', async () => {
  const h = await makeHarness();
  const refuse = (refused: unknown) => h.app.inject({ method: 'PUT', url: '/api/dev/mail-refused', payload: { to: 'a@example.com', refused } });
  expect((await refuse(true)).statusCode).toBe(204);
  await expect(h.mailer.send({ to: 'a@example.com', subject: 'x', text: 'y' })).rejects.toThrow();
  expect((await refuse(false)).statusCode).toBe(204);
  await h.mailer.send({ to: 'a@example.com', subject: 'Hello', text: 'there', fromName: 'Calaway Farms' });
  expect((await get(h, 'a@example.com')).json()).toEqual({ to: 'a@example.com', subject: 'Hello', text: 'there', fromName: 'Calaway Farms' });
  expect((await refuse('yes')).statusCode).toBe(422);
  const plain = await makeHarness({ devMode: false });
  expect((await plain.app.inject({ method: 'PUT', url: '/api/dev/mail-refused', payload: { to: 'a@example.com', refused: true } })).statusCode).toBe(404);
});
