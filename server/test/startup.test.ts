import { fileURLToPath } from 'node:url';
import { loadConfig, ENV_VARS } from '../src/config.js';
import { loadLegal, productionProblems, signUpClosedBecause } from '../src/startup.js';
import { readLegal } from '@tabulary/shared/site';
import { buildApp } from '../src/app.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const GOOD = {
  DATABASE_URL: 'postgres://tabulary:a-long-real-password@db.internal:5432/tabulary', PUBLIC_URL: 'https://app.tabulary.farm', FILES_DIR: '/var/lib/tabulary/files',
  SMTP_URL: 'smtp://user:pass@smtp.mailer.net:587', MAIL_FROM: 'hello@tabulary.farm', TRUST_PROXY: '1',
  PAYMENTS: 'stripe', STRIPE_SECRET_KEY: 'sk_live_1', STRIPE_WEBHOOK_SECRET: 'whsec_1', STRIPE_PRICE_STARTER: 'price_s', STRIPE_PRICE_FARM: 'price_f', STRIPE_PRICE_OPERATION: 'price_o',
};
const problems = (env: Record<string, string>) => productionProblems(loadConfig(env), env);
/** Two legal files that are still placeholders: what the repository's own held before the owner wrote them, kept here so writing them does not turn this test red. */
const unwritten = fileURLToPath(new URL('./fixtures/legal-to-come/', import.meta.url));
const written = { terms: readLegal('# Terms\nYou may use it.'), privacy: readLegal('# Privacy\nWe keep little.') };

test('a real server names everything a developer left behind, at once; a configuration that is right has nothing against it', () => {
  expect(problems(GOOD)).toEqual([]);
  expect(problems({ ...GOOD, PUBLIC_URL: 'http://app.tabulary.farm', DATABASE_URL: 'postgres://tabulary:tabulary@localhost:5432/tabulary', SMTP_URL: '', MAIL_FROM: '',
    PAYMENTS: 'standin', TRUST_PROXY: '' })).toEqual([
    'PUBLIC_URL must start with https://',
    'DATABASE_URL still has the development password',
    'SMTP_URL is required: without it mail only goes to the log',
    'PAYMENTS=standin is for development: set PAYMENTS=stripe and its variables',
    'TRUST_PROXY must be 1: the server runs behind a reverse proxy, and without it every visitor counts as one',
  ]);
  expect(problems({ ...GOOD, STRIPE_SECRET_KEY: 'sk_test_1' })).toEqual(['STRIPE_SECRET_KEY is a test key']);
  for (const from of ['hello@example.com', 'hello@mail.example', 'hello@EXAMPLE.org']) expect(problems({ ...GOOD, MAIL_FROM: from })).toEqual(['MAIL_FROM is an example address']);
  // In development nothing is asked.
  expect(productionProblems(loadConfig({ DATABASE_URL: GOOD.DATABASE_URL, TABULARY_DEV: '1' }), {})).toEqual([]);
});

test('no line a real server gives repeats the value of any variable that holds a secret', () => {
  // Every line at once, with a distinctive value in each secret variable that a line could be given by.
  const secrets = {
    DATABASE_URL: 'postgres://tabulary:tabulary@db-host-marker.internal:5432/dbname-marker',
    SMTP_URL: 'smtp://smtpuser-marker:smtp-password-marker@smtp-host-marker.net:587',
    STRIPE_SECRET_KEY: 'sk_test_secret-key-marker', STRIPE_WEBHOOK_SECRET: 'whsec_webhook-marker',
  };
  const raising = { ...GOOD, ...secrets, PUBLIC_URL: 'http://url-marker.example.net', MAIL_FROM: 'from-marker@example.com', TRUST_PROXY: '' };
  const lines = problems(raising);
  expect(lines).toEqual([
    'PUBLIC_URL must start with https://', 'DATABASE_URL still has the development password', 'MAIL_FROM is an example address',
    'STRIPE_SECRET_KEY is a test key', 'TRUST_PROXY must be 1: the server runs behind a reverse proxy, and without it every visitor counts as one']);
  const unset = problems({ ...raising, SMTP_URL: '', MAIL_FROM: '', PAYMENTS: 'standin', DATABASE_URL: secrets.DATABASE_URL });
  expect(unset).toContain('SMTP_URL is required: without it mail only goes to the log');
  expect(unset).toContain('PAYMENTS=standin is for development: set PAYMENTS=stripe and its variables');
  const said = JSON.stringify([...lines, ...unset]);
  for (const marker of ['db-host-marker', 'dbname-marker', 'smtpuser-marker', 'smtp-password-marker', 'smtp-host-marker', 'secret-key-marker',
    'webhook-marker', 'url-marker', 'from-marker']) {
    expect(said, marker).not.toContain(marker);
  }
});

