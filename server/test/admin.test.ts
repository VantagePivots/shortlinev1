import { access, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { admin, ADMIN_HELP, loadAdminConfig, needsConfig } from '../src/ops/admin.js';
import { ProviderDown } from '../src/billing/provider.js';
import { confirmCheckout, startCheckout, type BillingDeps } from '../src/billing/service.js';
import { ConsoleMailer } from '../src/mail/mailer.js';
import { restoreAccount } from '../src/ops/restore.js';
import { schemaName } from '../src/tenant/names.js';
import { filesIn, jpeg, upload } from './files.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
const run = (h: Harness, ...argv: string[]) => admin({ pool: h.pool, config: h.config, billing: h.billing.deps, mailer: h.mailer, env: {} }, argv);
const runWith = (h: Harness, billing: BillingDeps, ...argv: string[]) => admin({ pool: h.pool, config: h.config, billing, mailer: h.mailer, env: {} }, argv);
/**
 * The billing parts with a mail worker that sends what is queued the moment it is nudged, as the running server's does
 * within seconds, and that runs `then` first: a place to do what happens between an account's pause and its backup.
 */
function prompt(h: Harness, then: () => Promise<unknown> = async () => undefined) {
  const sent: Promise<unknown>[] = [];
  return { sent, deps: { ...h.billing.deps, mail: { nudge: () => { sent.push(then().then(() => h.mail.drain())); } } } };
}
const toOwner = (h: Harness, email: string) => h.mailer.sent.filter((m) => m.to === email && m.subject !== 'Verify your email address').map((m) => m.subject);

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

/** An account with an app, a table with records and two stored files. */
async function populated(h: Harness, email: string, name: string) {
  const o = await h.signUpVerified(email, name);
  const call = (method: 'POST' | 'PATCH', url: string, payload: object) => h.app.inject({ method, url, headers: { cookie: o.cookie }, payload });
  const appId = (await call('POST', '/api/apps', { name: 'Shop' })).json().id as string;
  const table = (await call('POST', `/api/apps/${appId}/tables`, { name: 'Equipment' })).json().id as string;
  const label = (await call('POST', `/api/tables/${table}/fields`, { name: 'Name', type: 'text' })).json().id as string;
  const photos = (await call('POST', `/api/tables/${table}/fields`, { name: 'Photos', type: 'attachment' })).json().id as string;
  const one = (await upload(h, o.cookie, table, photos, { name: 'note.txt', bytes: new TextEncoder().encode(`a note of ${email}`) })).json().id as string;
  const two = (await upload(h, o.cookie, table, photos, { name: 'cab.jpg', type: 'image/jpeg', bytes: jpeg() }, jpeg(512))).json().id as string;
  await call('POST', `/api/tables/${table}/records`, { values: { [label]: 'Tractor', [photos]: [one, two] } });
  return { ...o, files: [one, two] };
}
const filesOf = (h: Harness, accountId: string) => filesIn(h.filesDir).then((all) => all.filter((f) => f.startsWith(schemaName(accountId))));
const schemas = async (h: Harness) => (await h.pool.query<{ nspname: string }>("select nspname from pg_namespace where nspname like 'acct_%'")).rows.map((r) => r.nspname);
const folder = async () => mkdtemp(join(tmpdir(), 'admin-backup-'));

test('an account is paused, backed up whole and only then deleted, with its records and files gone and the backup holding them', async () => {
  const h = await makeHarness();
  const a = await populated(h, 'dana@example.com', 'Calaway Farms');
  const b = await populated(h, 'ben@example.com', 'North Forty');
  await h.pool.query("update core.billing set customer_id = 'cus_123', subscription_id = 'sub_456', state = 'active' where account_id = $1", [a.accountId]);
  const out = await folder();
  try {
    // Without a place for the backup nothing is done.
    const refused = await run(h, 'delete-account', a.accountId, '--yes', 'Calaway Farms');
    expect(refused).toEqual({ code: 1, out: 'A backup is made first: add --backup-to <folder>. Nothing was deleted.' });
    expect((await h.pool.query('select state from core.billing where account_id = $1', [a.accountId])).rows).toEqual([{ state: 'active' }]);
    const res = await run(h, 'delete-account', a.accountId, '--yes', 'Calaway Farms', '--backup-to', out);
    const stamps = await readdir(join(out, a.accountId));
    expect(stamps).toHaveLength(1);
    const dir = join(out, a.accountId, stamps[0]!);
    expect(res).toEqual({ code: 0, out: `Calaway Farms is backed up to ${dir}, and deleted: its records, its people and its files. Stop its plan at the payment provider: customer cus_123, subscription sub_456.` });
    await access(join(dir, 'manifest.json'));
    expect((await readdir(join(dir, 'files'))).length).toBeGreaterThanOrEqual(2);
    expect((await h.pool.query('select id from core.accounts')).rows).toEqual([{ id: b.accountId }]);
    expect(await schemas(h)).toEqual([schemaName(b.accountId)]);
    expect(await filesOf(h, a.accountId)).toEqual([]);
    expect((await filesOf(h, b.accountId)).length).toBeGreaterThanOrEqual(2);
    expect((await h.pool.query('select count(*)::int as n from core.users where account_id = $1', [a.accountId])).rows).toEqual([{ n: 0 }]);
    // An account with nothing at the payment provider is told so.
    const c = await h.signUpVerified('cy@example.com', 'Cy Acres');
    expect((await run(h, 'delete-account', c.accountId, '--yes', 'Cy Acres', '--backup-to', out)).out).toMatch(/It had no plan at the payment provider\.$/);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('the name must be typed exactly, and a backup folder inside the account\'s own files is refused', async () => {
  const h = await makeHarness();
  const a = await populated(h, 'dana@example.com', 'Calaway Farms');
  const out = await folder();
  try {
    for (const typed of ['calaway farms', 'Calaway Farms ', 'Calaway', '']) {
      const res = await run(h, 'delete-account', a.accountId, '--yes', typed, '--backup-to', out);
      expect(res).toEqual({ code: 1, out: 'Type the account\'s name exactly to delete it: --yes "Calaway Farms". Nothing was deleted.' });
    }
    const inside = await run(h, 'delete-account', a.accountId, '--yes', 'Calaway Farms', '--backup-to', join(h.filesDir, schemaName(a.accountId), 'backups'));
    expect(inside.code).toBe(1);
    expect(inside.out).toMatch(/inside the account's own files.*Nothing was deleted\.$/);
    expect((await h.pool.query('select state from core.billing where account_id = $1', [a.accountId])).rows).toEqual([{ state: 'trial' }]);
    expect(await schemas(h)).toEqual([schemaName(a.accountId)]);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('a backup that cannot be made deletes nothing and leaves the account paused, with how to restore it', async () => {
  const h = await makeHarness();
  const a = await populated(h, 'dana@example.com', 'Calaway Farms');
  const out = await folder();
  try {
    // The folder and the tools are there; the backup itself fails, on a table of the account's that it cannot find.
    const live = prompt(h, () => h.pool.query('alter table core.files rename to files_away'));
    const res = await runWith(h, live.deps, 'delete-account', a.accountId, '--yes', 'Calaway Farms', '--backup-to', out);
    await Promise.all(live.sent);
    await h.pool.query('alter table core.files_away rename to files');
    expect(res.code).toBe(1);
    expect(res.out).toMatch(/^The backup could not be made, so nothing was deleted\. Calaway Farms is left paused: restore it with "restore /);
    expect(res.out).toContain(a.accountId);
    expect((await h.pool.query('select state, paused_why from core.billing where account_id = $1', [a.accountId])).rows).toEqual([{ state: 'paused', paused_why: 'operator' }]);
    expect(await schemas(h)).toEqual([schemaName(a.accountId)]);
    expect((await filesOf(h, a.accountId)).length).toBeGreaterThanOrEqual(2);
    // The owner is told nothing: no letter says the account is paused, and none that nothing will be deleted.
    expect(toOwner(h, 'dana@example.com')).toEqual([]);
    expect((await run(h, 'restore', a.accountId)).out).toBe('Calaway Farms is restored: trial.');
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('a backup that lists missing files is not deleted on', async () => {
  const h = await makeHarness();
  const a = await populated(h, 'dana@example.com', 'Calaway Farms');
  const out = await folder();
  try {
    const stored = await filesOf(h, a.accountId);
    await rm(join(h.filesDir, stored[0]!));
    const res = await run(h, 'delete-account', a.accountId, '--yes', 'Calaway Farms', '--backup-to', out);
    expect(res.code).toBe(1);
    expect(res.out).toContain('The backup is missing 1 file');
    expect(res.out).toContain(h.filesDir);
    expect(res.out).toContain('Nothing was deleted');
    expect(res.out).toContain(`restore ${a.accountId}`);
    expect(await schemas(h)).toEqual([schemaName(a.accountId)]);
    expect((await h.pool.query('select count(*)::int as n from core.accounts')).rows).toEqual([{ n: 1 }]);
    expect((await h.pool.query('select state from core.billing')).rows).toEqual([{ state: 'paused' }]);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('a delete that fails in the database is rolled back whole and leaves the account paused', async () => {
  const h = await makeHarness();
  const a = await populated(h, 'dana@example.com', 'Calaway Farms');
  await h.pool.query('create table core.zz_hold (id uuid primary key default gen_random_uuid(), account_id uuid not null references core.accounts on delete restrict)');
  await h.pool.query('insert into core.zz_hold (account_id) values ($1)', [a.accountId]);
  const out = await folder();
  try {
    const res = await run(h, 'delete-account', a.accountId, '--yes', 'Calaway Farms', '--backup-to', out);
    expect(res.code).toBe(1);
    expect(res.out).toMatch(/^The account could not be deleted and nothing was changed\..*Calaway Farms is left paused/);
    expect(res.out).toContain('is kept at');
    expect(await schemas(h)).toEqual([schemaName(a.accountId)]);
    expect((await h.pool.query('select state from core.billing')).rows).toEqual([{ state: 'paused' }]);
    expect((await filesOf(h, a.accountId)).length).toBeGreaterThanOrEqual(2);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('a files folder that cannot be removed after the delete is reported with its path and the account said to be gone', async () => {
  const h = await makeHarness();
  const a = await h.signUpVerified('dana@example.com', 'Calaway Farms');
  const out = await folder();
  const asFile = join(out, 'not-a-folder');
  await writeFile(asFile, 'x');
  try {
    const res = await admin({ pool: h.pool, config: { ...h.config, filesDir: asFile }, billing: h.billing.deps, mailer: h.mailer, env: {} }, ['delete-account', a.accountId, '--yes', 'Calaway Farms', '--backup-to', join(out, 'b')]);
    expect(res.code).toBe(1);
    expect(res.out).toMatch(/^Calaway Farms is deleted from the database and backed up to /);
    expect(res.out).toContain(join(asFile, schemaName(a.accountId)));
    expect(res.out).toMatch(/Remove that folder by hand\./);
    expect((await h.pool.query('select count(*)::int as n from core.accounts')).rows).toEqual([{ n: 0 }]);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('restore and uncomp say so when there is nothing to do', async () => {
  const h = await makeHarness();
  await h.signUpVerified('dana@example.com', 'Calaway Farms');
  expect(await run(h, 'restore', 'dana@example.com')).toEqual({ code: 1, out: 'Calaway Farms is not paused.' });
  expect(await run(h, 'uncomp', 'dana@example.com')).toEqual({ code: 1, out: 'Calaway Farms has no plan given by hand.' });
});

test('mail-test on a server with no mail server says the mail only went to the log', async () => {
  const h = await makeHarness();
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  try {
    const mailer = new ConsoleMailer();
    const res = await admin({ pool: h.pool, config: h.config, billing: h.billing.deps, mailer, env: {} }, ['mail-test', 'me@example.com']);
    expect(res).toEqual({ code: 1, out: 'The test mail was only printed to the server\'s log, because no SMTP address (SMTP_URL) is set. Nothing was sent to me@example.com.' });
  } finally {
    log.mockRestore();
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

test('a delete writes the owner no letter: the pause before it says nothing, however fast the mail goes out', async () => {
  const h = await makeHarness();
  const a = await populated(h, 'dana@example.com', 'Calaway Farms');
  const out = await folder();
  try {
    // The operator's own pause, for comparison, does write.
    const b = await h.signUpVerified('ben@example.com', 'North Forty');
    const told = prompt(h);
    await runWith(h, told.deps, 'pause', b.accountId);
    await Promise.all(told.sent);
    expect(toOwner(h, 'ben@example.com')).toEqual(['North Forty is paused']);
    const live = prompt(h);
    const res = await runWith(h, live.deps, 'delete-account', a.accountId, '--yes', 'Calaway Farms', '--backup-to', out);
    await Promise.all(live.sent);
    await h.mail.drain();
    expect(res.code).toBe(0);
    expect(toOwner(h, 'dana@example.com')).toEqual([]);
    expect(h.mailer.sent.filter((m) => /Nothing has been deleted and nothing will be/.test(m.text)).map((m) => m.to)).toEqual(['ben@example.com']);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('the whole life of a delete on a paying account: no letter, its plan named to stop, restored from the folder it named, paused by the operator until restored', async () => {
  const h = await makeHarness();
  const a = await populated(h, 'dana@example.com', 'Calaway Farms');
  const me = { userId: a.userId, email: 'dana@example.com', accountId: a.accountId, accountName: 'Calaway Farms', isOwner: true };
  const checkout = (await startCheckout(h.billing.deps, me, { plan: 'farm' })).url.split('/').at(-1)!;
  await h.provider.pay(checkout);
  await confirmCheckout(h.billing.deps, me, { checkout });
  await h.billing.drainEvents();
  const { customerId, subscriptionId } = (await h.provider.checkout(checkout))!;
  // A provider goes on knowing an account that Shortline has deleted; the stand-in's records go with the account, so they are kept here.
  const known = (await h.pool.query<{ id: string; kind: string; account_id: string; body: object }>('select id, kind, account_id, body from core.standin where account_id = $1', [a.accountId])).rows;
  const out = await folder();
  try {
    const live = prompt(h);
    const res = await runWith(h, live.deps, 'delete-account', 'dana@example.com', '--yes', 'Calaway Farms', '--backup-to', out);
    await Promise.all(live.sent);
    const dir = join(out, a.accountId, (await readdir(join(out, a.accountId)))[0]!);
    expect(res).toEqual({ code: 0, out: `Calaway Farms is backed up to ${dir}, and deleted: its records, its people and its files. Stop its plan at the payment provider: customer ${customerId}, subscription ${subscriptionId}.` });
    expect(toOwner(h, 'dana@example.com')).toEqual([]);
    expect((await h.pool.query('select count(*)::int as n from core.accounts where id = $1', [a.accountId])).rows).toEqual([{ n: 0 }]);
    // Put back from the folder the command named: it is as it was backed up, paused by the operator.
    await restoreAccount({ from: dir, databaseUrl: h.databaseUrl, filesDir: h.filesDir });
    for (const k of known) await h.pool.query('insert into core.standin (id, kind, account_id, body) values ($1, $2, $3, $4)', [k.id, k.kind, k.account_id, JSON.stringify(k.body)]);
    const show = (await run(h, 'show', a.accountId)).out;
    expect(show).toContain('Plan: Farm (paused, operator)');
    expect(show).toContain('Payment provider: knows it (a customer, a subscription)');
    expect((await filesOf(h, a.accountId)).length).toBeGreaterThanOrEqual(2);
    // Restored by the operator, it is what the provider says of its plan.
    expect(await run(h, 'restore', a.accountId)).toEqual({ code: 0, out: 'Calaway Farms is restored: active.' });
    expect((await h.pool.query('select state, plan, subscription_id from core.billing where account_id = $1', [a.accountId])).rows).toEqual([{ state: 'active', plan: 'farm', subscription_id: subscriptionId }]);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('what the provider knows of a deleted account is read as it is deleted: a plan paid during the backup is named, and so is a checkout left open', async () => {
  const h = await makeHarness();
  const [a, b] = [await h.signUpVerified('dana@example.com', 'Calaway Farms'), await h.signUpVerified('ben@example.com', 'North Forty')];
  const out = await folder();
  try {
    // The provider's word arrives after the pause, while the backup is being made.
    const during = prompt(h, () => h.pool.query("update core.billing set customer_id = 'cus_late', subscription_id = 'sub_late' where account_id = $1", [a.accountId]));
    const res = await runWith(h, during.deps, 'delete-account', a.accountId, '--yes', 'Calaway Farms', '--backup-to', out);
    await Promise.all(during.sent);
    expect(res.code).toBe(0);
    expect(res.out).toMatch(/Stop its plan at the payment provider: customer cus_late, subscription sub_late\.$/);
    // Payment details were being added, and the provider could not be asked to end the page when the account was paused.
    const me = { userId: b.userId, email: 'ben@example.com', accountId: b.accountId, accountName: 'North Forty', isOwner: true };
    const open = (await startCheckout(h.billing.deps, me, { plan: 'starter' })).url.split('/').at(-1)!;
    const down = { ...h.billing.deps, provider: Object.assign(Object.create(h.provider) as typeof h.provider, { checkout: async () => { throw new ProviderDown('x'); } }) };
    const left = await runWith(h, down, 'delete-account', b.accountId, '--yes', 'North Forty', '--backup-to', out);
    expect(left.code).toBe(0);
    expect(left.out).toMatch(new RegExp(`Payment details were being added to it: look at the payment provider for checkout ${open}, end it if it is open and stop any plan it made\\.$`));
    expect(left.out).not.toContain('It had no plan');
    // With the provider answering, the page is ended at the pause, and there is nothing left there.
    const c = await h.signUpVerified('cy@example.com', 'Cy Acres');
    await startCheckout(h.billing.deps, { ...me, userId: c.userId, email: 'cy@example.com', accountId: c.accountId, accountName: 'Cy Acres' }, { plan: 'starter' });
    expect((await run(h, 'delete-account', c.accountId, '--yes', 'Cy Acres', '--backup-to', out)).out).toMatch(/It had no plan at the payment provider\.$/);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('a backup folder that cannot be written, or a backup tool that is not there, is found before the account is paused', async () => {
  const h = await makeHarness();
  const a = await populated(h, 'dana@example.com', 'Calaway Farms');
  const out = await folder();
  const notAFolder = join(out, 'a-file');
  await writeFile(notAFolder, 'x');
  const untouched = async () => {
    expect((await h.pool.query('select state, paused_why from core.billing where account_id = $1', [a.accountId])).rows).toEqual([{ state: 'trial', paused_why: null }]);
    expect(await schemas(h)).toEqual([schemaName(a.accountId)]);
  };
  const pgBin = process.env.PG_BIN;
  try {
    const res = await run(h, 'delete-account', a.accountId, '--yes', 'Calaway Farms', '--backup-to', notAFolder);
    expect(res.code).toBe(1);
    expect(res.out).toMatch(/^The backup folder cannot be written: .+ Nothing was deleted, and Calaway Farms is as it was\.$/);
    await untouched();
    // No pg_dump where the tools are looked for.
    process.env.PG_BIN = join(out, 'no-tools');
    const tool = await run(h, 'delete-account', a.accountId, '--yes', 'Calaway Farms', '--backup-to', join(out, 'backups'));
    expect(tool.code).toBe(1);
    expect(tool.out).toMatch(/^The backup cannot be made: pg_dump is not in PG_BIN .+ Nothing was deleted, and Calaway Farms is as it was\.$/);
    await untouched();
  } finally {
    if (pgBin === undefined) delete process.env.PG_BIN;
    else process.env.PG_BIN = pgBin;
    await rm(out, { recursive: true, force: true });
  }
});

test('comp says when a plan at the provider goes on charging and when it lifted a pause; restore says when an account stays paused, and why', async () => {
  const h = await makeHarness();
  const a = await h.signUpVerified('dana@example.com', 'Calaway Farms');
  const me = { userId: a.userId, email: 'dana@example.com', accountId: a.accountId, accountName: 'Calaway Farms', isOwner: true };
  await h.pool.query("update core.billing set trial_ends_on = '2020-01-01' where account_id = $1", [a.accountId]);
  // Paused for its trial: the operator's restore cannot bring it back, and says what can.
  await h.billing.tick(a.accountId);
  expect(await run(h, 'restore', a.accountId)).toEqual({ code: 1, out: 'Calaway Farms is still paused: its trial has ended. Payment details added by its owner bring it back.' });
  // Paused by the operator on top of that: the operator's pause is lifted, and the trial's is still there.
  await run(h, 'pause', a.accountId);
  expect(await run(h, 'restore', a.accountId)).toEqual({ code: 0, out: "The operator's pause of Calaway Farms is lifted, but it is still paused: its trial has ended. Payment details added by its owner bring it back." });
  // It pays, and is then given a plan by hand while paused by the operator.
  const checkout = (await startCheckout(h.billing.deps, me, { plan: 'starter' })).url.split('/').at(-1)!;
  await h.provider.pay(checkout);
  await confirmCheckout(h.billing.deps, me, { checkout });
  const { customerId, subscriptionId } = (await h.provider.checkout(checkout))!;
  await run(h, 'pause', a.accountId);
  expect(await run(h, 'comp', a.accountId, 'farm')).toEqual({ code: 0, out: 'Calaway Farms now has the Farm plan with nothing to pay, and room for 25,000 records. It was paused, and is not now. '
    + `It still has a plan at the payment provider, which goes on charging: stop it there (customer ${customerId}, subscription ${subscriptionId}).` });
  // The largest cap is the one a cap can be.
  expect((await run(h, 'comp', a.accountId, 'farm', '--cap', '2147483647')).code).toBe(0);
  expect((await run(h, 'comp', a.accountId, 'farm', '--cap', '2147483648')).out).toBe('A cap is a whole number from 1 to 2,147,483,647.');
});
