import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { addDays } from '@tabulary/shared/dates';
import { todayIn } from '@tabulary/shared/forms';
import { TRIAL_DAYS } from '@tabulary/shared/plans';
import { trackHarnesses } from './harness.js';
import { hashPassword } from '../src/auth/passwords.js';
import { hashToken } from '../src/auth/service.js';
import { recountMissing } from '../src/billing/counts.js';
import { MIGRATE_LOCK, runMigrations } from '../src/migrate.js';
import { qualified } from '../src/tenant/names.js';

const makeHarness = trackHarnesses();

test('migrations create the core tables and are safe to rerun', async () => {
  const h = await makeHarness();                       // already ran them once
  const { rows } = await h.pool.query(`select table_name from information_schema.tables where table_schema = 'core'`);
  expect(rows.map((r) => r.table_name as string).sort()).toEqual([
    'accounts', 'app_admins', 'app_home_reports', 'app_members', 'apps', 'automation_clock', 'automation_effects', 'automation_mail',
    'automation_runs', 'automations', 'billing', 'billing_notices', 'email_tokens', 'example_records', 'field_counters', 'fields', 'file_removals', 'files',
    'form_fields', 'forms', 'imports', 'login_failures', 'mail', 'payment_events', 'reports', 'roles', 'sessions', 'standin', 'tables', 'throttle', 'users']);
  expect(await runMigrations(h.pool)).toEqual([]);
});

test('002 adds field settings and allows the three new field types', async () => {
  const h = await makeHarness();
  const col = await h.pool.query(`select data_type from information_schema.columns
    where table_schema = 'core' and table_name = 'fields' and column_name = 'config'`);
  expect(col.rows).toEqual([{ data_type: 'jsonb' }]);
  const o = await h.signUpVerified();
  const app = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: o.cookie }, payload: { name: 'Shop' } })).json();
  const t = (await h.app.inject({ method: 'POST', url: `/api/apps/${app.id}/tables`, headers: { cookie: o.cookie }, payload: { name: 'Parts' } })).json();
  const insert = (type: string) => h.pool.query(
    `insert into core.fields (id, table_id, name, type, position) values (gen_random_uuid(), $1, $2, $2, 0)`, [t.id, type]);
  await expect(insert('rollup')).resolves.toBeDefined();
  await expect(insert('video')).rejects.toMatchObject({ code: '23514' });
});

test('004 allows formula fields', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified();
  const app = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: o.cookie }, payload: { name: 'Shop' } })).json();
  const t = (await h.app.inject({ method: 'POST', url: `/api/apps/${app.id}/tables`, headers: { cookie: o.cookie }, payload: { name: 'Parts' } })).json();
  await expect(h.pool.query(
    `insert into core.fields (id, table_id, name, type, position) values (gen_random_uuid(), $1, 'F', 'formula', 0)`, [t.id])).resolves.toBeDefined();
});

test('005 gives every account a time zone, UTC unless one is chosen', async () => {
  const h = await makeHarness();
  const col = await h.pool.query(`select is_nullable, column_default from information_schema.columns
    where table_schema = 'core' and table_name = 'accounts' and column_name = 'time_zone'`);
  expect(col.rows).toEqual([{ is_nullable: 'NO', column_default: "'UTC'::text" }]);
});

test('006 adds date and today functions that never raise', async () => {
  const h = await makeHarness();
  const { rows } = await h.pool.query(`select core.formula_date(2026, 2, 31)::text as a, core.formula_date(2024, 2, 29)::text as b,
    core.formula_date(1e300, 1, 1)::text as c, core.formula_today('Nope/Zone') = (now() at time zone 'UTC')::date as d`);
  expect(rows).toEqual([{ a: null, b: '2024-02-29', c: null, d: true }]);
});

