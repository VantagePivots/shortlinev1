// The billing clock: what happens to an account because days pass. A trial that is ending and a payment that is still
// failing are reminded of once each; a trial or a grace that has run out, and a stopped plan whose paid time is over,
// are paused; an active account whose paid day has passed is read again from the provider; a checkout nobody came back
// from is settled once its claim has lapsed; every account's count of records is taken afresh once a day. Every day is
// a calendar day in the account's time zone (`todayIn`), so an account is never paused at an hour within its last day.
//
// Nobody is paused on this server's word alone when the provider knows more. An account that is due to be paused and
// has a plan at the provider, or a checkout it was waiting for, is asked about there first, once in a tick: paid after
// all, that is applied and it is not paused; and while the provider cannot be asked it is left as it is.
import { addDays } from '@shortline/shared/dates';
import { todayIn } from '@shortline/shared/forms';
import { daysLeft, DUE_REMINDER_DAYS, GRACE_DAYS, TRIAL_REMINDER_DAYS, type PlanId } from '@shortline/shared/plans';
import { withTransaction, type PoolClient } from '../db.js';
import { paymentLetter, trialLetter } from '../mail/letters.js';
import { ProviderDown, type ProviderSubscription } from './provider.js';
import { recount } from './counts.js';
import { applySubscription, isClaimMark, logDown, mailOwner, pause, settleWaiting, type BillingDeps } from './service.js';
import { CHECKOUT_WAIT_MINUTES } from './standing.js';

/** The key of the advisory lock a tick holds, so two server processes never both send a reminder or pause an account. */
export const BILLING_LOCK = 8_081_301;
export const TICK_EVERY_MS = 600_000;                 // ten minutes
export const RECOUNTS_PER_TICK = 25;
export interface TickResult { reminded: number; paused: number; reread: number; recounted: number; drift: number }

const DAY_MS = 86_400_000;
const KEEP_MAIL_DAYS = 30;
const KEEP_EVENT_DAYS = 90;
const KEEP_NOTICE_DAYS = 400;

interface ClockRow {
  state: string; plan: PlanId; ends: boolean; paid_through: Date | null; past_due_since: Date | null;
  trial_ends_on: string | null; subscription_id: string | null; customer_id: string | null; checkout_id: string | null; time_zone: string;
}

/**
 * What one account's part of a tick did and the state it read; whether its subscription is to be read again; and, when
 * it is due to be paused and the provider has not been asked yet, the row to ask about (`ask`), nothing having been done.
 */
interface Part { reminded: number; paused: number; state: string | null; reread: ClockRow | null; ask: ClockRow | null }

/** Writes a reminder's notice; true when it was not there already, which is when its letter is to be sent. */
async function notice(c: PoolClient, accountId: string, kind: string, key: string): Promise<boolean> {
  const done = await c.query('insert into core.billing_notices (account_id, kind, key) values ($1, $2, $3) on conflict do nothing', [accountId, kind, key]);
  return done.rowCount === 1;
}

