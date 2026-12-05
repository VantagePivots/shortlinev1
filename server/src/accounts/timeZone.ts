import type { Queryable } from '../schema/load.js';

const MAX_ZONE = 64;
/**
 * Names Postgres lists that the JavaScript runtime reads by different rules (old fixed-rule zones and the zone file's
 * template). An account's today is worked out on both sides, so a zone must mean the same date to each.
 */
const LEGACY_ZONES: ReadonlySet<string> = new Set(['posixrules', 'CET', 'EET', 'WET', 'MET']);

/** Whether the runtime's date formatting accepts the zone name. */
function runtimeKnows(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/**
 * The zone name when Postgres lists it and the runtime reads it the same way; 'UTC' for anything else, so a bad value
 * never fails the caller.
 */
export async function knownTimeZone(q: Queryable, raw: unknown): Promise<string> {
  if (typeof raw !== 'string' || raw.length < 1 || raw.length > MAX_ZONE || raw.includes('\0')) return 'UTC';
  if (LEGACY_ZONES.has(raw) || !runtimeKnows(raw)) return 'UTC';
  const { rowCount } = await q.query('select 1 from pg_timezone_names where name = $1', [raw]);
  return rowCount ? raw : 'UTC';
}

export async function accountTimeZone(q: Queryable, accountId: string): Promise<string> {
  const { rows } = await q.query<{ time_zone: string }>('select time_zone from core.accounts where id = $1', [accountId]);
  return rows[0]?.time_zone ?? 'UTC';
}
