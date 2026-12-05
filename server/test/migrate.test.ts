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