test('007 keeps forms and their entries, removed with their table or field', async () => {
  const h = await makeHarness();
  const cols = await h.pool.query(`select column_name, is_nullable from information_schema.columns
    where table_schema = 'core' and table_name = 'form_fields'`);
  expect(Object.fromEntries(cols.rows.map((c) => [c.column_name, c.is_nullable]))).toEqual({
    form_id: 'NO', field_id: 'NO', position: 'NO', required: 'NO', default_value: 'YES', keep: 'NO', hidden: 'NO' });

  const o = await h.signUpVerified();
  const app = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: o.cookie }, payload: { name: 'Shop' } })).json();
  const table = async (name: string) =>
    (await h.app.inject({ method: 'POST', url: `/api/apps/${app.id}/tables`, headers: { cookie: o.cookie }, payload: { name } })).json().id as string;
  const field = async (tableId: string, name: string) => (await h.app.inject({
    method: 'POST', url: `/api/tables/${tableId}/fields`, headers: { cookie: o.cookie }, payload: { name, type: 'text' } })).json().id as string;
  const parts = await table('Parts');
  const bins = await table('Bins');
  const [a, b] = [await field(parts, 'A'), await field(parts, 'B')];
  const c = await field(bins, 'C');
  const form = async (tableId: string, fieldIds: string[]) => {
    const id = (await h.pool.query(`insert into core.forms (id, table_id, name, position) values (gen_random_uuid(), $1, 'F', 0) returning id`,
      [tableId])).rows[0].id as string;
    for (const [i, f] of fieldIds.entries()) {
      await h.pool.query('insert into core.form_fields (form_id, field_id, position) values ($1, $2, $3)', [id, f, i]);
    }
    return id;
  };
  const partsForm = await form(parts, [a, b]);
  const binsForm = await form(bins, [c]);
  await expect(h.pool.query(`insert into core.forms (id, table_id, name, position) values (gen_random_uuid(), $1, 'f', 1)`, [parts]))
    .rejects.toMatchObject({ code: '23505' });
  const entriesOf = async (formId: string) => (await h.pool.query(
    'select field_id from core.form_fields where form_id = $1 order by position', [formId])).rows.map((r) => r.field_id as string);

  expect((await h.app.inject({ method: 'DELETE', url: `/api/fields/${a}`, headers: { cookie: o.cookie } })).statusCode).toBe(204);
  expect(await entriesOf(partsForm)).toEqual([b]);
  expect((await h.app.inject({ method: 'DELETE', url: `/api/tables/${bins}`, headers: { cookie: o.cookie } })).statusCode).toBe(204);
  expect((await h.pool.query('select 1 from core.forms where id = $1', [binsForm])).rowCount).toBe(0);
  expect(await entriesOf(binsForm)).toEqual([]);
  expect((await h.pool.query('select 1 from core.forms where id = $1', [partsForm])).rowCount).toBe(1);
});

test('008 moves accounts on zone names the browser reads differently to UTC, and leaves the rest', async () => {
  const h = await makeHarness();
  const zones = ['CET', 'EET', 'WET', 'MET', 'posixrules', 'Europe/Paris', 'America/Los_Angeles', 'UTC'];
  const accounts: string[] = [];
  for (const zone of zones) {
    const { accountId } = await h.signUpVerified();
    await h.pool.query('update core.accounts set time_zone = $2 where id = $1', [accountId, zone]);
    accounts.push(accountId);
  }
  await h.pool.query(`delete from public.schema_migrations where name = '008_legacy_time_zones.sql'`);
  expect(await runMigrations(h.pool)).toEqual(['008_legacy_time_zones.sql']);
  const { rows } = await h.pool.query<{ id: string; time_zone: string }>('select id, time_zone from core.accounts where id = any($1)', [accounts]);
  const zoneOf = new Map(rows.map((r) => [r.id, r.time_zone]));
  expect(accounts.map((id) => zoneOf.get(id))).toEqual(['UTC', 'UTC', 'UTC', 'UTC', 'UTC', 'Europe/Paris', 'America/Los_Angeles', 'UTC']);
});

