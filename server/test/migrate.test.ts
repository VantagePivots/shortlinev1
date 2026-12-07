import { trackHarnesses } from './harness.js';
import { runMigrations } from '../src/migrate.js';

const makeHarness = trackHarnesses();

test('migrations create the core tables and are safe to rerun', async () => {
  const h = await makeHarness();                       // already ran them once
  const { rows } = await h.pool.query(`select table_name from information_schema.tables where table_schema = 'core'`);
  expect(rows.map((r) => r.table_name as string).sort()).toEqual([
    'accounts', 'app_admins', 'app_home_reports', 'apps', 'email_tokens', 'fields', 'file_removals', 'files', 'form_fields', 'forms',
    'login_failures', 'reports', 'sessions', 'tables', 'users']);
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
