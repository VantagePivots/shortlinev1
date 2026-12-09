// The count of an account's records, kept in its core.billing row by the transaction that adds or deletes them: an add
// counts its records as its transaction's last statement (`reserve`), a delete gives them back (`release`), so in any one
// snapshot the count equals the records there. `recount` counts afresh and corrects a count that drifted. An add the
// account has no room for is refused by `reserve`, which also emails the owner once at each threshold of a climb, and
// refuses an add to an account that was paused after the add's request was let in.
import { capRefusal, pausedRefusal, type PausedWhy, type Who } from '@shortline/shared/billing';
import { CAP_CLEAR, CAP_CLOSE, CAP_NEAR, capLevel, planOf, type CapLevel, type PlanId } from '@shortline/shared/plans';
import type { AccessContext } from '../access/authorize.js';
import { personNameSql } from '../accounts/people.js';
import { inTransaction, type Pool, type PoolClient } from '../db.js';
import { AppError } from '../errors.js';
import { notFound, pgCode } from '../lib/common.js';
import { capLetter } from '../mail/letters.js';
import { queueMail } from '../mail/queue.js';
import type { StoreLog } from '../records/store.js';
import type { Queryable } from '../schema/load.js';
import { qualified } from '../tenant/names.js';

/**
 * Who an add is counted for: the account, and who is adding. A refusal is worded for the owner exactly when `userId` is
 * the owner's; an automation's `userId` is its own id, so its refusals name the owner.
 */
export interface Counter { accountId: string; userId: string }

export const counterOf = (ctx: AccessContext): Counter => ({ accountId: ctx.accountId, userId: ctx.userId });

/** The largest cap an account can be given: `record_cap` is a four-byte integer. */
export const MAX_RECORD_CAP = 2_147_483_647;

/** The cap of a billing row: its own when it has one, else its plan's. */
export const capOf = (row: { plan: string; record_cap: number | null }): number => row.record_cap ?? planOf(row.plan as PlanId).records;

/** An add the account has no room for: `forbidden`, worded for whoever tried. `room` is how many records would still fit. */
export class CapReached extends AppError {
  readonly room: number;

  constructor(readonly records: number, readonly cap: number, message: string) {
    super('forbidden', message);
    this.name = 'CapReached';
    this.room = Math.max(cap - records, 0);
  }
}

/** The threshold a level of the cap is, as `core.billing.cap_level` keeps it. */
const THRESHOLD: Record<CapLevel, 0 | 80 | 95 | 100> = { ok: 0, near: 80, close: 95, full: 100 };

/**
 * Each threshold with the per cent of the cap the count must fall below before its letter is sent again, highest first.
 * The marks fall with the thresholds, so while one threshold's letter is not to be sent again, nor is any lower one's.
 */
const SENT_UNTIL_BELOW: readonly (readonly [80 | 95 | 100, number])[] = [[100, CAP_CLOSE], [95, CAP_NEAR], [80, CAP_CLEAR]];

/**
 * The highest threshold the owner has been emailed for and is not to be emailed for again yet, with `records` under
 * `cap`: `kept` or a lower one, as far as the count has fallen. A full account that makes room for one record and adds
 * one stays at 100, and is sent nothing. A level kept from a cap that has since grown falls the same way.
 */
function sentLevel(kept: number, records: number, cap: number): 0 | 80 | 95 | 100 {
  for (const [threshold, below] of SENT_UNTIL_BELOW) if (kept >= threshold && records * 100 >= cap * below) return threshold;
  return 0;
}

/** Whom a refusal of an add by `who` is for: the owner, or someone told the owner's name, read on `q`. */
export async function whoIs(q: Queryable, who: Counter): Promise<Who> {
  const { rows } = await q.query<{ id: string; name: string }>(
    `select u.id, ${personNameSql('u')} as name from core.users u where u.account_id = $1 and u.is_owner`, [who.accountId]);
  const owner = rows[0];
  return !owner || owner.id === who.userId ? { owner: true } : { owner: false, ownerName: owner.name };
}

/**
 * The address a letter's links go to: this process's `PUBLIC_URL`, given once by `buildApp`. A write path that adds
 * records has no configuration of its own (the store, the automations' worker and the import all reach `reserve`), so
 * the one address of the process is kept here.
 */