/** One account's part, in a transaction of its own that takes the billing row first and reads its state again there. */
async function accountPart(deps: BillingDeps, accountId: string, at: Date, asked: boolean): Promise<Part> {
  const part: Part = { reminded: 0, paused: 0, state: null, reread: null, ask: null };
  await withTransaction(deps.pool, async (c) => {
    const { rows } = await c.query<ClockRow>(
      `select b.state, b.plan, b.ends, b.paid_through, b.past_due_since, b.trial_ends_on::text as trial_ends_on, b.subscription_id, b.customer_id, b.checkout_id, a.time_zone
         from core.billing b join core.accounts a on a.id = b.account_id where b.account_id = $1 for no key update of b`, [accountId]);
    const row = rows[0];
    if (!row) return;
    part.state = row.state;
    /** Pauses the account, which the row just read says is due; or, when the provider knows something of it and has not been asked in this tick, leaves it to be asked about first. */
    const pauseFor = async (why: 'trial' | 'unpaid' | 'ended'): Promise<void> => {
      if (!asked && (row.subscription_id !== null || (row.checkout_id !== null && !isClaimMark(row.checkout_id)))) {
        part.ask = row;
        return;
      }
      await pause(c, deps.publicUrl, accountId, why, at);
      part.paused += 1;
    };
    const today = todayIn(row.time_zone, at);
    if (row.state === 'trial' && row.trial_ends_on) {
      const last = row.trial_ends_on;
      if (today > last) {
        await pauseFor('trial');
        return;
      }
      const left = daysLeft(last, today);
      const d = [...TRIAL_REMINDER_DAYS].sort((x, y) => x - y).find((n) => left <= n);
      // A reminder that is late is sent as what is true now: on the last day itself it says `today`.
      if (d !== undefined && await notice(c, accountId, `trial${d}`, last)) {
        await mailOwner(c, accountId, 'trial', (o) => trialLetter({
          publicUrl: deps.publicUrl, to: o.to, accountName: o.accountName, endsOn: last, days: left === 0 ? 0 : (d as 7 | 1),
        }));
        part.reminded += 1;
      }
    } else if (row.state === 'past_due' && row.past_due_since) {
      const failedOn = todayIn(row.time_zone, row.past_due_since);
      const payBy = addDays(failedOn, GRACE_DAYS);
      if (today > payBy) {
        await pauseFor('unpaid');
        return;
      }
      // Whole calendar days since the failure.
      const days = daysLeft(today, failedOn);
      const r = Math.max(-1, ...DUE_REMINDER_DAYS.filter((n) => days >= n));
      if (r >= 0 && await notice(c, accountId, `due${r}`, row.past_due_since.toISOString())) {
        await mailOwner(c, accountId, 'payment', (o) => paymentLetter({
          publicUrl: deps.publicUrl, to: o.to, accountName: o.accountName, plan: row.plan, payBy, when: r < 13 ? 'day7' : days > 13 ? 'last' : 'day13',
        }));
        part.reminded += 1;
      }
    } else if (row.state === 'active' && row.paid_through) {
      if (row.ends && row.paid_through.getTime() <= at.getTime()) {
        await pauseFor('ended');
      } else if (!row.ends && row.subscription_id !== null && row.paid_through.getTime() < at.getTime() - DAY_MS) {
        part.reread = row;
      }
    }
  });
  return part;
}

/**
 * Asks the provider about an account and applies what it says: its subscription read again (one that is gone is applied
 * as ended), or, with none, the checkout it was waiting for settled. False when the provider could not be reached, which
 * is logged.
 */
async function readAgain(deps: BillingDeps, accountId: string, row: ClockRow): Promise<boolean> {
  const id = row.subscription_id;
  try {
    if (id === null) {
      await settleWaiting(deps, accountId);
      return true;
    }
    const sub: ProviderSubscription = (await deps.provider.subscription(id))
      ?? { id, customerId: row.customer_id ?? '', status: 'ended', plan: null, periodEnd: null, ends: true, trialing: false };
    await applySubscription(deps, accountId, sub);
    return true;
  } catch (err) {
    if (!(err instanceof ProviderDown)) throw err;
    logDown(deps, err);
    return false;
  }
}

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * One tick. For every account, or for the one named: reminds a trial that is ending and a payment that is still failing,
 * pauses what has run out (asking the provider first), reads again from the provider an active account whose paid day
 * has passed, settles a checkout whose claim has lapsed, and recounts the accounts not counted for a day. Answers what
 * it did, or null when another process holds the lock. A tick for one named account takes no lock (tests and the dev
 * route) and removes nothing that is old.
 */