test('009 keeps files with their table and field, allows the attachment type, and queues every deleted file', async () => {
  const h = await makeHarness();
  const cols = await h.pool.query(`select column_name, is_nullable from information_schema.columns
    where table_schema = 'core' and table_name = 'files'`);
  expect(Object.fromEntries(cols.rows.map((c) => [c.column_name, c.is_nullable]))).toEqual({
    id: 'NO', account_id: 'NO', table_id: 'NO', field_id: 'NO', record_id: 'YES', name: 'NO', content_type: 'NO', size_bytes: 'NO',
    sha256: 'NO', has_thumb: 'NO', uploaded_by: 'YES', created_at: 'NO', attached_at: 'YES' });
  const o = await h.signUpVerified();
  const app = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: o.cookie }, payload: { name: 'Shop' } })).json();
  const t = (await h.app.inject({ method: 'POST', url: `/api/apps/${app.id}/tables`, headers: { cookie: o.cookie }, payload: { name: 'Parts' } })).json();
  const field = (await h.pool.query(
    `insert into core.fields (id, table_id, name, type, position) values (gen_random_uuid(), $1, 'Photos', 'attachment', 0) returning id`, [t.id])).rows[0].id;
  const insert = (record: string | null, attached: string | null) => h.pool.query(
    `insert into core.files (id, account_id, table_id, field_id, record_id, name, content_type, size_bytes, sha256, attached_at)
     values (gen_random_uuid(), $1, $2, $3, $4::bigint, 'a.jpg', 'image/jpeg', 10, 'x', $5::timestamptz) returning id`,
    [o.accountId, t.id, field, record, attached]);
  // Attached means both a record and a time; pending means neither.
  await expect(insert('1', null)).rejects.toMatchObject({ code: '23514' });
  await expect(insert(null, '2026-12-07T00:00:00Z')).rejects.toMatchObject({ code: '23514' });
  const pending = (await insert(null, null)).rows[0].id as string;
  const attached = (await insert('1', '2026-12-07T00:00:00Z')).rows[0].id as string;
  await h.pool.query('delete from core.files where id = $1', [pending]);
  await h.pool.query('delete from core.accounts where id = $1', [o.accountId]);
  const queued = await h.pool.query('select file_id, account_id, not_before <= now() as due from core.file_removals order by file_id');
  expect(queued.rows).toEqual([pending, attached].sort().map((id) => ({ file_id: id, account_id: o.accountId, due: true })));
});

test('010 keeps reports with their table, names unique within a table ignoring case, and a removed member\'s reports to no one', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified();
  const app = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: o.cookie }, payload: { name: 'Shop' } })).json();
  const t = (await h.app.inject({ method: 'POST', url: `/api/apps/${app.id}/tables`, headers: { cookie: o.cookie }, payload: { name: 'Parts' } })).json();
  const insert = (name: string, kind = 'list', by = o.userId) => h.pool.query(
    `insert into core.reports (id, table_id, name, kind, definition, position, created_by) values (gen_random_uuid(), $1, $2, $3, '{}', 0, $4)`,
    [t.id, name, kind, by]);
  await insert('Open');
  await expect(insert('OPEN')).rejects.toMatchObject({ code: '23505' });
  await expect(insert('Chart', 'chart')).rejects.toMatchObject({ code: '23514' });
  expect((await h.pool.query('select version, created_by from core.reports')).rows).toEqual([{ version: 1, created_by: o.userId }]);
  // The indexes the report service's statements use: a table's reports in order, and a name within a table.
  const indexes = (await h.pool.query(`select indexdef from pg_indexes where schemaname = 'core' and tablename = 'reports'`))
    .rows.map((r) => (r.indexdef as string).replace(/^.* USING btree /, '')).sort();
  expect(indexes).toEqual(['(created_by)', '(id)', '(table_id, lower(name))', '(table_id, "position")'].sort());
  const member = await h.invitedMember(o.cookie, 'member@example.com');
  await insert('By the member', 'list', member.userId);
  await h.pool.query('delete from core.users where id = $1', [member.userId]);
  expect((await h.pool.query(`select created_by from core.reports where name = 'By the member'`)).rows).toEqual([{ created_by: null }]);
  expect((await h.app.inject({ method: 'DELETE', url: `/api/tables/${t.id}`, headers: { cookie: o.cookie } })).statusCode).toBe(204);
  expect((await h.pool.query('select count(*)::int as n from core.reports')).rows[0].n).toBe(0);
});

