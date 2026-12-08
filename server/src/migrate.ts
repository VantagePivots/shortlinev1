import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Pool } from './db.js';
import { transactionOn } from './db.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));

/** The key of the advisory lock held while migrations are applied, so two servers starting at once apply each file once. */
export const MIGRATE_LOCK = 7_071_101;

/**
 * Applies every migration file in server/migrations that is not yet recorded in
 * public.schema_migrations, in name order, one transaction per file. One connection is
 * held for the whole run, under an advisory lock: a second server starting meanwhile
 * waits at the lock and then finds every file applied.
 * Returns the file names applied by this call.
 */
export async function runMigrations(pool: Pool): Promise<string[]> {
  const client = await pool.connect();
  let release: Error | undefined;
  try {
    await client.query('select pg_advisory_lock($1)', [MIGRATE_LOCK]);
    try {
      await client.query(
        `create table if not exists public.schema_migrations (
           name text primary key, applied_at timestamptz not null default now())`);

      const files = (await readdir(MIGRATIONS_DIR)).filter(f => f.endsWith('.sql')).sort();
      const applied: string[] = [];

      for (const name of files) {
        const didApply = await transactionOn(client, async tx => {
          const { rowCount } = await tx.query(
            'select 1 from public.schema_migrations where name = $1', [name]);
          if (rowCount) return false;
          const sql = await readFile(`${MIGRATIONS_DIR}/${name}`, 'utf8');
          await tx.query(sql);
          await tx.query('insert into public.schema_migrations (name) values ($1)', [name]);
          return true;
        });
        if (didApply) applied.push(name);
      }

      return applied;
    } finally {
      // A lock that cannot be given back goes with its connection, which is closed instead of reused.
      await client.query('select pg_advisory_unlock($1)', [MIGRATE_LOCK]).catch((err: unknown) => {
        release = err instanceof Error ? err : new Error('the lock was not released');
      });
    }
  } finally {
    client.release(release);
  }
}