export async function billingTick(deps: BillingDeps, opts: { accountId?: string } = {}): Promise<TickResult | null> {
  if (opts.accountId !== undefined) return work(deps, opts.accountId);
  const lock = await deps.pool.connect();
  let broken: Error | undefined;
  try {
    const got = await lock.query<{ got: boolean }>('select pg_try_advisory_lock($1) as got', [BILLING_LOCK]);
    if (!got.rows[0]!.got) return null;
    try {
      return await work(deps, undefined);
    } finally {
      // A connection whose lock could not be let go is closed, which lets it go.
      await lock.query('select pg_advisory_unlock($1)', [BILLING_LOCK]).catch((e: unknown) => { broken = e instanceof Error ? e : new Error('the unlock failed'); });
    }
  } finally {
    lock.release(broken);
  }
}

async function work(deps: BillingDeps, only: string | undefined): Promise<TickResult> {
  const at = deps.now ? deps.now() : new Date();
  const result: TickResult = { reminded: 0, paused: 0, reread: 0, recounted: 0, drift: 0 };
  const { rows: due } = await deps.pool.query<{ id: string; lapsed: boolean }>(
    `select account_id as id, coalesce(checkout_id is not null and checkout_at <= $1::timestamptz - make_interval(mins => $3), false) as lapsed
       from core.billing
      where (state in ('trial', 'past_due') or (state = 'active' and paid_through <= $1)
             or (checkout_id is not null and checkout_at <= $1::timestamptz - make_interval(mins => $3)))
        and ($2::uuid is null or account_id = $2)
      order by account_id`, [at, only ?? null, CHECKOUT_WAIT_MINUTES]);
  for (const { id, lapsed } of due) {
    try {
      // A checkout nobody came back from: paid after all, it is applied; otherwise its claim is given back. While the
      // provider cannot be asked the claim waits, and the rest of the account's part goes on.
      if (lapsed) {
        try {
          if (await settleWaiting(deps, id)) result.reread += 1;
        } catch (err) {
          if (!(err instanceof ProviderDown)) throw err;
          logDown(deps, err);
        }
      }
      let part = await accountPart(deps, id, at, false);
      if (part.ask) {
        const was = part.ask.state;
        if (!(await readAgain(deps, id, part.ask))) {
          deps.log.error({ accountId: id }, 'an account that was to be paused was left as it is: the payment provider could not be asked first');
          continue;
        }
        part = await accountPart(deps, id, at, true);
        // What the provider said may itself have paused it (a plan that had ended there).
        if (part.paused === 0 && part.state === 'paused' && was !== 'paused') part.paused = 1;
      }
      result.reminded += part.reminded;
      result.paused += part.paused;
      if (part.reread && await readAgain(deps, id, part.reread)) result.reread += 1;
    } catch (err) {
      deps.log.error({ accountId: id, message: reason(err) }, 'the billing clock could not see to an account');
    }
  }
  deps.mail.nudge();

  const { rows: toCount } = await deps.pool.query<{ id: string }>(
    `select account_id as id from core.billing
      where (recounted_at is null or recounted_at < $1::timestamptz - interval '1 day') and ($3::uuid is null or account_id = $3)
      order by recounted_at nulls first, account_id limit $2`, [at, RECOUNTS_PER_TICK, only ?? null]);
  for (const { id } of toCount) {
    try {
      const counted = await recount(deps.pool, id, deps.log, () => at);
      if (counted) {
        result.recounted += 1;
        result.drift += Math.abs(counted.drift);
      }
    } catch (err) {
      // A recount that lost a race (a deadlock with a delete, a lock held too long) leaves its account for the next tick.
      deps.log.warn({ pgCode: '', pgMessage: `account ${id}: ${reason(err)}` }, 'the nightly recount of an account was skipped');
    }
  }

  if (only === undefined) {
    await deps.pool.query("delete from core.mail where status = 'sent' and sent_at < $1::timestamptz - make_interval(days => $2)", [at, KEEP_MAIL_DAYS]);
    await deps.pool.query('delete from core.payment_events where applied_at < $1::timestamptz - make_interval(days => $2)', [at, KEEP_EVENT_DAYS]);
    await deps.pool.query('delete from core.billing_notices where sent_at < $1::timestamptz - make_interval(days => $2)', [at, KEEP_NOTICE_DAYS]);
  }
  return result;
}
