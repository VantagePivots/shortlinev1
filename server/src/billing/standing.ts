// What a person is told about their account: its state, its count against its cap, and the days of a trial or a grace
// that are left. Every number and date is worked out here, in the account's time zone, and only drawn by the browser.
import type { Me } from '@shortline/shared';
import { type AccountBilling, type AccountState, type PausedWhy, type Standing } from '@shortline/shared/billing';
import { addDays } from '@shortline/shared/dates';
import { todayIn } from '@shortline/shared/forms';
import { capLevel, daysLeft, GRACE_DAYS, type PlanId } from '@shortline/shared/plans';
import { personNameSql } from '../accounts/people.js';
import { notFound } from '../lib/common.js';
import type { Queryable } from '../schema/load.js';
import { capOf } from './counts.js';
import { TRIAL_END_LEAD_HOURS } from './provider.js';

const MS_PER_HOUR = 3_600_000;

/** The first instant of `day` (`YYYY-MM-DD`) in `timeZone`: the first moment the zone's own date reads that day. */
function startOfDay(timeZone: string, day: string): Date {
  const middle = Date.parse(`${day}T00:00:00Z`);
  // No zone's day begins more than 14 hours before or 12 hours after the same day's start in UTC.
  let before = middle - 15 * MS_PER_HOUR;
  let after = middle + 15 * MS_PER_HOUR;
  while (after - before > 1) {
    const between = before + Math.floor((after - before) / 2);
    if (todayIn(timeZone, new Date(between)) >= day) after = between;
    else before = between;
  }
  return new Date(after);
}

/** When the first payment is taken of payment details given at some moment: see `firstPayment`. */
export interface FirstPayment {
  /** The moment the provider is asked to take it; null: at once. */
  trialEnd: Date | null;
  /** The day it is taken, in the account's time zone. */
  on: string;
  atOnce: boolean;
}

/**
 * The one rule for when the first payment is taken, if payment details are given at `at` by an account whose trial's
 * last day is `trialEndsOn`: a card given in the trial does not shorten it, so the provider is asked to take the payment
 * at the start of the day after the trial's last day, in the account's time zone. The provider carries no wait shorter
 * than `TRIAL_END_LEAD_HOURS`, and an hour more is kept for the request to reach it: nearer than that, the payment is
 * taken at once, which is today. The checkout asks the provider by this, and the account page is told by it.
 */
export function firstPayment(timeZone: string, trialEndsOn: string, at: Date): FirstPayment {
  const day = addDays(trialEndsOn, 1);
  const first = startOfDay(timeZone, day);
  if (first.getTime() - at.getTime() >= (TRIAL_END_LEAD_HOURS + 1) * MS_PER_HOUR) return { trialEnd: first, on: day, atOnce: false };
  return { trialEnd: null, on: todayIn(timeZone, at), atOnce: true };
}

interface StandingRow {
  state: AccountState; plan: string; record_cap: number | null; records: string; paused_why: PausedWhy | null;
  trial_ends_on: string | null; past_due_since: Date | null; time_zone: string; owner: string | null; admin: boolean;
}

/** What `me` is told about their account: one statement. */
export async function standingOf(q: Queryable, me: Me, now: () => Date = () => new Date()): Promise<Standing> {
  const { rows } = await q.query<StandingRow>(
    `select b.state, b.plan, b.record_cap, b.record_count::text as records, b.paused_why, b.trial_ends_on::text as trial_ends_on,
            b.past_due_since, a.time_zone,
            (select ${personNameSql('o')} from core.users o where o.account_id = a.id and o.is_owner) as owner,
            exists (select 1 from core.app_admins d join core.apps p on p.id = d.app_id
                     where d.user_id = $2 and p.account_id = a.id) as admin
       from core.accounts a join core.billing b on b.account_id = a.id where a.id = $1`,
    [me.accountId, me.userId]);
  const row = rows[0];
  if (!row) throw notFound();
  const at = now();
  const today = todayIn(row.time_zone, at);
  const records = Number(row.records);
  const cap = capOf(row);
  return {
    state: row.state,
    isOwner: me.isOwner,
    ownerName: row.owner ?? '',
    usage: me.isOwner || row.admin ? { records, cap, level: capLevel(records, cap) } : null,
    pausedWhy: me.isOwner && row.state === 'paused' ? row.paused_why : null,
    trialDaysLeft: me.isOwner && row.state === 'trial' && row.trial_ends_on ? daysLeft(row.trial_ends_on, today) : null,
    payBy: me.isOwner && row.state === 'past_due' && row.past_due_since
      ? addDays(todayIn(row.time_zone, row.past_due_since), GRACE_DAYS) : null,
  };
}

