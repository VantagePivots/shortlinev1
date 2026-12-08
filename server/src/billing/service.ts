// The billing service: how an account's plan is paid for and what the payment provider's word does to the account. A
// person adds payment details on the provider's own page and comes back; the provider tells what happened, and each
// thing told is stored once and applied by asking the provider how that subscription is now. `applySubscription`,
// `setComp` and `setPaused` here, and the clock (clock.ts), are the only writers of an account's state.
import type { Me } from '@shortline/shared';
import { BILLING_MESSAGES, ownerOnly, pausedRefusal, type AccountBilling, type AccountState, type Leave, type PausedWhy } from '@shortline/shared/billing';
import { addDays } from '@shortline/shared/dates';
import { todayIn } from '@shortline/shared/forms';
import { GRACE_DAYS, isPlanId, TRIAL_PLAN, type PlanId } from '@shortline/shared/plans';
import { personNameSql } from '../accounts/people.js';
import { withTransaction, type Pool, type PoolClient } from '../db.js';
import { AppError } from '../errors.js';
import { notFound } from '../lib/common.js';
import { paymentLetter, pausedLetter } from '../mail/letters.js';
import { queueMail } from '../mail/queue.js';
import type { StoreLog } from '../records/store.js';
import type { Queryable } from '../schema/load.js';
import {
  CHECKOUT_MARK, ProviderDown, TRIAL_END_LEAD_HOURS,
  type PaymentProvider, type ProviderSubscription,
} from './provider.js';
import { billingOf, CHECKOUT_WAIT_HOURS } from './standing.js';

export interface BillingLog extends StoreLog { error(details: object, message: string): void }

/** `now` is the service's clock: the real clock when not given. */
export interface BillingDeps { pool: Pool; provider: PaymentProvider; publicUrl: string; log: BillingLog; mail: { nudge(): void }; now?: () => Date }

/** How long an event that names a subscription no account has is waited for, before it is given up. */
const GIVE_UP_HOURS = 24;
const MAX_CHECKOUT_ID = 200;
const EVENTS_PER_PASS = 100;
const MS_PER_HOUR = 3_600_000;
/** Held as an account's `checkout_id` while the provider is being asked for a checkout, so a second request sees it is taken. */
const CLAIM = 'pending';
/** The `core.billing_notices` kind that remembers a plan Shortline gave was paused: its plan and cap stay in the row, and a restore gives it back. */
const WAS_COMP = 'was_comp';

const clockOf = (deps: BillingDeps): Date => (deps.now ? deps.now() : new Date());
const conflict = (message: string) => new AppError('conflict', message);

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

/** What the provider's page needs from a billing row. */
interface BillingRow {
  state: AccountState; plan: PlanId; paused_why: PausedWhy | null; paid_through: Date | null; ends: boolean; trialing: boolean;
  past_due_since: Date | null; customer_id: string | null; subscription_id: string | null; checkout_id: string | null; checkout_at: Date | null;
  trial_ends_on: string | null; time_zone: string;
}
const ROW_COLUMNS = `b.state, b.plan, b.paused_why, b.paid_through, b.ends, b.trialing, b.past_due_since, b.customer_id, b.subscription_id,
  b.checkout_id, b.checkout_at, b.trial_ends_on::text as trial_ends_on, a.time_zone`;

/** The account's billing row, read without taking it. */
async function readRow(q: Queryable, accountId: string): Promise<BillingRow> {
  const { rows } = await q.query<BillingRow>(
    `select ${ROW_COLUMNS} from core.billing b join core.accounts a on a.id = b.account_id where b.account_id = $1`, [accountId]);
  if (!rows[0]) throw notFound();
  return rows[0];
}

/** The account's billing row, taken for the rest of `c`'s transaction: nothing is taken after it but a mail's row. */
async function takeRow(c: PoolClient, accountId: string): Promise<BillingRow> {
  const { rows } = await c.query<BillingRow>(
    `select ${ROW_COLUMNS} from core.billing b join core.accounts a on a.id = b.account_id where b.account_id = $1 for no key update of b`, [accountId]);
  if (!rows[0]) throw notFound();
  return rows[0];
}

