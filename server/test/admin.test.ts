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
  await h.pool.query("insert into core.mail (kind, to_address, subject, body, status, attempts, last_error) values ('reset', 'gone@example.com', 'Choose a new Tabulary password', '', 'failed', 6, '550 5.1.1 no such user')");
  expect((await run(h, 'mail')).out).toMatch(/reset\s+gone@example\.com\s+550 5\.1\.1 no such user/);
  expect(await run(h, 'mail-test', 'me@example.com')).toEqual({ code: 0, out: 'Sent. Look for "Tabulary mail test" at me@example.com.' });
  expect(h.mailer.sent.at(-1)).toMatchObject({ to: 'me@example.com', subject: 'Tabulary mail test' });
  h.mailer.refusing.add('me@example.com');
  expect((await run(h, 'mail-test', 'me@example.com')).code).toBe(1);
  expect((await run(h, 'mail-test', 'not an address')).code).toBe(1);
  // The harness is a development configuration: check says so by what it finds, and the legal text is still to come.
  const check = await run(h, 'check');
  expect(check.code).toBe(1);
  expect(check.out).toContain('TABULARY_DEV=1 is set: this configuration is for development.');
  expect(check.out).toContain('PAYMENTS=standin is for development');
  expect(check.out).toContain('The database answers.');
  expect(check.out).toContain('The files directory can be written.');
  expect(check.out).not.toContain('Ready.');
  expect(check.out).not.toContain(h.databaseUrl);
});

