import { trackHarnesses } from './harness.js';
import { runMigrations } from '../src/migrate.js';

const makeHarness = trackHarnesses();

test('migrations create the core tables and are safe to rerun', async () => {
  const h = await makeHarness();                       // already ran them once
  const { rows } = await h.pool.query(
    `select table_name from information_schema.tables where table_schema = 'core' order by 1`);
  expect(rows.map(r => r.table_name)).toEqual([
    'accounts', 'app_admins', 'apps', 'email_tokens', 'fields',
    'login_failures', 'sessions', 'tables', 'users']);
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
  await expect(insert('attachment')).rejects.toMatchObject({ code: '23514' });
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