/** Only the account's owner may do what a route of this file does: `forbidden`, naming the owner. */
export async function requireOwner(q: Queryable, me: Me): Promise<void> {
  if (me.isOwner) return;
  const { rows } = await q.query<{ name: string }>(`select ${personNameSql('o')} as name from core.users o where o.account_id = $1 and o.is_owner`, [me.accountId]);
  throw new AppError('forbidden', ownerOnly(rows[0]?.name ?? ''));
}

/** A call to the provider: one that could not be reached is `busy`, its own words logged (the provider's name and the error's message) and never shown. */
async function viaProvider<T>(deps: BillingDeps, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (!(err instanceof ProviderDown)) throw err;
    logDown(deps, err);
    throw new AppError('busy', BILLING_MESSAGES.providerDown);
  }
}

export const logDown = (deps: BillingDeps, err: ProviderDown): void =>
  deps.log.error({ provider: deps.provider.name, message: err.message }, 'the payment provider could not be reached');

/** Mail to the account's owner, queued in `c`'s transaction. */
export async function mailOwner(c: PoolClient, accountId: string, kind: 'payment' | 'paused' | 'trial', letter: (a: { to: string; accountName: string }) => { subject: string; text: string }): Promise<void> {
  const { rows } = await c.query<{ email: string; account: string }>(
    `select u.email::text as email, a.name as account from core.users u join core.accounts a on a.id = u.account_id where u.account_id = $1 and u.is_owner`, [accountId]);
  const owner = rows[0];
  if (!owner) return;
  await queueMail(c, { kind, accountId, to: owner.email, ...letter({ to: owner.email, accountName: owner.account }) });
}

/** The plan a body names, or the field message. */
function planOfBody(raw: unknown): PlanId {
  const plan = typeof raw === 'object' && raw !== null ? (raw as { plan?: unknown }).plan : undefined;
  if (!isPlanId(plan)) throw new AppError('invalid', 'Some fields need attention', { plan: BILLING_MESSAGES.plan });
  return plan;
}

/** The checkout a body names, or the field message. */
function checkoutOfBody(raw: unknown): string {
  const id = typeof raw === 'object' && raw !== null ? (raw as { checkout?: unknown }).checkout : undefined;
  if (typeof id !== 'string' || id.length < 1 || id.length > MAX_CHECKOUT_ID) throw new AppError('invalid', 'Some fields need attention', { checkout: BILLING_MESSAGES.back });
  return id;
}

/**
 * Starts the adding of payment details for the plan chosen: where the browser goes. The owner only; not while a plan is
 * being paid for. A card given in the trial does not shorten it: the provider is asked to take the first payment at the
 * start of the day after the trial's last day, in the account's time zone, unless that is too near for it to take.
 */