interface BillingRow {
  state: AccountState; plan: PlanId; record_cap: number | null; records: string; paused_why: PausedWhy | null; trial_ends_on: string | null;
  past_due_since: Date | null; paid_through: Date | null; trialing: boolean; ends: boolean; has_details: boolean; has_plan: boolean; waiting: boolean; time_zone: string;
}

/**
 * How long, in minutes, a checkout that was begun and not come back from counts as being paid for. Longer than the
 * provider keeps its page open (`CHECKOUT_OPEN_MINUTES`), so a claim that has lapsed is a page that can no longer be paid.
 */
export const CHECKOUT_WAIT_MINUTES = 45;
/** What an account's `checkout_id` begins with while the provider is being asked for its checkout and has not yet answered. */
export const CLAIM_MARK = 'pending:';
/** How long, in minutes, such a request is waited for: far longer than the provider is given to answer. After it the request is taken to have died. */
export const CLAIM_CALL_MINUTES = 2;

/** The account page's facts for the owner: one statement over the billing row and the account. Every date is a day in the account's time zone. */
export async function billingOf(q: Queryable, accountId: string, now: () => Date = () => new Date()): Promise<AccountBilling> {
  const at = now();
  const { rows } = await q.query<BillingRow>(
    `select b.state, b.plan, b.record_cap, b.record_count::text as records, b.paused_why, b.trial_ends_on::text as trial_ends_on,
            b.past_due_since, b.paid_through, b.trialing, b.ends, b.customer_id is not null as has_details, b.subscription_id is not null as has_plan,
            coalesce(b.checkout_id is not null and b.subscription_id is null
              and b.checkout_at > $2::timestamptz - make_interval(mins => case when starts_with(b.checkout_id, $5) then $4::int else $3::int end), false) as waiting,
            a.time_zone
       from core.billing b join core.accounts a on a.id = b.account_id where b.account_id = $1`,
    [accountId, at, CHECKOUT_WAIT_MINUTES, CLAIM_CALL_MINUTES, CLAIM_MARK]);
  const b = rows[0];
  if (!b) throw notFound();
  const records = Number(b.records);
  const cap = capOf(b);
  const dayOf = (instant: Date | null): string | null => (instant ? todayIn(b.time_zone, instant) : null);
  const active = b.state === 'active';
  const paidDay = active ? dayOf(b.paid_through) : null;
  // Only a trial with no plan at the provider has a first payment still to foretell.
  const first = b.state === 'trial' && b.trial_ends_on && !b.has_plan ? firstPayment(b.time_zone, b.trial_ends_on, at) : null;
  return {
    state: b.state,
    pausedWhy: b.state === 'paused' ? b.paused_why : null,
    plan: b.plan,
    usage: { records, cap, level: capLevel(records, cap) },
    trialDaysLeft: b.state === 'trial' && b.trial_ends_on ? daysLeft(b.trial_ends_on, todayIn(b.time_zone, at)) : null,
    startsOn: b.trialing ? paidDay : null,
    nextPaymentOn: !b.trialing && !b.ends ? paidDay : null,
    endsOn: b.ends ? (b.trialing ? (active ? b.trial_ends_on : null) : paidDay) : null,
    payBy: b.state === 'past_due' && b.past_due_since ? addDays(todayIn(b.time_zone, b.past_due_since), GRACE_DAYS) : null,
    hasPaymentDetails: b.has_details,
    waiting: b.waiting,
    firstPaymentOn: first ? first.on : null,
    firstPaymentAtOnce: first ? first.atOnce : false,
  };
}