test('012 keeps everyone of a stage 4 database where they were: the owner and App admins in the app, and members and invitations out', async () => {
  const h = await makeHarness();
  // Back to a database as stage 4 left it: every migration before 012, applied and recorded as runMigrations does.
  await h.pool.query('drop schema core cascade');
  await h.pool.query('delete from public.schema_migrations');
  const dir = fileURLToPath(new URL('../migrations', import.meta.url));
  for (const file of (await readdir(dir)).filter((f) => f.endsWith('.sql') && f < '012').sort()) {
    await h.pool.query(await readFile(`${dir}/${file}`, 'utf8'));
    await h.pool.query('insert into public.schema_migrations (name) values ($1)', [file]);
  }
  // An account planted as the code before this stage wrote one: users without names, an App admin, a member who is
  // neither, and an invitation not yet taken up.
  const accountId = randomUUID();
  const appId = randomUUID();
  const password = 'correct horse 1';
  const hash = await hashPassword(password);
  await h.pool.query(`insert into core.accounts (id, name) values ($1, 'Calaway Farms')`, [accountId]);
  await h.pool.query('insert into core.apps (id, account_id, name) values ($1, $2, $3)', [appId, accountId, 'Shop']);
  const user = async (email: string, isOwner: boolean, passwordHash: string | null) => {
    const id = randomUUID();
    await h.pool.query(`insert into core.users (id, account_id, email, password_hash, is_owner, email_verified_at)
      values ($1, $2, $3, $4, $5, case when $4::text is null then null else now() end)`, [id, accountId, email, passwordHash, isOwner]);
    return id;
  };
  const owner = await user('owner@example.com', true, hash);
  const admin = await user('admin@example.com', false, hash);
  const member = await user('member@example.com', false, hash);
  const invited = await user('invited@example.com', false, null);
  await h.pool.query('insert into core.app_admins (app_id, user_id) values ($1, $2)', [appId, admin]);
  // A second app of the account, which the App admin of the first has no place in.
  const yardId = randomUUID();
  await h.pool.query('insert into core.apps (id, account_id, name) values ($1, $2, $3)', [yardId, accountId, 'Yard']);
  await h.pool.query(`insert into core.email_tokens (id, user_id, purpose, token_hash, expires_at)
    values ($1, $2, 'invite', $3, now() + interval '7 days')`, [randomUUID(), invited, hashToken('planted invitation')]);

  expect(await runMigrations(h.pool)).toEqual(['012_roles.sql', '013_people_of_account.sql', '014_automations.sql', '015_example_records.sql', '016_imports.sql', '017_import_checks.sql', '018_mail.sql', '019_billing.sql', '020_account_keeping.sql', '021_auto_numbers.sql']);

  // No one has a name yet, so each is shown by their email; no one holds a role.
  expect((await h.pool.query('select count(*)::int as n from core.users where name is not null')).rows[0].n).toBe(0);
  expect((await h.pool.query('select count(*)::int as n from core.app_members')).rows[0].n).toBe(0);
  const signIn = async (email: string) => {
    const res = await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
    expect(res.statusCode).toBe(200);
    return String(res.headers['set-cookie']).split(';')[0]!;
  };
  const apps = async (cookie: string) => (await h.app.inject({ method: 'GET', url: '/api/apps', headers: { cookie } })).json();
  const people = async (cookie: string) => h.app.inject({ method: 'GET', url: `/api/apps/${appId}/people`, headers: { cookie } });
  const expected = [{ userId: admin, name: 'admin@example.com' }, { userId: owner, name: 'owner@example.com' }];
  // The owner and the App admin open the app as before and are its people.
  const ownerCookie = await signIn('owner@example.com');
  expect(await apps(ownerCookie)).toEqual([{ id: appId, name: 'Shop', role: 'owner', timeZone: 'UTC' }, { id: yardId, name: 'Yard', role: 'owner', timeZone: 'UTC' }]);
  expect((await people(ownerCookie)).json()).toEqual(expected);
  const adminCookie = await signIn('admin@example.com');
  expect(await apps(adminCookie)).toEqual([{ id: appId, name: 'Shop', role: 'admin', timeZone: 'UTC' }]);
  expect((await people(adminCookie)).json()).toEqual(expected);
  // The App admin of Shop opens no other app: Yard is as an app that does not exist, to its tables, roles and people.
  for (const url of [`/api/apps/${yardId}/people`, `/api/apps/${yardId}/tables`, `/api/apps/${yardId}/roles`, `/api/apps/${yardId}/home`]) {
    const res = await h.app.inject({ method: 'GET', url, headers: { cookie: adminCookie } });
    const missing = await h.app.inject({ method: 'GET', url: url.replace(yardId, randomUUID()), headers: { cookie: adminCookie } });
    expect([res.statusCode, res.body], url).toEqual([404, missing.body]);
  }
  // The member still opens no app; the invitation still works, and the person who takes it up is not let in either.
  const memberCookie = await signIn('member@example.com');
  expect(await apps(memberCookie)).toEqual([]);
  const theirs = await people(memberCookie);
  expect([theirs.statusCode, theirs.json()]).toEqual([404, { error: { code: 'not_found', message: 'Not found' } }]);
  const accepted = await h.app.inject({ method: 'POST', url: '/api/auth/accept-invite', payload: { token: 'planted invitation', password } });
  expect(accepted.statusCode).toBe(200);
  const invitedCookie = String(accepted.headers['set-cookie']).split(';')[0]!;
  expect(await apps(invitedCookie)).toEqual([]);
  expect((await h.pool.query('select name from core.users where id = $1', [invited])).rows).toEqual([{ name: null }]);
  expect((await h.app.inject({ method: 'GET', url: '/api/account/members', headers: { cookie: await signIn('owner@example.com') } })).json())
    .toEqual([
      { userId: owner, email: 'owner@example.com', isOwner: true, pending: false },
      ...[[admin, 'admin@example.com'], [invited, 'invited@example.com'], [member, 'member@example.com']]
        .map(([userId, email]) => ({ userId, email, isOwner: false, pending: false })),
    ]);
});

