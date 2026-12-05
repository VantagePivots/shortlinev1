import type { Queryable } from '../schema/load.js';

const MAX_ZONE = 64;

/** The zone name when Postgres knows it; 'UTC' for anything else, so a bad value never fails the caller. */
export async function knownTimeZone(q: Queryable, raw: unknown): Promise<string> {
  if (typeof raw !== 'string' || raw.length < 1 || raw.length > MAX_ZONE || raw.includes('\0')) return 'UTC';
  const { rowCount } = await q.query('select 1 from pg_timezone_names where name = $1', [raw]);
  return rowCount ? raw : 'UTC';
}

export async function accountTimeZone(q: Queryable, accountId: string): Promise<string> {
  const { rows } = await q.query<{ time_zone: string }>('select time_zone from core.accounts where id = $1', [accountId]);
  return rows[0]?.time_zone ?? 'UTC';
}