export async function startCheckout(deps: BillingDeps, me: Me, raw: unknown): Promise<Leave> {
  await requireOwner(deps.pool, me);
  const plan = planOfBody(raw);
  const row = await readRow(deps.pool, me.accountId);
  refuseCheckout(row);
  const at = clockOf(deps);
  // The account's row is claimed for this checkout in one statement before the provider is asked, so two begun at once
  // make one session. Nothing is held while the provider answers; a claim the provider could not honour is given back.
  const claimed = await deps.pool.query<{ checkout_id: string | null; checkout_at: Date | null }>(
    `with old as (select checkout_id, checkout_at from core.billing where account_id = $1 for update)
     update core.billing b set checkout_id = $4, checkout_at = $2, updated_at = $2 from old
      where b.account_id = $1 and b.subscription_id is null and b.state <> 'comp' and not (b.state = 'paused' and b.paused_why = 'operator')
        and (old.checkout_id is null or old.checkout_at <= $2::timestamptz - make_interval(hours => $3))
      returning old.checkout_id, old.checkout_at`,
    [me.accountId, at, CHECKOUT_WAIT_HOURS, CLAIM]);
  if (!claimed.rows[0]) {
    // Another request took the claim or changed the account since it was read: say which.
    refuseCheckout(await readRow(deps.pool, me.accountId));
    throw conflict(BILLING_MESSAGES.notYet);
  }
  const previous = claimed.rows[0];
  let trialEnd: Date | null = null;
  if (row.state === 'trial' && row.trial_ends_on) {
    const first = startOfDay(row.time_zone, addDays(row.trial_ends_on, 1));
    if (first.getTime() - at.getTime() >= (TRIAL_END_LEAD_HOURS + 1) * MS_PER_HOUR) trialEnd = first;
  }
  let made: { id: string; url: string };
  try {
    made = await viaProvider(deps, () => deps.provider.startCheckout({
      accountId: me.accountId, plan, email: me.email, customerId: row.customer_id, trialEnd,
      successUrl: `${deps.publicUrl}/account?checkout=${CHECKOUT_MARK}`, cancelUrl: `${deps.publicUrl}/account?left=1`,
    }));
  } catch (err) {
    await deps.pool.query('update core.billing set checkout_id = $2, checkout_at = $3 where account_id = $1 and checkout_id = $4',
      [me.accountId, previous.checkout_id, previous.checkout_at, CLAIM]);
    throw err;
  }
  await deps.pool.query('update core.billing set checkout_id = $2 where account_id = $1 and checkout_id = $3', [me.accountId, made.id, CLAIM]);
  return { url: made.url };
}

/** What stops a checkout whatever the clock says: a plan Shortline gave, a plan already paid for, and an account Shortline paused. */
function refuseCheckout(row: BillingRow): void {
  if (row.state === 'comp') throw conflict(BILLING_MESSAGES.comp);
  if (row.subscription_id !== null) throw conflict(BILLING_MESSAGES.usePortal);
  if (row.state === 'paused' && row.paused_why === 'operator') throw new AppError('forbidden', pausedRefusal({ owner: true }, 'operator'));
}

/** The provider's own page for this account. The owner only; the provider must know the account. */
export async function openPortal(deps: BillingDeps, me: Me): Promise<Leave> {
  await requireOwner(deps.pool, me);
  const row = await readRow(deps.pool, me.accountId);
  if (row.customer_id === null) throw conflict(BILLING_MESSAGES.noDetails);
  const customerId = row.customer_id;
  return viaProvider(deps, () => deps.provider.openPortal({ customerId, returnUrl: `${deps.publicUrl}/account` }));
}

/** A person is back from the provider's page: asks the provider about that checkout and applies what it says. Never trusts the address. */
export async function confirmCheckout(deps: BillingDeps, me: Me, raw: unknown): Promise<AccountBilling> {
  await requireOwner(deps.pool, me);
  const id = checkoutOfBody(raw);
  const checkout = await viaProvider(deps, () => deps.provider.checkout(id));
  if (!checkout || checkout.accountId !== me.accountId) throw notFound();
  if (checkout.paid && checkout.subscriptionId !== null) {
    const subscriptionId = checkout.subscriptionId;
    const sub = await viaProvider(deps, () => deps.provider.subscription(subscriptionId));
    if (sub) await applySubscription(deps, me.accountId, sub);
  }
  return billingOf(deps.pool, me.accountId, () => clockOf(deps));
}

/** Stores a delivery of the provider's by its id, once. Throws `BadDelivery` for one that is not the provider's. */
export async function receiveEvent(deps: BillingDeps, raw: Buffer, signature: string | undefined): Promise<void> {
  const at = clockOf(deps);
  const e = deps.provider.readEvent(raw, signature, at);
  await deps.pool.query(
    'insert into core.payment_events (id, type, subscription_id, checkout_id, received_at) values ($1, $2, $3, $4, $5) on conflict (id) do nothing',
    [e.id, e.type, e.subscriptionId, e.checkoutId, at]);
}

interface StoredEvent { id: string; type: string; subscription_id: string | null; checkout_id: string | null; received_at: Date }

/** What became of one event: done with a note, or left for a later pass. */
interface Outcome { done: boolean; note: string | null }