test('012 holds a role to its own app, one place per person per app, and indexes what a role delete and a member removal read', async () => {
  const h = await makeHarness();
  const cols = await h.pool.query(`select column_name, is_nullable from information_schema.columns
    where table_schema = 'core' and table_name = 'users' and column_name = 'name'`);
  expect(cols.rows).toEqual([{ column_name: 'name', is_nullable: 'YES' }]);
  const indexes = async (table: string) => (await h.pool.query(`select indexdef from pg_indexes where schemaname = 'core' and tablename = $1`, [table]))
    .rows.map((r) => (r.indexdef as string).replace(/^.* USING btree /, '')).sort();
  expect(await indexes('roles')).toEqual(['(app_id, id)', '(app_id, lower(name))', '(id)'].sort());
  expect(await indexes('app_members')).toEqual(['(app_id, user_id)', '(role_id)', '(user_id)'].sort());
  // 013: the people of an account are found by its id.
  expect(await indexes('users')).toEqual(['(account_id)', '(email)', '(id)']);
  const o = await h.signUpVerified();
  const appId = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: o.cookie }, payload: { name: 'Shop' } })).json().id;
  const t = (await h.app.inject({ method: 'POST', url: `/api/apps/${appId}/tables`, headers: { cookie: o.cookie }, payload: { name: 'Jobs' } })).json();
  await expect(h.pool.query(`insert into core.fields (id, table_id, name, type, position) values (gen_random_uuid(), $1, 'Assigned To', 'user', 0)`,
    [t.id])).resolves.toBeDefined();
  const role = (name: string) => h.pool.query(
    `insert into core.roles (id, app_id, name, definition) values (gen_random_uuid(), $1, $2, '{"tables":{}}') returning id`, [appId, name]);
  const crew = (await role('Crew')).rows[0].id as string;
  await expect(role('CREW')).rejects.toMatchObject({ code: '23505' });
  const office = (await role('Office')).rows[0].id as string;
  expect((await h.pool.query('select version from core.roles where id = $1', [crew])).rows).toEqual([{ version: 1 }]);
  const m = await h.invitedMember(o.cookie, 'miguel@example.com');
  const give = (roleId: string) => h.pool.query('insert into core.app_members (app_id, user_id, role_id) values ($1, $2, $3)', [appId, m.userId, roleId]);
  await give(crew);
  await expect(give(office)).rejects.toMatchObject({ code: '23505' });
  // A removed member's place goes with them, and a deleted app takes its roles.
  await h.pool.query('delete from core.users where id = $1', [m.userId]);
  expect((await h.pool.query('select count(*)::int as n from core.app_members')).rows[0].n).toBe(0);
  await h.pool.query('delete from core.apps where id = $1', [appId]);
  expect((await h.pool.query('select count(*)::int as n from core.roles')).rows[0].n).toBe(0);
});