let publicUrl: string | null = null;
export function setPublicUrl(url: string | null): void { publicUrl = url === null ? null : url.replace(/\/+$/, ''); }

interface CountRow { plan: string; record_cap: number | null; records: string; cap_level: number; state: string; paused_why: PausedWhy | null }

/** The account's billing row, taken for the rest of `c`'s transaction; null when the account has none. */
async function takeRow(c: PoolClient, accountId: string): Promise<CountRow | null> {
  const { rows } = await c.query<CountRow>(
    'select plan, record_cap, record_count::text as records, cap_level, state, paused_why from core.billing where account_id = $1 for no key update', [accountId]);
  return rows[0] ?? null;
}

/**
 * Counts `n` records added in `c`'s transaction, as that transaction's last statement before it commits: the account's
 * billing row is taken, and the count is raised by `n`. When the account has no room for them it throws `CapReached` and
 * writes nothing, so the transaction rolls back. So it does when the row says the account is paused: a request reads the
 * pause as it begins, and this is where an add that began before the pause is stopped. Otherwise the highest threshold
 * the count has reached in this climb is kept with it, and on reaching a new one the owner is emailed (the letter queued
 * in the same transaction): one letter, the highest threshold's, however many were passed at once.
 */
export async function reserve(c: PoolClient, who: Counter, n: number): Promise<void> {
  if (!inTransaction(c)) throw new Error('records are counted inside the transaction that adds them');
  if (n === 0) return;
  const row = await takeRow(c, who.accountId);
  if (!row) throw notFound();
  if (row.state === 'paused') throw new AppError('forbidden', pausedRefusal(await whoIs(c, who), row.paused_why));
  const records = Number(row.records);
  const cap = capOf(row);
  const after = records + n;
  if (after > cap) throw new CapReached(records, cap, capRefusal({ records, cap, adding: n }, await whoIs(c, who)));
  // What the owner has been emailed for and is not to be again yet, under the cap as it is now: a level kept from a
  // smaller cap (before a move up a plan) has fallen with the count's share of the new one.
  const was = sentLevel(row.cap_level, records, cap);
  let level = Math.max(was, THRESHOLD[capLevel(after, cap)]);
  // A threshold is used up only by a letter that can be queued: without an owner or an address for its links it is kept
  // for the next add.
  let owner: { email: string; account: string } | undefined;
  if (level > was) {
    owner = (await c.query<{ email: string; account: string }>(
      `select u.email::text as email, a.name as account from core.users u join core.accounts a on a.id = u.account_id
        where u.account_id = $1 and u.is_owner`, [who.accountId])).rows[0];
    if (!owner || publicUrl === null) level = was;
  }
  await c.query('update core.billing set record_count = record_count + $2, cap_level = $3, updated_at = now() where account_id = $1',
    [who.accountId, n, level]);
  if (level === was || !owner || publicUrl === null) return;
  await queueMail(c, {
    kind: 'cap', accountId: who.accountId, to: owner.email,
    ...capLetter({
      publicUrl, to: owner.email, accountName: owner.account, plan: row.plan as PlanId, records: after, cap,
      level: level as 80 | 95 | 100, ownCap: cap !== planOf(row.plan as PlanId).records,
      // A plan Shortline gave, and a cap that is the account's own, are not changed by moving up a plan.
      fixed: row.state === 'comp' || row.record_cap !== null,
    }),
  });
}

/**
 * Gives back `n` records deleted in `c`'s transaction. The count never goes below none. The threshold kept with it falls
 * only as far as `sentLevel` lets it: a threshold's letter is sent again only after the count has fallen well below it
 * (below the threshold beneath it) and risen back, never for one record deleted and one added.
 */
export async function release(c: PoolClient, accountId: string, n: number): Promise<void> {
  if (n === 0) return;
  const row = await takeRow(c, accountId);
  if (!row) return;
  const level = sentLevel(row.cap_level, Math.max(Number(row.records) - n, 0), capOf(row));
  await c.query('update core.billing set record_count = greatest(record_count - $2, 0), cap_level = $3, updated_at = now() where account_id = $1',
    [accountId, n, level]);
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
        'select t.id from core.tables t join core.apps a on a.id = t.app_id where a.account_id = $1 order by t.id', [accountId]);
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
