import { access, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { admin, ADMIN_HELP, loadAdminConfig, needsConfig } from '../src/ops/admin.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
const run = (h: Harness, ...argv: string[]) => admin({ pool: h.pool, config: h.config, billing: h.billing.deps, mailer: h.mailer, env: {} }, argv);

test('the operator lists accounts with their plan, records and state, shows one, and gives one a plan by hand', async () => {
  const h = await makeHarness();
  const [a, b] = [await h.signUpVerified('dana@example.com', 'Calaway Farms'), await h.signUpVerified('ben@example.com', 'North Forty')];
  await h.pool.query('update core.billing set record_count = 3412 where account_id = $1', [a.accountId]);
  const list = await run(h, 'list');
  expect(list.code).toBe(0);
  const lines = list.out.split('\n');
  expect(lines.find((l) => l.includes('Calaway Farms'))).toMatch(new RegExp(`^${a.accountId}\\s+Calaway Farms\\s+dana@example\\.com\\s+starter\\s+trial\\s+3,412 of 5,000\\s+\\d{4}-\\d{2}-\\d{2}$`));
  expect(lines.at(-1)).toBe('2 accounts: 2 trial');
  // By hand: a plan with nothing to pay and a cap of its own, by the owner's address.
  expect(await run(h, 'comp', 'dana@example.com', 'farm', '--cap', '40000')).toEqual({ code: 0, out: 'Calaway Farms now has the Farm plan with nothing to pay, and room for 40,000 records.' });
  expect((await run(h, 'list', '--state', 'comp')).out).toMatch(/Calaway Farms\s+dana@example\.com\s+farm\s+comp\s+3,412 of 40,000/);
  const show = await run(h, 'show', a.accountId);
  for (const part of ['Calaway Farms', 'Plan: Farm (comp)', 'Records: 3,412 of 40,000', 'Apps: 0', 'People: 1', 'Mail given up: 0']) expect(show.out).toContain(part);
  // Paused and restored, and the other account never touched.
  expect((await run(h, 'pause', 'ben@example.com')).out).toBe('North Forty is paused.');
  expect((await h.pool.query('select state, paused_why from core.billing where account_id = $1', [b.accountId])).rows).toEqual([{ state: 'paused', paused_why: 'operator' }]);
  expect((await run(h, 'restore', 'ben@example.com')).out).toBe('North Forty is restored: trial.');
  expect((await run(h, 'uncomp', 'dana@example.com')).code).toBe(0);
  expect((await run(h, 'recount', a.accountId)).out).toBe('Calaway Farms: kept 3,412, counted 0, corrected by -3,412.');
});

test('what the operator types wrongly is answered in a line, and changes nothing', async () => {
  const h = await makeHarness();
  await h.signUpVerified('dana@example.com', 'Calaway Farms');
  expect(await run(h, 'show', 'nobody@example.com')).toEqual({ code: 1, out: 'No account matches nobody@example.com.' });
  expect(await run(h, 'comp', 'dana@example.com', 'gold')).toEqual({ code: 1, out: 'A plan is one of: starter, farm, operation.' });
  expect((await run(h, 'comp', 'dana@example.com', 'farm', '--cap', '-5')).code).toBe(1);
  expect((await run(h, 'list', '--state', 'happy')).out).toBe('A state is one of: trial, active, past_due, paused, comp.');
  expect(await run(h, 'dance')).toEqual({ code: 1, out: ADMIN_HELP });
  expect((await run(h, 'help')).code).toBe(0);
  expect((await run(h, 'delete-account', 'dana@example.com', '--yes', 'Some Other Farm')).out).toBe('Type the account\'s name exactly to delete it: --yes "Calaway Farms". Nothing was deleted.');
  expect((await h.pool.query('select state from core.billing')).rows).toEqual([{ state: 'trial' }]);
});

test('a cap that is not a whole number of at least 1 is refused, and nothing is given', async () => {
  const h = await makeHarness();
  await h.signUpVerified('dana@example.com', 'Calaway Farms');
  for (const cap of ['0', '-5', '1.5', 'many', '', '1e3', '99999999999']) {
    const res = await run(h, 'comp', 'dana@example.com', 'farm', '--cap', cap);
    expect(res.code).toBe(1);
    expect(res.out.split('\n')).toHaveLength(1);
    expect(res.out).toMatch(/^A cap is a whole number/);
  }
  expect((await run(h, 'comp', 'dana@example.com', 'farm', '--cap')).code).toBe(1);
  expect((await h.pool.query('select state, record_cap from core.billing')).rows).toEqual([{ state: 'trial', record_cap: null }]);
});

test('mail: what was given up is listed, a test is sent straight through the mailer, and check says what stands against serving real people', async () => {
  const h = await makeHarness();
  await h.pool.query("insert into core.mail (kind, to_address, subject, body, status, attempts, last_error) values ('reset', 'gone@example.com', 'Choose a new Shortline password', '', 'failed', 6, '550 5.1.1 no such user')");
  expect((await run(h, 'mail')).out).toMatch(/reset\s+gone@example\.com\s+550 5\.1\.1 no such user/);
  expect(await run(h, 'mail-test', 'me@example.com')).toEqual({ code: 0, out: 'Sent. Look for "Shortline mail test" at me@example.com.' });
  expect(h.mailer.sent.at(-1)).toMatchObject({ to: 'me@example.com', subject: 'Shortline mail test' });
  h.mailer.refusing.add('me@example.com');
  expect((await run(h, 'mail-test', 'me@example.com')).code).toBe(1);
  expect((await run(h, 'mail-test', 'not an address')).code).toBe(1);
  // The harness is a development configuration: check says so by what it finds, and the legal text is still to come.
  const check = await run(h, 'check');
  expect(check.code).toBe(1);
  expect(check.out).toContain('SHORTLINE_DEV=1 is set: this configuration is for development.');
  expect(check.out).toContain('PAYMENTS=standin is for development');
  expect(check.out).toContain('The database answers.');
  expect(check.out).toContain('The files directory can be written.');
  expect(check.out).not.toContain('Ready.');
  expect(check.out).not.toContain(h.databaseUrl);
});

test('check asks the mail server for a sign-in, and a refusal is a line against serving', async () => {
  const h = await makeHarness({ devMode: false });
  let asked = 0;
  const mailer = Object.assign(h.mailer, { check: async () => { asked += 1; throw new Error('The mail server offers no way to sign in that Shortline has'); } });
  const res = await admin({ pool: h.pool, config: h.config, billing: h.billing.deps, mailer, env: {} }, ['check']);
  expect(asked).toBe(1);
  expect(res.code).toBe(1);
  expect(res.out).toContain('The mail server did not take a sign-in: The mail server offers no way to sign in that Shortline has');
  expect(res.out).not.toContain('SHORTLINE_DEV=1 is set');
  expect(res.out).toContain('PUBLIC_URL must start with https://');
});

test('an account deleted on request is backed up first, then gone from the database and the disk, and nothing of another account is', async () => {
  const h = await makeHarness();
  const [a, b] = [await h.signUpVerified('dana@example.com', 'Calaway Farms'), await h.signUpVerified('ben@example.com', 'North Forty')];
  const out = await mkdtemp(join(tmpdir(), 'admin-backup-'));
  try {
    // Without a place for the backup nothing is done.
    const refused = await run(h, 'delete-account', a.accountId, '--yes', 'Calaway Farms');
    expect(refused.code).toBe(1);
    expect(refused.out).toBe('A backup is made first: add --backup-to <folder>. Nothing was deleted.');
    expect((await h.pool.query('select count(*)::int as n from core.accounts')).rows).toEqual([{ n: 2 }]);
    const res = await run(h, 'delete-account', a.accountId, '--yes', 'Calaway Farms', '--backup-to', out);
    expect(res).toEqual({ code: 0, out: `Calaway Farms is backed up to ${out}, and deleted: its records, its people and its files. If it was paying, stop its plan at the payment provider.` });
    const stamps = await readdir(join(out, a.accountId));
    expect(stamps).toHaveLength(1);
    await access(join(out, a.accountId, stamps[0]!, 'manifest.json'));
    expect((await h.pool.query('select id from core.accounts')).rows).toEqual([{ id: b.accountId }]);
    expect((await h.pool.query("select count(*)::int as n from pg_namespace where nspname like 'acct_%'")).rows).toEqual([{ n: 1 }]);
    expect((await h.pool.query('select count(*)::int as n from core.users where account_id = $1', [a.accountId])).rows).toEqual([{ n: 0 }]);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('the operator\'s commands need the server\'s configuration, and a missing piece of it is one line', () => {
  expect(ADMIN_HELP).toContain('PAYMENTS');
  expect(needsConfig(['list'])).toBe(true);
  expect(needsConfig(['help'])).toBe(false);
  expect(needsConfig([])).toBe(false);
  const base = { DATABASE_URL: 'postgres://u:secret-pw@db/shortline', PUBLIC_URL: 'https://x.example.org', FILES_DIR: '/tmp/files' };
  const missing = loadAdminConfig(base);
  expect(missing).toEqual({ refusal: 'The server\'s configuration is not complete: PAYMENTS is required unless SHORTLINE_DEV=1. Run this command with the same environment as the server (see help).' });
  const stripe = loadAdminConfig({ ...base, PAYMENTS: 'stripe' });
  expect('refusal' in stripe && stripe.refusal).toContain('STRIPE_SECRET_KEY is required when PAYMENTS=stripe');
  expect('refusal' in stripe && stripe.refusal).not.toContain('secret-pw');
  expect('config' in loadAdminConfig({ ...base, PAYMENTS: 'standin' })).toBe(true);
});