test('019 gives every account a billing row that starts a trial, and holds a paused account to a reason', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified();
  expect((await h.pool.query('select count(*)::int as n from core.billing')).rows).toEqual([{ n: 1 }]);
  await expect(h.pool.query("update core.billing set state = 'paused' where account_id = $1", [o.accountId])).rejects.toMatchObject({ code: '23514' });
  await h.pool.query("update core.billing set state = 'paused', paused_why = 'trial' where account_id = $1", [o.accountId]);
  await expect(h.pool.query('update core.billing set record_count = -1')).rejects.toMatchObject({ code: '23514' });
  await h.pool.query('delete from core.accounts where id = $1', [o.accountId]);
  expect((await h.pool.query('select count(*)::int as n from core.billing')).rows).toEqual([{ n: 0 }]);
});

test('019 starts the trial of an account made before it from that account\'s own today, and the account is counted before the server first listens', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified();
  await h.pool.query(`update core.accounts set time_zone = 'Pacific/Kiritimati' where id = $1`, [o.accountId]);
  const appId = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: o.cookie }, payload: { name: 'Shop' } })).json().id;
  const t = (await h.app.inject({ method: 'POST', url: `/api/apps/${appId}/tables`, headers: { cookie: o.cookie }, payload: { name: 'Jobs' } })).json();
  // Back to the database as it was before 019, with records an older server added.
  await h.pool.query('drop table core.billing, core.billing_notices, core.payment_events, core.standin');
  await h.pool.query(`delete from public.schema_migrations where name = '019_billing.sql'`);
  await h.pool.query(`insert into ${qualified(o.accountId, t.id)} (created_by, updated_by) select $1, $1 from generate_series(1, 4)`, [o.userId]);
  const before = new Date();
  expect(await runMigrations(h.pool)).toEqual(['019_billing.sql']);
  const row = async () => (await h.pool.query(`select plan, state, record_count::int as records, trial_ends_on::text as last, recounted_at is not null as counted
    from core.billing where account_id = $1`, [o.accountId])).rows;
  const made = await row();
  expect(made).toEqual([{ plan: 'starter', state: 'trial', records: 0, last: expect.any(String), counted: false }]);
  // The account's own today when the migration ran: one day, or either of two when its midnight fell during the run.
  expect([before, new Date()].map((at) => addDays(todayIn('Pacific/Kiritimati', at), TRIAL_DAYS))).toContain(made[0]!.last);
  expect(await recountMissing(h.pool, { warn: () => undefined })).toBe(1);
  expect((await row())[0]).toMatchObject({ records: 4, counted: true });
  expect(await recountMissing(h.pool, { warn: () => undefined })).toBe(0);
});

test('two servers starting at once apply each migration once, and neither fails', async () => {
  const { pool } = await makeHarness();
  // Back to an empty database: the harness had already run them.
  await pool.query('drop schema core cascade');
  await pool.query('drop table public.schema_migrations');
  const [a, b] = await Promise.all([runMigrations(pool), runMigrations(pool)]);
  expect([...a, ...b].sort()).toEqual((await pool.query<{ name: string }>('select name from public.schema_migrations order by name')).rows.map((r) => r.name));
  expect(a.length === 0 || b.length === 0).toBe(true);
  // While one holds the lock, another waits and does nothing until it is given back.
  const holder = await pool.connect();
  try {
    await holder.query('select pg_advisory_lock($1)', [MIGRATE_LOCK]);
    let done = false;
    const waiting = runMigrations(pool).then((applied) => { done = true; return applied; });
    await vi.waitFor(() => pool.query("select 1 from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())").then((r) => expect(r.rowCount).toBe(1)), { timeout: 10_000 });
    expect(done).toBe(false);
    await holder.query('select pg_advisory_unlock($1)', [MIGRATE_LOCK]);
    expect(await waiting).toEqual([]);
  } finally {
    holder.release();
  }
});
