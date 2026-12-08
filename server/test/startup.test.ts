import { loadConfig, ENV_VARS } from '../src/config.js';
import { loadLegal, productionProblems, signUpClosedBecause } from '../src/startup.js';
import { readLegal } from '@shortline/shared/site';
import { buildApp } from '../src/app.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const GOOD = {
  DATABASE_URL: 'postgres://shortline:a-long-real-password@db.internal:5432/shortline', PUBLIC_URL: 'https://app.shortline.farm', FILES_DIR: '/var/lib/shortline/files',
  SMTP_URL: 'smtp://user:pass@smtp.mailer.net:587', MAIL_FROM: 'hello@shortline.farm', TRUST_PROXY: '1',
  PAYMENTS: 'stripe', STRIPE_SECRET_KEY: 'sk_live_1', STRIPE_WEBHOOK_SECRET: 'whsec_1', STRIPE_PRICE_STARTER: 'price_s', STRIPE_PRICE_FARM: 'price_f', STRIPE_PRICE_OPERATION: 'price_o',
};
const problems = (env: Record<string, string>) => productionProblems(loadConfig(env), env);
const written = { terms: readLegal('# Terms\nYou may use it.'), privacy: readLegal('# Privacy\nWe keep little.') };

test('a real server names everything a developer left behind, at once; a configuration that is right has nothing against it', () => {
  expect(problems(GOOD)).toEqual([]);
  expect(problems({ ...GOOD, PUBLIC_URL: 'http://app.shortline.farm', DATABASE_URL: 'postgres://shortline:shortline@localhost:5432/shortline', SMTP_URL: '', MAIL_FROM: '',
    PAYMENTS: 'standin', TRUST_PROXY: '' })).toEqual([
    'PUBLIC_URL must start with https://',
    'DATABASE_URL still has the development password',
    'SMTP_URL is required: without it mail only goes to the log',
    'PAYMENTS=standin is for development: set PAYMENTS=stripe and its variables',
    'TRUST_PROXY must be 1: the server runs behind a reverse proxy, and without it every visitor counts as one',
  ]);
  expect(problems({ ...GOOD, STRIPE_SECRET_KEY: 'sk_test_1' })).toEqual(['STRIPE_SECRET_KEY is a test key']);
  for (const from of ['hello@example.com', 'hello@mail.example', 'hello@EXAMPLE.org']) expect(problems({ ...GOOD, MAIL_FROM: from })).toEqual(['MAIL_FROM is an example address']);
  // No line repeats a secret.
  expect(JSON.stringify(problems({ ...GOOD, PUBLIC_URL: 'http://x', STRIPE_SECRET_KEY: 'sk_test_hunter2xyz' }))).not.toMatch(/hunter2xyz|a-long-real-password/);
  // In development nothing is asked.
  expect(productionProblems(loadConfig({ DATABASE_URL: GOOD.DATABASE_URL, SHORTLINE_DEV: '1' }), {})).toEqual([]);
});

test('sign-up is closed while the legal text is to come or the support address is the example one, and never in development', () => {
  const real = loadConfig(GOOD);
  expect(signUpClosedBecause(real, loadLegal(), 'help@shortline.farm')).toEqual(['the terms are still to come', 'the privacy notice is still to come']);
  expect(signUpClosedBecause(real, written, 'support@shortline.example')).toEqual(['the support address is still the example one']);
  expect(signUpClosedBecause(real, written, 'help@shortline.farm')).toEqual([]);
  expect(signUpClosedBecause(loadConfig({ DATABASE_URL: GOOD.DATABASE_URL, SHORTLINE_DEV: '1' }), loadLegal())).toEqual([]);
});

test('a closed sign-up says so before it reads anything, tells the page, and serves everyone who has an account', async () => {
  const open = await makeHarness();
  expect((await open.app.inject({ method: 'GET', url: '/api/site' })).json()).toEqual({ signUpOpen: true });
  const o = await open.signUpVerified('owner@example.com');
  // The closed app, over the open harness's database: it serves the person made through the open one.
  const config = loadConfig({ DATABASE_URL: GOOD.DATABASE_URL, SHORTLINE_DEV: '1', PAYMENTS: 'standin' });
  const closed = buildApp({ pool: open.pool, mailer: open.mailer, config, files: open.files, mail: open.mail, billing: open.billing, health: open.health, reads: open.reads, signUpOpen: false });
  const h = { app: closed, pool: open.pool };
  try {
  expect((await h.app.inject({ method: 'GET', url: '/api/site' })).json()).toEqual({ signUpOpen: false });
  for (const payload of [{ email: 'ben@example.com', password: 'correct horse 1', accountName: 'Farm' }, {}]) {
    const res = await h.app.inject({ method: 'POST', url: '/api/auth/signup', payload });
    expect([res.statusCode, res.json()]).toEqual([403, { error: { code: 'forbidden', message: 'Sign-up is not open yet.' } }]);
  }
  // Only the account made through the open app: the closed one made none.
  expect((await h.pool.query('select count(*)::int as n from core.accounts')).rows).toEqual([{ n: 1 }]);
  const login = await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'owner@example.com', password: 'correct horse 1' } });
  expect(login.statusCode).toBe(200);
  const cookie = String(login.headers['set-cookie']).split(';')[0]!;
  const me = await h.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
  expect([me.statusCode, me.json().accountId]).toEqual([200, o.accountId]);
  expect((await h.app.inject({ method: 'GET', url: '/api/apps', headers: { cookie } })).statusCode).toBe(200);
  } finally {
    await closed.close();
  }
});

test('a database address that cannot be read is a problem, and one that can is judged by its password', () => {
  const lines = (url: string) => problems({ ...GOOD, DATABASE_URL: url });
  expect(lines('postgres://shortline:100%zz@db.internal:5432/shortline')).toEqual(['DATABASE_URL cannot be read as an address']);
  expect(lines('not a url')).toEqual(['DATABASE_URL cannot be read as an address']);
  expect(lines('postgres://shortline:shortline@db.internal:5432/shortline')).toEqual(['DATABASE_URL still has the development password']);
  expect(lines('postgres://shortline@db.internal:5432/shortline?password=shortline')).toEqual(['DATABASE_URL still has the development password']);
  expect(lines('postgres://shortline@db.internal:5432/shortline?password=a-real-one')).toEqual([]);
  expect(lines('postgres://shortline@db.internal:5432/shortline')).toEqual([]);
});

test('every variable the server reads is listed once, with what it is for', () => {
  expect(ENV_VARS.map((v) => v.name)).toEqual(['DATABASE_URL', 'PORT', 'PUBLIC_URL', 'SHORTLINE_DEV', 'STATEMENT_TIMEOUT_MS', 'FILES_DIR', 'ACCOUNT_FILE_QUOTA_BYTES', 'SMTP_URL', 'MAIL_FROM',
    'PAYMENTS', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_PRICE_STARTER', 'STRIPE_PRICE_FARM', 'STRIPE_PRICE_OPERATION', 'TRUST_PROXY', 'PG_BIN']);
  expect(ENV_VARS.filter((v) => v.secret).map((v) => v.name)).toEqual(['DATABASE_URL', 'SMTP_URL', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET']);
  expect(ENV_VARS.every((v) => v.what.length > 10)).toBe(true);
});