/** Applies one event by reading what is true now from the provider. Throws what the provider or the database throws; the pass decides what that means. */
async function applyEvent(deps: BillingDeps, e: StoredEvent): Promise<Outcome> {
  const { provider } = deps;
  if (e.checkout_id !== null) {
    const checkout = await provider.checkout(e.checkout_id);
    if (!checkout || checkout.accountId === null) return { done: true, note: 'no account' };
    if (!(checkout.paid && checkout.subscriptionId !== null)) {
      if (e.type === 'checkout.session.async_payment_failed') deps.log.error({ eventId: e.id, type: e.type }, 'a payment given at checkout failed');
      return { done: true, note: 'not paid yet' };
    }
    const sub = await provider.subscription(checkout.subscriptionId);
    if (!sub) return { done: true, note: 'gone' };
    await applySubscription(deps, checkout.accountId, sub);
    return { done: true, note: null };
  }
  if (e.subscription_id !== null) {
    const sub = await provider.subscription(e.subscription_id);
    if (!sub) return { done: true, note: 'gone' };
    const { rows } = await deps.pool.query<{ account_id: string }>(
      'select account_id from core.billing where subscription_id = $1 or customer_id = $2 order by (subscription_id = $1) desc limit 1', [sub.id, sub.customerId]);
    if (rows[0]) {
      await applySubscription(deps, rows[0].account_id, sub);
      return { done: true, note: null };
    }
    // The checkout's own event, which says whose it is, may not have been applied yet.
    if (clockOf(deps).getTime() - e.received_at.getTime() > GIVE_UP_HOURS * MS_PER_HOUR) {
      deps.log.error({ eventId: e.id, type: e.type }, 'a delivery from the payment provider found no account and was given up');
      return { done: true, note: 'given up' };
    }
    return { done: false, note: 'waiting for its account' };
  }
  return { done: true, note: 'nothing to apply' };
}

/**
 * Applies every stored event not yet applied, oldest first, each by reading its subscription again from the provider.
 * Answers how many it applied. An event that cannot be applied (the provider cannot be reached or cannot answer for it)
 * is logged and left, and the rest go on; one still unapplied 24 hours after it was received is given up.
 */
export async function applyEvents(deps: BillingDeps): Promise<number> {
  const { rows } = await deps.pool.query<StoredEvent>(
    `select id, type, subscription_id, checkout_id, received_at from core.payment_events where applied_at is null
      order by received_at, id limit ${EVENTS_PER_PASS}`);
  let applied = 0;
  for (const e of rows) {
    let outcome: Outcome;
    try {
      outcome = await applyEvent(deps, e);
    } catch (err) {
      // An account that went is nothing to apply it to.
      if (err instanceof AppError && err.code === 'not_found') {
        outcome = { done: true, note: 'no account' };
      } else {
        // Whatever the cause, the event does not hold the others; one that is still unapplied a day after it came is given up.
        if (err instanceof ProviderDown) logDown(deps, err);
        else deps.log.error({ eventId: e.id, type: e.type, message: err instanceof Error ? err.message : String(err) }, 'a delivery from the payment provider could not be applied');
        if (clockOf(deps).getTime() - e.received_at.getTime() <= GIVE_UP_HOURS * MS_PER_HOUR) continue;
        deps.log.error({ eventId: e.id, type: e.type }, 'a delivery from the payment provider could not be applied and was given up');
        outcome = { done: true, note: 'given up' };
      }
    }
    if (outcome.done) {
      await deps.pool.query('update core.payment_events set applied_at = $2, note = $3 where id = $1', [e.id, clockOf(deps), outcome.note]);
      applied += 1;
    } else {
      await deps.pool.query('update core.payment_events set note = $2 where id = $1', [e.id, outcome.note]);
    }
  }
  return applied;
}

/**
 * The one place a subscription's condition becomes an account's state. Answers the state the account is left in. A
 * subscription that is not the account's present one is applied only when it is active: an old subscription ending never
 * undoes a new one.
 */