test('check asks the mail server for a sign-in, and a refusal is a line against serving', async () => {
  const h = await makeHarness({ devMode: false });
  let asked = 0;
  const mailer = Object.assign(h.mailer, { check: async () => { asked += 1; throw new Error('The mail server offers no way to sign in that Tabulary has'); } });
  const res = await admin({ pool: h.pool, config: h.config, billing: h.billing.deps, mailer, env: {} }, ['check']);
  expect(asked).toBe(1);
  expect(res.code).toBe(1);
  expect(res.out).toContain('The mail server did not take a sign-in: The mail server offers no way to sign in that Tabulary has');
  expect(res.out).not.toContain('TABULARY_DEV=1 is set');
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
  const base = { DATABASE_URL: 'postgres://u:secret-pw@db/tabulary', PUBLIC_URL: 'https://x.example.org', FILES_DIR: '/tmp/files' };
  const missing = loadAdminConfig(base);
  expect(missing).toEqual({ refusal: 'The server\'s configuration is not complete: PAYMENTS is required unless TABULARY_DEV=1. Run this command with the same environment as the server (see help).' });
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
  // A provider goes on knowing an account that Tabulary has deleted; the stand-in's records go with the account, so they are kept here.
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

const linkOf = (out: string): string => out.match(/https?:\/\/\S+/)![0];
const tokenOf = (out: string): string => new URL(linkOf(out)).searchParams.get('token')!;
const post = (h: Harness, url: string, payload: object) => h.app.inject({ method: 'POST', url, payload });

test('add-account makes an account and its owner as a verified sign-up would, with no password, and a link to set one', async () => {
  const h = await makeHarness();
  const normal = await h.signUpVerified('dana@example.com', 'Calaway Farms');
  const added = await run(h, 'add-account', 'North Forty', 'Ben@Example.com');
  expect(added.code).toBe(0);
  expect(linkOf(added.out)).toMatch(/^http:\/\/localhost:5173\/reset\?token=[\w-]{43}$/);
  const rows = async (accountId: string) => (await h.pool.query(
    `select a.time_zone, b.plan, b.state, b.record_cap, b.trial_ends_on - (now() at time zone a.time_zone)::date as trial_days,
            (select count(*)::int from information_schema.schemata s where s.schema_name = 'acct_' || replace(a.id::text, '-', '')) as tenant_schema,
            u.is_owner, u.password_hash is null as no_password, u.email_verified_at is not null as verified
       from core.accounts a join core.billing b on b.account_id = a.id join core.users u on u.account_id = a.id where a.id = $1`, [accountId])).rows;
  const made = (await h.pool.query<{ account_id: string }>("select account_id from core.users where email = 'ben@example.com'")).rows[0]!.account_id;
  const [want] = await rows(normal.accountId);
  const [got] = await rows(made);
  expect(got).toEqual({ ...want, no_password: true });
  expect(got).toMatchObject({ plan: 'starter', state: 'trial', trial_days: 30, tenant_schema: 1, is_owner: true, verified: true });
  expect((await run(h, 'show', 'ben@example.com')).out).toContain('North Forty');
});

test('add-account: the link sets the password once, for an hour, and then the owner can sign in', async () => {
  const h = await makeHarness();
  const added = await run(h, 'add-account', 'Calaway Farms', 'ben@example.com');
  const token = tokenOf(added.out);
  expect((await post(h, '/api/auth/login', { email: 'ben@example.com', password: 'a long password 1' })).statusCode).toBe(401);
  expect((await h.pool.query("select round(extract(epoch from expires_at - now()) / 60)::int as minutes from core.email_tokens where purpose = 'reset' and used_at is null")).rows).toEqual([{ minutes: 60 }]);
  expect((await post(h, '/api/auth/reset', { token, password: 'a long password 1' })).statusCode).toBe(204);
  const login = await post(h, '/api/auth/login', { email: 'ben@example.com', password: 'a long password 1' });
  expect(login.statusCode).toBe(200);
  const me = await h.app.inject({ method: 'GET', url: '/api/me', headers: { cookie: String(login.headers['set-cookie']).split(';')[0]! } });
  expect(me.json()).toMatchObject({ email: 'ben@example.com', accountName: 'Calaway Farms', isOwner: true });
  expect((await post(h, '/api/auth/reset', { token, password: 'another long password' })).json()).toEqual({ error: { code: 'invalid', message: 'This link no longer works. Ask for a new one.' } });
  // Only the link's hash is kept.
  expect((await h.pool.query('select count(*)::int as n from core.email_tokens where token_hash = $1', [token])).rows).toEqual([{ n: 0 }]);
});

test('add-account says which happened: a letter queued when mail is set, only the link when it is not', async () => {
  const h = await makeHarness();
  const sent = await run(h, 'add-account', 'Calaway Farms', 'ben@example.com');
  expect(sent.out).toContain('A letter with the link is queued for ben@example.com');
  expect(sent.out).not.toContain('No letter was sent');
  const letter = await h.sentTo('ben@example.com');
  expect(letter.subject).toBe('Choose a new Tabulary password');
  expect(letter.text).toContain(linkOf(sent.out));
  // Without a mail server nothing is queued: the link printed here is all there is.
  const printed = await admin({ pool: h.pool, config: h.config, billing: h.billing.deps, mailer: new ConsoleMailer(), env: {} }, ['add-account', 'North Forty', 'dana@example.com']);
  expect(printed.code).toBe(0);
  expect(printed.out).toContain('No letter was sent: no mail server is set (SMTP_URL).');
  expect((await h.pool.query("select count(*)::int as n from core.mail where to_address = 'dana@example.com'")).rows).toEqual([{ n: 0 }]);
  expect((await post(h, '/api/auth/reset', { token: tokenOf(printed.out), password: 'a long password 1' })).statusCode).toBe(204);
});

test('add-account never prints a password or a token but the one link', async () => {
  const h = await makeHarness();
  const { out } = await run(h, 'add-account', 'Calaway Farms', 'ben@example.com');
  expect(out.match(/token=/g)).toHaveLength(1);
  const rest = out.replace(linkOf(out), '');
  expect(rest).not.toMatch(/\$argon|password_hash|[A-Za-z0-9_-]{32,}/);
  const hash = (await h.pool.query('select token_hash from core.email_tokens')).rows[0]!.token_hash as string;
  expect(out).not.toContain(hash);
});

test('add-account --comp gives a plan from Tabulary, so a trial never ends on it', async () => {
  const h = await makeHarness();
  const added = await run(h, 'add-account', 'Calaway Farms', 'ben@example.com', '--comp');
  expect(added.code).toBe(0);
  expect(added.out).toContain('a plan given by Tabulary');
  expect((await h.pool.query('select plan, state, record_cap from core.billing')).rows).toEqual([{ plan: 'operation', state: 'comp', record_cap: null }]);
  expect((await run(h, 'list', '--state', 'comp')).out).toMatch(/Calaway Farms\s+ben@example\.com\s+operation\s+comp/);
  await h.pool.query("update core.billing set trial_ends_on = '2020-01-01'");
  await h.billing.tick((await h.pool.query('select id from core.accounts')).rows[0]!.id);
  expect((await h.pool.query('select state from core.billing')).rows).toEqual([{ state: 'comp' }]);
  // Without the switch it is a trial.
  await run(h, 'add-account', 'North Forty', 'dana@example.com');
  expect((await h.pool.query("select state from core.billing b join core.users u on u.account_id = b.account_id where u.email = 'dana@example.com'")).rows).toEqual([{ state: 'trial' }]);
});

test('add-account refuses an address that has an account, one that is not an address and an empty name, in a line each, and writes nothing', async () => {
  const h = await makeHarness();
  await h.signUpVerified('dana@example.com', 'Calaway Farms');
  const before = async () => (await h.pool.query('select (select count(*)::int from core.accounts) as accounts, (select count(*)::int from core.users) as users, (select count(*)::int from core.email_tokens) as tokens, (select count(*)::int from core.mail) as mail')).rows[0];
  const was = await before();
  expect(await run(h, 'add-account', 'Second Farm', 'dana@example.com')).toEqual({ code: 1, out: 'dana@example.com already has an account: password-link dana@example.com makes it a new link to choose a password.' });
  expect(await run(h, 'add-account', 'Second Farm', 'DANA@example.com', '--comp')).toEqual({ code: 1, out: 'DANA@example.com already has an account: password-link DANA@example.com makes it a new link to choose a password.' });
  for (const bad of ['dana', 'dana@', 'a b@example.com', '@example.com', '']) {
    expect(await run(h, 'add-account', 'Second Farm', bad)).toEqual({ code: 1, out: `"${bad}" is not an email address.` });
  }
  for (const name of ['', '   ']) expect(await run(h, 'add-account', name, 'new@example.com')).toEqual({ code: 1, out: 'The account needs a name.' });
  expect(await before()).toEqual(was);
  expect(await run(h, 'add-account')).toEqual({ code: 1, out: 'Usage: add-account "<account name>" <owner\'s email> [--comp]' });
  expect((await run(h, 'add-account', 'Second Farm')).out).toMatch(/^Usage: add-account/);
  expect((await run(h, 'add-account', 'a', 'b@example.com', 'c')).out).toMatch(/^Usage: add-account/);
  expect(await run(h, 'add-account', 'Second Farm', 'new@example.com', '--wat')).toEqual({ code: 1, out: ADMIN_HELP });
});

test('the help lists add-account, and it needs the server\'s configuration', () => {
  expect(ADMIN_HELP).toMatch(/^ {2}add-account "<account name>" <owner's email> \[--comp\]$/m);
  expect(needsConfig(['add-account'])).toBe(true);
});

test('check on a server in closed testing says what it is and can end Ready, while one that is not still says what stands against it', async () => {
  const h = await makeHarness({ devMode: false });
  const testing = { ...h.config, closedTesting: true, publicUrl: 'https://tabulary.example.net', trustProxy: true, databaseUrl: 'postgres://tabulary:a-long-real-password@db:5432/tabulary' };
  const res = await admin({ pool: h.pool, config: testing, billing: h.billing.deps, mailer: new ConsoleMailer(), env: {} }, ['check']);
  expect(res.out).toContain('Closed testing: payments are the stand-in, so nobody is charged.');
  expect(res.out).toContain('Closed testing: no mail server is set, so letters are only written to the server\'s log.');
  expect(res.out).toMatch(/Closed testing: sign-up is closed \(/);
  expect(res.out).not.toContain('Against it');
  expect(res.out.split('\n').at(-1)).toBe('Ready.');
  expect(res.code).toBe(0);
  // The same configuration without the setting is not ready.
  const plain = await admin({ pool: h.pool, config: { ...testing, closedTesting: false }, billing: h.billing.deps, mailer: new ConsoleMailer(), env: {} }, ['check']);
  expect(plain.code).toBe(1);
  expect(plain.out).toContain('Against it: PAYMENTS=standin is for development');
});

test('password-link makes a fresh link for a person with no password yet, and an older link stops working', async () => {
  const h = await makeHarness();
  const added = await run(h, 'add-account', 'Calaway Farms', 'ben@example.com');
  const first = tokenOf(added.out);
  const again = await run(h, 'password-link', 'Ben@Example.com');
  expect(again.code).toBe(0);
  expect(again.out).toContain('A letter with the link is queued for ben@example.com');
  const second = tokenOf(again.out);
  expect(second).not.toBe(first);
  expect((await h.sentTo('ben@example.com')).text).toContain(linkOf(again.out));
  expect((await post(h, '/api/auth/reset', { token: first, password: 'a long password 1' })).statusCode).toBe(422);
  expect((await post(h, '/api/auth/reset', { token: second, password: 'a long password 1' })).statusCode).toBe(204);
  expect((await post(h, '/api/auth/login', { email: 'ben@example.com', password: 'a long password 1' })).statusCode).toBe(200);
  // The link works once.
  expect((await post(h, '/api/auth/reset', { token: second, password: 'another long password' })).statusCode).toBe(422);
});

test('password-link for a person who has a password gives a link that changes it; with no mail server it prints the link and says no letter was sent', async () => {
  const h = await makeHarness();
  await h.signUpVerified('dana@example.com', 'Calaway Farms');
  const printed = await admin({ pool: h.pool, config: h.config, billing: h.billing.deps, mailer: new ConsoleMailer(), env: {} }, ['password-link', 'dana@example.com']);
  expect(printed.code).toBe(0);
  expect(printed.out).toContain('No letter was sent: no mail server is set (SMTP_URL).');
  expect(printed.out.match(/token=/g)).toHaveLength(1);
  expect((await h.pool.query("select count(*)::int as n from core.mail where to_address = 'dana@example.com' and kind = 'reset'")).rows).toEqual([{ n: 0 }]);
  expect((await post(h, '/api/auth/reset', { token: tokenOf(printed.out), password: 'a new long password' })).statusCode).toBe(204);
  expect((await post(h, '/api/auth/login', { email: 'dana@example.com', password: 'a new long password' })).statusCode).toBe(200);
});

test('password-link refuses an address nobody has, and a missing or extra word, and the help lists it', async () => {
  const h = await makeHarness();
  const before = async () => (await h.pool.query('select (select count(*)::int from core.email_tokens) as tokens, (select count(*)::int from core.mail) as mail')).rows[0];
  const was = await before();
  expect(await run(h, 'password-link', 'nobody@example.com')).toEqual({ code: 1, out: 'Nobody has the address nobody@example.com.' });
  expect(await run(h, 'password-link', 'not an address')).toEqual({ code: 1, out: '"not an address" is not an email address.' });
  expect(await run(h, 'password-link')).toEqual({ code: 1, out: 'Usage: password-link <email>' });
  expect((await run(h, 'password-link', 'a@example.com', 'b@example.com')).out).toBe('Usage: password-link <email>');
  expect(await before()).toEqual(was);
  expect(ADMIN_HELP).toMatch(/^ {2}password-link <email> {2,}\S/m);
  expect(needsConfig(['password-link'])).toBe(true);
});
