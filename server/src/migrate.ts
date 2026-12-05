import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Pool } from './db.js';
import { withTransaction } from './db.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));

/**
 * Applies every migration file in server/migrations that is not yet recorded in
 * public.schema_migrations, in name order, one transaction per file.
 * Returns the file names applied by this call.
 */
export async function runMigrations(pool: Pool): Promise<string[]> {
  await pool.query(
    `create table if not exists public.schema_migrations (
       name text primary key, applied_at timestamptz not null default now())`);

  const files = (await readdir(MIGRATIONS_DIR)).filter(f => f.endsWith('.sql')).sort();
  const applied: string[] = [];

  for (const name of files) {
    const didApply = await withTransaction(pool, async client => {
      const { rowCount } = await client.query(
        'select 1 from public.schema_migrations where name = $1', [name]);
      if (rowCount) return false;
      const sql = await readFile(`${MIGRATIONS_DIR}/${name}`, 'utf8');
      await client.query(sql);
      await client.query('insert into public.schema_migrations (name) values ($1)', [name]);
      return true;
    });
    if (didApply) applied.push(name);
  }

  return applied;
}