test('sign-up is closed while the legal text is to come or the support address is the example one, and never in development', () => {
  const real = loadConfig(GOOD);
  expect(signUpClosedBecause(real, loadLegal(unwritten), 'help@tabulary.farm')).toEqual(['the terms are still to come', 'the privacy notice is still to come']);
  expect(signUpClosedBecause(real, written, 'support@tabulary.example')).toEqual(['the support address is still the example one']);
  expect(signUpClosedBecause(real, written, 'help@tabulary.farm')).toEqual([]);
  expect(signUpClosedBecause(loadConfig({ DATABASE_URL: GOOD.DATABASE_URL, TABULARY_DEV: '1' }), loadLegal(unwritten))).toEqual([]);
});

test('a closed sign-up says so before it reads anything, tells the page, and serves everyone who has an account', async () => {
  const open = await makeHarness();
  expect((await open.app.inject({ method: 'GET', url: '/api/site' })).json()).toEqual({ signUpOpen: true });
  const o = await open.signUpVerified('owner@example.com');
  // The closed app, over the open harness's database: it serves the person made through the open one.
  const config = loadConfig({ DATABASE_URL: GOOD.DATABASE_URL, TABULARY_DEV: '1', PAYMENTS: 'standin' });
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
  expect(lines('postgres://tabulary:100%zz@db.internal:5432/tabulary')).toEqual(['DATABASE_URL cannot be read as an address']);
  expect(lines('not a url')).toEqual(['DATABASE_URL cannot be read as an address']);
  expect(lines('postgres://tabulary:tabulary@db.internal:5432/tabulary')).toEqual(['DATABASE_URL still has the development password']);
  expect(lines('postgres://tabulary@db.internal:5432/tabulary?password=tabulary')).toEqual(['DATABASE_URL still has the development password']);
  expect(lines('postgres://tabulary@db.internal:5432/tabulary?password=a-real-one')).toEqual([]);
  expect(lines('postgres://tabulary@db.internal:5432/tabulary')).toEqual([]);
});

test('every variable the server reads is listed once, with what it is for', () => {
  expect(ENV_VARS.map((v) => v.name)).toEqual(['DATABASE_URL', 'PORT', 'HOST', 'PUBLIC_URL', 'TABULARY_DEV', 'STATEMENT_TIMEOUT_MS', 'FILES_DIR', 'ACCOUNT_FILE_QUOTA_BYTES', 'SMTP_URL', 'MAIL_FROM',
    'PAYMENTS', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_PRICE_STARTER', 'STRIPE_PRICE_FARM', 'STRIPE_PRICE_OPERATION', 'TRUST_PROXY', 'WEB_DIR', 'CLOSED_TESTING', 'PG_BIN']);
  expect(ENV_VARS.filter((v) => v.secret).map((v) => v.name)).toEqual(['DATABASE_URL', 'SMTP_URL', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET']);
  expect(ENV_VARS.every((v) => v.what.length > 10)).toBe(true);
});

const TESTING = { ...GOOD, CLOSED_TESTING: '1', PAYMENTS: 'standin', SMTP_URL: '', MAIL_FROM: '' };
const testingProblems = (env: Record<string, string>, legal = loadLegal(unwritten)) => productionProblems(loadConfig(env), env, legal);

test('closed testing lets a server that nobody can sign up to run on the stand-in payments and with mail in its log, and nothing else', () => {
  expect(loadConfig(GOOD).closedTesting).toBe(false);
  expect(loadConfig({ ...GOOD, CLOSED_TESTING: '0' }).closedTesting).toBe(false);
  expect(ENV_VARS.map((v) => v.name)).toContain('CLOSED_TESTING');
  // Without it the same settings are refused, as before.
  expect(problems({ ...TESTING, CLOSED_TESTING: '' })).toEqual([
    'SMTP_URL is required: without it mail only goes to the log',
    'PAYMENTS=standin is for development: set PAYMENTS=stripe and its variables',
  ]);
  expect(testingProblems(TESTING)).toEqual([]);
  // Every other check stands.
  expect(testingProblems({ ...TESTING, PUBLIC_URL: 'http://app.tabulary.farm', DATABASE_URL: 'postgres://tabulary:tabulary@localhost:5432/tabulary', TRUST_PROXY: '' })).toEqual([
    'PUBLIC_URL must start with https://',
    'DATABASE_URL still has the development password',
    'TRUST_PROXY must be 1: the server runs behind a reverse proxy, and without it every visitor counts as one',
  ]);
  expect(testingProblems({ ...TESTING, SMTP_URL: GOOD.SMTP_URL, MAIL_FROM: 'hello@example.com' })).toEqual(['MAIL_FROM is an example address']);
  expect(testingProblems({ ...TESTING, PAYMENTS: 'stripe', STRIPE_SECRET_KEY: 'sk_test_1' })).toEqual(['STRIPE_SECRET_KEY is a test key']);
});

test('closed testing is refused once sign-up would be open, so strangers never reach the stand-in payments', () => {
  expect(testingProblems(TESTING, written)).toEqual([]); // the support address is still the example one
  const open = productionProblems(loadConfig(TESTING), TESTING, written, 'help@tabulary.farm');
  expect(open).toEqual(['CLOSED_TESTING=1 is only for a server that nobody can sign up to, and sign-up would be open: write the legal text and the support address only when payments and mail are real, and then remove CLOSED_TESTING']);
});
