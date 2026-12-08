// The count of an account's records, kept in its core.billing row by the transaction that adds or deletes them: an add
// counts its records as its transaction's last statement (`reserve`), a delete gives them back (`release`), so in any one
// snapshot the count equals the records there. `recount` counts afresh and corrects a count that drifted.
import { planOf, type PlanId } from '@shortline/shared/plans';
import type { AccessContext } from '../access/authorize.js';
import { inTransaction, type Pool, type PoolClient } from '../db.js';
import { notFound, pgCode } from '../lib/common.js';
import type { StoreLog } from '../records/store.js';
import type { Queryable } from '../schema/load.js';
import { qualified } from '../tenant/names.js';

/** Who an add is counted for: the account, and whether its refusal is worded for the owner. */
export interface Counter { accountId: string; userId: string; isOwner: boolean }

export const counterOf = (ctx: AccessContext): Counter => ({ accountId: ctx.accountId, userId: ctx.userId, isOwner: ctx.role === 'owner' });

/** The cap of a billing row: its own when it has one, else its plan's. */
export const capOf = (row: { plan: string; record_cap: number | null }): number => row.record_cap ?? planOf(row.plan as PlanId).records;

interface CountRow { plan: string; record_cap: number | null; records: string; cap_level: number; state: string }

/**
 * Counts `n` records added in `c`'s transaction, as that transaction's last statement before it commits: the account's
 * billing row is taken, and the count is raised by `n`. Task 5 makes it refuse when there is no room.
 */
export async function reserve(c: PoolClient, who: Counter, n: number): Promise<void> {
  if (!inTransaction(c)) throw new Error('records are counted inside the transaction that adds them');
  if (n === 0) return;
  const { rows } = await c.query<CountRow>(
    `select plan, record_cap, record_count::text as records, cap_level, state from core.billing where account_id = $1 for no key update`,
    [who.accountId]);
  if (!rows[0]) throw notFound();
  await c.query('update core.billing set record_count = record_count + $2, updated_at = now() where account_id = $1', [who.accountId, n]);
}

/** Gives back `n` records deleted in `c`'s transaction. The count never goes below none. */
export async function release(c: PoolClient, accountId: string, n: number): Promise<void> {
  if (n === 0) return;
  await c.query('update core.billing set record_count = greatest(record_count - $2, 0), updated_at = now() where account_id = $1', [accountId, n]);
}

/** The account's count, cap and room, read without taking anything. */
export async function roomOf(q: Queryable, accountId: string): Promise<{ records: number; cap: number; room: number }> {
  const { rows } = await q.query<{ plan: string; record_cap: number | null; records: string }>(
    'select plan, record_cap, record_count::text as records from core.billing where account_id = $1', [accountId]);
  const row = rows[0];
  if (!row) throw notFound();
  const records = Number(row.records);
  const cap = capOf(row);
  return { records, cap, room: Math.max(cap - records, 0) };
}

/**
 * Counts every record of every table of the account under one snapshot and applies the difference to the kept count.
 * A count and its records commit together, so in one snapshot the kept count equals the sum unless it has drifted; the
 * difference is then applied as a difference, which is right whatever was added or deleted meanwhile. Answers what it
 * counted and the difference it applied; null when a table went while it counted (the next recount does it), and for an
 * account with no billing row, for which nothing is written.
 */
export async function recount(pool: Pool, accountId: string, log: StoreLog, now: () => Date = () => new Date()): Promise<{ counted: number; drift: number } | null> {
  const client = await pool.connect();
  let kept: number;
  let counted = 0;
  let failed: Error | undefined;
  try {
    await client.query('begin isolation level repeatable read read only');
    try {
      const row = await client.query<{ n: string }>('select record_count::text as n from core.billing where account_id = $1', [accountId]);
      if (!row.rows[0]) {
        await client.query('rollback');
        return null;
      }
      kept = Number(row.rows[0].n);
      const tables = await client.query<{ id: string }>(
        'select t.id from core.tables t join core.apps a on a.id = t.app_id where a.account_id = $1', [accountId]);
      for (const t of tables.rows) {
        counted += Number((await client.query<{ n: string }>(`select count(*)::text as n from ${qualified(accountId, t.id)}`)).rows[0]!.n);
      }
      await client.query('commit');
    } catch (err) {
      await client.query('rollback').catch((e: unknown) => { failed = e instanceof Error ? e : new Error('the rollback failed'); });
      if (pgCode(err) === '42P01') return null;
      throw err;
    }
  } finally {
    client.release(failed);
  }
  const drift = counted - kept;
  await pool.query('update core.billing set record_count = greatest(record_count + $2, 0), recounted_at = $3 where account_id = $1',
    [accountId, drift, now()]);
  if (drift !== 0) log.warn({ pgCode: '', pgMessage: `account ${accountId}: kept ${kept}, counted ${counted}` }, 'record count corrected');
  return { counted, drift };
}

/** Recounts every account whose count was never taken, and answers how many were counted. Called once by `main.ts` after the migrations. */
export async function recountMissing(pool: Pool, log: StoreLog): Promise<number> {
  const { rows } = await pool.query<{ id: string }>('select account_id as id from core.billing where recounted_at is null order by account_id');
  let done = 0;
  for (const { id } of rows) if (await recount(pool, id, log)) done += 1;
  return done;
}