export async function applySubscription(deps: BillingDeps, accountId: string, sub: ProviderSubscription): Promise<AccountState> {
  const state = await withTransaction(deps.pool, async (c) => applyTo(deps, c, accountId, await takeRow(c, accountId), sub));
  // Any letter is in the queue now that the transaction has ended.
  deps.mail.nudge();
  return state;
}

/** `applySubscription` in `c`'s transaction, which holds `row`'s billing row. */
async function applyTo(deps: BillingDeps, c: PoolClient, accountId: string, row: BillingRow, sub: ProviderSubscription): Promise<AccountState> {
  const at = clockOf(deps);
  const present = row.subscription_id === sub.id;
  if (row.subscription_id !== null && !present && sub.status !== 'active') return row.state;
  switch (sub.status) {
    case 'pending':
      return row.state;
    case 'active': {
      if (row.state === 'comp') {
        await c.query('update core.billing set customer_id = $2, subscription_id = $3, checkout_id = null, updated_at = $4 where account_id = $1', [accountId, sub.customerId, sub.id, at]);
        return 'comp';
      }
      let plan = row.plan;
      if (sub.plan !== null && isPlanId(sub.plan)) plan = sub.plan;
      else deps.log.error({ subscriptionId: sub.id }, 'a subscription has a price that is no plan of ours');
      if (row.subscription_id !== null && !present) {
        deps.log.error({ oldSubscriptionId: row.subscription_id, subscriptionId: sub.id }, 'one active subscription replaced another; the old one may still be billing');
      }
      // What Shortline paused is lifted by Shortline, not by a payment: the plan and the dates are kept, the pause is not.
      const held = row.state === 'paused' && row.paused_why === 'operator';
      await c.query(
        `update core.billing set state = $2, paused_why = $3, plan = $4, paid_through = $5, ends = $6, trialing = $7, past_due_since = null,
                customer_id = $8, subscription_id = $9, checkout_id = null, updated_at = $10 where account_id = $1`,
        [accountId, held ? 'paused' : 'active', held ? 'operator' : null, plan, sub.periodEnd, sub.ends, sub.trialing, sub.customerId, sub.id, at]);
      return held ? 'paused' : 'active';
    }
    case 'past_due': {
      if (row.state !== 'active') return row.state;
      await c.query("update core.billing set state = 'past_due', past_due_since = $2, updated_at = $2 where account_id = $1", [accountId, at]);
      const payBy = addDays(todayIn(row.time_zone, at), GRACE_DAYS);
      await mailOwner(c, accountId, 'payment', (o) => paymentLetter({ publicUrl: deps.publicUrl, to: o.to, accountName: o.accountName, plan: row.plan, payBy, when: 'now' }));
      return 'past_due';
    }
    case 'ended': {
      await c.query('update core.billing set subscription_id = null, ends = true, updated_at = $2 where account_id = $1', [accountId, at]);
      // Time already paid for runs out in its own time (the clock pauses the account then); a grace already running runs on.
      if (row.state !== 'active') return row.state;
      if (row.paid_through !== null && row.paid_through.getTime() > at.getTime()) return 'active';
      await pause(c, deps.publicUrl, accountId, 'ended', at);
      return 'paused';
    }
  }
}

/** Pauses the account and tells its owner. */
async function pause(c: PoolClient, publicUrl: string, accountId: string, why: PausedWhy, at: Date): Promise<void> {
  await c.query("update core.billing set state = 'paused', paused_why = $2, updated_at = $3 where account_id = $1", [accountId, why, at]);
  await mailOwner(c, accountId, 'paused', (o) => pausedLetter({ publicUrl, to: o.to, accountName: o.accountName, why }));
}

/**
 * The operator gives the account a plan with nothing to pay (`cap`: a cap of its own, or null for the plan's), or takes
 * that away (`plan` null: the account is a trial that has ended, until it pays; one with a subscription has it read and
 * applied instead).
 */
export async function setComp(deps: BillingDeps, accountId: string, plan: PlanId | null, cap: number | null = null): Promise<void> {
  const at = clockOf(deps);
  if (plan !== null) {
    await withTransaction(deps.pool, async (c) => {
      await takeRow(c, accountId);
      await c.query('delete from core.billing_notices where account_id = $1 and kind = $2', [accountId, WAS_COMP]);
      await c.query("update core.billing set state = 'comp', plan = $2, record_cap = $3, paused_why = null, past_due_since = null, updated_at = $4 where account_id = $1", [accountId, plan, cap, at]);
    });
    return;
  }
  const before = await readRow(deps.pool, accountId);
  if (before.state !== 'comp' && before.state !== 'paused') return;
  const subscriptionId = before.subscription_id;
  const sub = subscriptionId === null ? null : await viaProvider(deps, () => deps.provider.subscription(subscriptionId));
  await withTransaction(deps.pool, async (c) => {
    const row = await takeRow(c, accountId);
    const remembered = await c.query('delete from core.billing_notices where account_id = $1 and kind = $2', [accountId, WAS_COMP]);
    if (row.state === 'paused' && remembered.rowCount) {
      // Given, then paused: taking the plan away leaves it paused, with no plan of its own.
      await c.query('update core.billing set plan = $2, record_cap = null, updated_at = $3 where account_id = $1', [accountId, TRIAL_PLAN, at]);
      return;
    }
    if (row.state !== 'comp') return;
    if (!sub) {
      await c.query("update core.billing set state = 'paused', paused_why = 'trial', plan = $2, record_cap = null, updated_at = $3 where account_id = $1", [accountId, TRIAL_PLAN, at]);
      return;
    }
    await c.query("update core.billing set state = 'active', plan = $2, record_cap = null, updated_at = $3 where account_id = $1", [accountId, TRIAL_PLAN, at]);
    await applyTo(deps, c, accountId, { ...row, state: 'active', plan: TRIAL_PLAN }, sub);
  });
}

/**
 * The operator pauses an account, or restores one that was paused: a plan Shortline gave comes back as it was; otherwise
 * the state its dates and its provider give it: with a subscription, what the provider says of it; without, a trial while its last day is not past, else paused for its trial.
 */
export async function setPaused(deps: BillingDeps, accountId: string, paused: boolean): Promise<void> {
  const at = clockOf(deps);
  if (paused) {
    await withTransaction(deps.pool, async (c) => {
      const row = await takeRow(c, accountId);
      if (row.state === 'paused' && row.paused_why === 'operator') return;
      if (row.state === 'comp') {
        await c.query("insert into core.billing_notices (account_id, kind, key) values ($1, $2, '1') on conflict do nothing", [accountId, WAS_COMP]);
      }
      await pause(c, deps.publicUrl, accountId, 'operator', at);
    });
    deps.mail.nudge();
    return;
  }
  const before = await readRow(deps.pool, accountId);
  if (before.state !== 'paused') return;
  const subscriptionId = before.subscription_id;
  const sub = subscriptionId === null ? null : await viaProvider(deps, () => deps.provider.subscription(subscriptionId));
  await withTransaction(deps.pool, async (c) => {
    const row = await takeRow(c, accountId);
    if (row.state !== 'paused') return;
    const gone = await c.query('delete from core.billing_notices where account_id = $1 and kind = $2', [accountId, WAS_COMP]);
    if (gone.rowCount) {
      await c.query("update core.billing set state = 'comp', paused_why = null, updated_at = $2 where account_id = $1", [accountId, at]);
      return;
    }
    if (sub) {
      await c.query("update core.billing set state = 'active', paused_why = null, updated_at = $2 where account_id = $1", [accountId, at]);
      await applyTo(deps, c, accountId, { ...row, state: 'active', paused_why: null }, sub);
      return;
    }
    const trialRuns = row.trial_ends_on !== null && todayIn(row.time_zone, at) <= row.trial_ends_on;
    await c.query('update core.billing set state = $2, paused_why = $3, updated_at = $4 where account_id = $1',
      [accountId, trialRuns ? 'trial' : 'paused', trialRuns ? null : 'trial', at]);
  });
}
