// The billing service: how an account's plan is paid for and what the payment provider's word does to the account. A
// person adds payment details on the provider's own page and comes back; the provider tells what happened, and each
// thing told is stored once and applied by asking the provider how that subscription is now. `applySubscription`,
// `setComp` and `setPaused` here, and the clock (clock.ts), are the only writers of an account's state.
//
// One checkout at a time. An account's row holds its claim: `checkout_id` is a marker of its own while the provider is
// being asked for a checkout, then the provider's id of it, with `checkout_at` the moment it was begun. The provider is
// told to close the page CHECKOUT_OPEN_MINUTES after that moment, and the claim counts for CHECKOUT_WAIT_MINUTES, which
// is longer. A claim is never written over: it is settled (`settle`), which asks the provider about its checkout. Paid,
// it is applied. Still open, it is ended at the provider, so it can never be paid. Only then is the claim given back,
// and only an account with no claim can begin another checkout. So at no moment can two of an account's pages be paid.
import { createHash, randomUUID } from 'node:crypto';
import type { Me } from '@shortline/shared';
import { BILLING_MESSAGES, ownerOnly, pausedRefusal, stateWords, type AccountBilling, type AccountState, type Leave, type PausedWhy } from '@shortline/shared/billing';
import { addDays } from '@shortline/shared/dates';
import { todayIn } from '@shortline/shared/forms';
import { GRACE_DAYS, isPlanId, TRIAL_PLAN, type PlanId } from '@shortline/shared/plans';
import { personNameSql } from '../accounts/people.js';
import { withTransaction, type Pool, type PoolClient } from '../db.js';
import { THROTTLES, throttle } from '../auth/throttle.js';
import { AppError } from '../errors.js';
import { notFound } from '../lib/common.js';
import { paymentLetter, pausedLetter } from '../mail/letters.js';
import { queueMail } from '../mail/queue.js';
import type { StoreLog } from '../records/store.js';
import type { Queryable } from '../schema/load.js';
import {
  CHECKOUT_MARK, CHECKOUT_OPEN_MINUTES, ProviderDown,
  type PaymentProvider, type ProviderCheckout, type ProviderSubscription,
} from './provider.js';
import { billingOf, CLAIM_CALL_MINUTES, CLAIM_MARK, CHECKOUT_WAIT_MINUTES, firstPayment } from './standing.js';

export interface BillingLog extends StoreLog { error(details: object, message: string): void }

/** `now` is the service's clock: the real clock when not given. */
export interface BillingDeps { pool: Pool; provider: PaymentProvider; publicUrl: string; log: BillingLog; mail: { nudge(): void }; now?: () => Date }

/** How long an event that the provider answered for and that still cannot be applied is kept trying, before it is given up. */
const GIVE_UP_HOURS = 24;
const MAX_CHECKOUT_ID = 200;
const EVENTS_PER_PASS = 100;
const MS_PER_HOUR = 3_600_000;
const MS_PER_MINUTE = 60_000;
/** What an event is noted with while the provider cannot be asked about it. */
const NOT_ASKED = 'the provider could not be asked';

/**
 * Whether a `checkout_id` is a request's own marker: held while the provider is being asked for a checkout, so a second
 * request sees the account is taken. Each request's marker is its own, so a request whose claim was taken from it (it
 * was thought dead) finds that out when it comes back.
 */
export const isClaimMark = (checkoutId: string): boolean => checkoutId.startsWith(CLAIM_MARK);

const clockOf = (deps: BillingDeps): Date => (deps.now ? deps.now() : new Date());
const conflict = (message: string) => new AppError('conflict', message);

/** What the provider's page needs from a billing row. */
interface BillingRow {
  state: AccountState; plan: PlanId; paused_why: PausedWhy | null; paid_through: Date | null; ends: boolean; trialing: boolean;
  past_due_since: Date | null; customer_id: string | null; subscription_id: string | null; checkout_id: string | null; checkout_at: Date | null;
  was_comp: boolean; trial_ends_on: string | null; time_zone: string;
}
const ROW_COLUMNS = `b.state, b.plan, b.paused_why, b.paid_through, b.ends, b.trialing, b.past_due_since, b.customer_id, b.subscription_id,
  b.checkout_id, b.checkout_at, b.was_comp, b.trial_ends_on::text as trial_ends_on, a.time_zone`;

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

/** What became of a claim's checkout when the provider was asked: see `settle`. */
type Settled = 'paid' | 'gone' | 'open' | 'coming';

/** Gives back the account's claim, if it is still the one for `checkoutId`. */
async function giveBack(deps: BillingDeps, accountId: string, checkoutId: string): Promise<void> {
  await deps.pool.query('update core.billing set checkout_id = null, checkout_at = null, updated_at = $3 where account_id = $1 and checkout_id = $2',
    [accountId, checkoutId, clockOf(deps)]);
}

/**
 * Settles a checkout of the account's by what the provider says of it now, and with it the account's claim, if the claim
 * is for that checkout:
 * - `paid`: it made a plan that is active, which is applied; the claim is gone with it.
 * - `gone`: nothing will come of it (the provider knows none, it expired, it was completed but what it made is over, or
 *   the provider cannot find what it made); the claim is given back.
 * - `open`: its page can still be paid, and `endOpen` did not ask for it to be ended; the claim stays. With `endOpen`
 *   it is ended at the provider first, and is then `gone`, or `paid` if it was paid a moment before.
 * - `coming`: it was completed and what it made is not over, yet is not an active paid plan: a payment that is still on its
 *   way (whatever its subscription reads, a delayed method can read `active` at once), a plan reading past due, or a paid
 *   checkout whose plan the provider cannot show yet; the claim stays, however old, until the provider says what came of it.
 * Throws `ProviderDown`, with nothing changed that the provider did not confirm: a checkout that could not be ended keeps its claim.
 */
async function settle(deps: BillingDeps, accountId: string, read: ProviderCheckout | null, checkoutId: string, endOpen: boolean): Promise<Settled> {
  let checkout = read;
  if (checkout?.open) {
    if (!endOpen) return 'open';
    checkout = await deps.provider.endCheckout(checkoutId);
  }
  // One that expired can come to nothing, whatever its subscription reads (a declined card leaves one that is incomplete).
  // One that was completed may still come to a plan, so its claim is given back only when what it made is over.
  if (checkout?.completed && (checkout.paid || checkout.subscriptionId !== null)) {
    const sub = checkout.subscriptionId === null ? null : await deps.provider.subscription(checkout.subscriptionId);
    if (sub && sub.status !== 'ended') {
      if (!checkout.paid || sub.status !== 'active') return 'coming';
      // Applying an active plan clears the claim with it, when the claim is this checkout's.
      await applySubscription(deps, accountId, sub, checkoutId);
      return 'paid';
    }
    // Paid and the plan it made cannot be read yet: it may come, so the claim stays.
    if (checkout.paid && !sub) return 'coming';
  }
  await giveBack(deps, accountId, checkoutId);
  return 'gone';
}

/** `settle` for the checkout the account's claim names, read from the provider here. One that is another account's is none of this account's. */
async function settleClaim(deps: BillingDeps, accountId: string, checkoutId: string, endOpen: boolean): Promise<Settled> {
  const read = await deps.provider.checkout(checkoutId);
  return settle(deps, accountId, read && read.accountId === accountId ? read : null, checkoutId, endOpen);
}

/** The refusal of a checkout for an account whose plan turned out to be paid for already: the account page's own sentence for it. */
async function alreadyPaid(deps: BillingDeps, accountId: string): Promise<AppError> {
  return conflict(stateWords(await billingOf(deps.pool, accountId, () => clockOf(deps))));
}

/**
 * Starts the adding of payment details for the plan chosen: where the browser goes. The owner only; not while a plan is
 * being paid for. A card given in the trial does not shorten it: when the first payment is taken is `firstPayment`'s rule.
 */
export async function startCheckout(deps: BillingDeps, me: Me, raw: unknown): Promise<Leave> {
  await requireOwner(deps.pool, me);
  const plan = planOfBody(raw);
  const { accountId } = me;
  let row = await readRow(deps.pool, accountId);
  refuseCheckout(row);
  const at = clockOf(deps);
  // Each press can ask the provider several times and make a new page there, so presses are counted per account.
  await throttle(deps.pool, THROTTLES.checkout, accountId, () => at);
  // A checkout begun before is settled first: what the provider says of it is the account's, and a page still open is
  // ended there (it can never be paid after) so that this press begins another. One that turns out paid is applied.
  if (row.checkout_id !== null && !isClaimMark(row.checkout_id)) {
    const old = row.checkout_id;
    const was = await viaProvider(deps, () => settleClaim(deps, accountId, old, true));
    if (was === 'paid') throw await alreadyPaid(deps, accountId);
    if (was !== 'gone') throw conflict(BILLING_MESSAGES.notYet);
    row = await readRow(deps.pool, accountId);
    refuseCheckout(row);
  }
  // The account's row is claimed for this checkout in one statement before the provider is asked, so two begun at once
  // make one checkout. Only a row with no claim is taken, or one whose claim is the marker of a request that never came
  // back. Nothing is held while the provider answers; a claim the provider could not honour is given back.
  const mark = `${CLAIM_MARK}${randomUUID()}`;
  const open = `b.subscription_id is null and b.state <> 'comp' and not (b.state = 'paused' and b.paused_why = 'operator')`;
  const claimed = await deps.pool.query(
    `update core.billing b set checkout_id = $2, checkout_at = $3, updated_at = $3
      where b.account_id = $1 and ${open}
        and (b.checkout_id is null or (starts_with(b.checkout_id, $4) and b.checkout_at <= $3::timestamptz - make_interval(mins => $5)))`,
    [accountId, mark, at, CLAIM_MARK, CLAIM_CALL_MINUTES]);
  if (claimed.rowCount !== 1) {
    // Another request took the claim or changed the account since it was read: say which.
    refuseCheckout(await readRow(deps.pool, accountId));
    throw conflict(BILLING_MESSAGES.notYet);
  }
  // In a trial the first payment waits for the trial's end, by the rule the account page is told by; otherwise it is taken at once.
  const trialEnd = row.state === 'trial' && row.trial_ends_on ? firstPayment(row.time_zone, row.trial_ends_on, at).trialEnd : null;
  let made: { id: string; url: string };
  try {
    made = await viaProvider(deps, () => deps.provider.startCheckout({
      accountId, plan, email: me.email, customerId: row.customer_id, trialEnd,
      // Coming back unpaid goes through the server, which settles the checkout before the page is drawn.
      successUrl: `${deps.publicUrl}/account?checkout=${CHECKOUT_MARK}`, cancelUrl: `${deps.publicUrl}${LEFT_PATH}?mark=${leaveMark(accountId, at)}`,
      expiresAt: new Date(at.getTime() + CHECKOUT_OPEN_MINUTES * MS_PER_MINUTE),
    }));
  } catch (err) {
    await giveBack(deps, accountId, mark);
    throw err;
  }
  // The checkout takes the claim's place only if the claim is still this request's and the account may still begin one.
  const kept = await deps.pool.query(`update core.billing b set checkout_id = $3, updated_at = $4 where b.account_id = $1 and b.checkout_id = $2 and ${open}`,
    [accountId, mark, made.id, clockOf(deps)]);
  if (kept.rowCount === 1) return { url: made.url };
  // It is not: the account was paid for, given a plan or paused while the provider answered, or the claim was taken by
  // another request. The page just made is never handed out, and is ended so that nobody can pay it.
  try {
    await deps.provider.endCheckout(made.id);
  } catch (err) {
    if (!(err instanceof ProviderDown)) throw err;
    // Nobody was given its address, and the provider closes it by itself when its time runs out.
    logDown(deps, err);
    deps.log.error({ accountId, checkoutId: made.id }, 'a checkout that was not handed out could not be ended');
  }
  await giveBack(deps, accountId, mark);
  const now = await readRow(deps.pool, accountId);
  if (now.state !== 'comp' && now.subscription_id !== null) throw await alreadyPaid(deps, accountId);
  refuseCheckout(now);
  throw conflict(BILLING_MESSAGES.notYet);
}

/** Where the provider sends a person who leaves its page without paying: `leaveCheckout`'s route. */
export const LEFT_PATH = '/api/account/billing/left';

/**
 * The marker a checkout's way-back address carries: made from the account and the moment the checkout was begun, which
 * the account's claim keeps until the checkout is settled. A later checkout has a moment of its own, so an address
 * left in an old tab names a checkout that is no longer the account's present one.
 */
export const leaveMark = (accountId: string, begun: Date): string =>
  createHash('sha256').update(`left:${accountId}:${begun.getTime()}`).digest('hex').slice(0, 32);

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

/**
 * A person is back from the provider's page: asks the provider about that checkout and settles it. Never trusts the
 * address: paid is what the provider says is paid. One the person came back from that can still be paid was left
 * unpaid, and is ended.
 */
export async function confirmCheckout(deps: BillingDeps, me: Me, raw: unknown): Promise<AccountBilling> {
  await requireOwner(deps.pool, me);
  const id = checkoutOfBody(raw);
  const checkout = await viaProvider(deps, () => deps.provider.checkout(id));
  if (!checkout || checkout.accountId !== me.accountId) throw notFound();
  await viaProvider(deps, () => settle(deps, me.accountId, checkout, id, true));
  return billingOf(deps.pool, me.accountId, () => clockOf(deps));
}

/**
 * A person is back from the provider's page without paying: the checkout the account was waiting for is settled at
 * once, so it is ended at the provider and the claim given back (or, paid after all in another window, applied).
 * Anyone but the owner changes nothing, and nor does an address whose `mark` is not the present checkout's (`leaveMark`):
 * a page left in an old tab never ends a later one. Throws `ProviderDown`, with the claim as it was.
 */
export async function leaveCheckout(deps: BillingDeps, me: Me, mark: string | undefined): Promise<void> {
  if (!me.isOwner) return;
  const row = await readRow(deps.pool, me.accountId);
  if (row.checkout_id === null || isClaimMark(row.checkout_id) || row.checkout_at === null) return;
  if (mark !== leaveMark(me.accountId, row.checkout_at)) return;
  await settleClaim(deps, me.accountId, row.checkout_id, true);
}

/**
 * For the clock: settles the checkout an account's claim is for. While the claim counts it is only asked about, so a page
 * someone is paying on is not ended; once it has lapsed, one still open is ended. A marker left by a request that never
 * came back is given back once it has lapsed. Answers whether a plan turned out to be paid for. Throws `ProviderDown`.
 */
export async function settleWaiting(deps: BillingDeps, accountId: string): Promise<boolean> {
  const { checkout_id: checkoutId, checkout_at: begun } = await readRow(deps.pool, accountId);
  if (checkoutId === null) return false;
  const lapsed = begun === null || begun.getTime() <= clockOf(deps).getTime() - CHECKOUT_WAIT_MINUTES * MS_PER_MINUTE;
  if (isClaimMark(checkoutId)) {
    if (lapsed) await giveBack(deps, accountId, checkoutId);
    return false;
  }
  return (await settleClaim(deps, accountId, checkoutId, lapsed)) === 'paid';
}

/**
 * Ends the checkout an account was waiting for, when something has just stopped the account from beginning one (the
 * operator paused it or gave it a plan): the page can then not be paid either. What it does is all the caller asked
 * for, so a provider that cannot be asked is logged and the checkout left to close by itself.
 */
async function endWaiting(deps: BillingDeps, accountId: string): Promise<void> {
  const { checkout_id: checkoutId } = await readRow(deps.pool, accountId);
  if (checkoutId === null || isClaimMark(checkoutId)) return;
  try {
    await settleClaim(deps, accountId, checkoutId, true);
  } catch (err) {
    if (!(err instanceof ProviderDown)) throw err;
    logDown(deps, err);
  }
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
    await applySubscription(deps, checkout.accountId, sub, checkout.id);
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
 * Applies stored events not yet applied, each by reading its subscription again from the provider, and answers how many
 * it applied. The one tried longest ago goes first (one never tried before any), so an event that keeps failing holds
 * nothing behind it. While the provider cannot be asked, an event waits, however long: the pass ends at the first such
 * failure, with nothing more asked of a provider that has just failed. An event the provider answered for and that
 * still cannot be applied is logged and left, the rest go on, and after 24 hours it is given up.
 */
export async function applyEvents(deps: BillingDeps): Promise<number> {
  const { rows } = await deps.pool.query<StoredEvent>(
    `select id, type, subscription_id, checkout_id, received_at from core.payment_events where applied_at is null
      order by tried_at nulls first, received_at, id limit ${EVENTS_PER_PASS}`);
  let applied = 0;
  for (const e of rows) {
    let outcome: Outcome;
    try {
      outcome = await applyEvent(deps, e);
    } catch (err) {
      if (err instanceof ProviderDown) {
        logDown(deps, err);
        await deps.pool.query('update core.payment_events set note = $2, tried_at = $3 where id = $1', [e.id, NOT_ASKED, clockOf(deps)]);
        break;
      }
      // An account that went is nothing to apply it to.
      if (err instanceof AppError && err.code === 'not_found') {
        outcome = { done: true, note: 'no account' };
      } else {
        deps.log.error({ eventId: e.id, type: e.type, message: err instanceof Error ? err.message : String(err) }, 'a delivery from the payment provider could not be applied');
        if (clockOf(deps).getTime() - e.received_at.getTime() <= GIVE_UP_HOURS * MS_PER_HOUR) {
          outcome = { done: false, note: 'could not be applied' };
        } else {
          deps.log.error({ eventId: e.id, type: e.type }, 'a delivery from the payment provider could not be applied and was given up');
          outcome = { done: true, note: 'given up' };
        }
      }
    }
    if (outcome.done) {
      await deps.pool.query('update core.payment_events set applied_at = $2, note = $3 where id = $1', [e.id, clockOf(deps), outcome.note]);
      applied += 1;
    } else {
      await deps.pool.query('update core.payment_events set note = $2, tried_at = $3 where id = $1', [e.id, outcome.note, clockOf(deps)]);
    }
  }
  return applied;
}

/**
 * The one place a subscription's condition becomes an account's state. Answers the state the account is left in. A
 * subscription that is not the account's present one is applied only when it is active: an old subscription ending never
 * undoes a new one. `checkoutId` is the checkout that made the subscription, when the caller knows it: the account's
 * claim is cleared only by the subscription of the checkout it is for.
 */
export async function applySubscription(deps: BillingDeps, accountId: string, sub: ProviderSubscription, checkoutId?: string): Promise<AccountState> {
  const state = await withTransaction(deps.pool, async (c) => applyTo(deps, c, accountId, await takeRow(c, accountId), sub, checkoutId));
  // Any letter is in the queue now that the transaction has ended.
  deps.mail.nudge();
  return state;
}

/** `applySubscription` in `c`'s transaction, which holds `row`'s billing row. */
async function applyTo(deps: BillingDeps, c: PoolClient, accountId: string, row: BillingRow, sub: ProviderSubscription, checkoutId?: string): Promise<AccountState> {
  const at = clockOf(deps);
  const present = row.subscription_id === sub.id;
  if (row.subscription_id !== null && !present && sub.status !== 'active') return row.state;
  switch (sub.status) {
    case 'pending':
      return row.state;
    case 'active': {
      // The claim is this subscription's own checkout's, or it is another checkout's and stays for that one to settle.
      const own = checkoutId !== undefined && row.checkout_id === checkoutId;
      const claim = 'checkout_id = case when $4 then null else checkout_id end, checkout_at = case when $4 then null else checkout_at end';
      // A plan Shortline gave, in force or kept through a pause, is not the provider's to change: only its names are kept.
      if (row.state === 'comp' || row.was_comp) {
        if (!present) deps.log.error({ accountId, subscriptionId: sub.id }, 'a plan given by Shortline now has a subscription that charges');
        await c.query(`update core.billing set customer_id = $2, subscription_id = $3, ${claim}, updated_at = $5 where account_id = $1`, [accountId, sub.customerId, sub.id, own, at]);
        return row.state;
      }
      let plan = row.plan;
      if (sub.plan !== null && isPlanId(sub.plan)) plan = sub.plan;
      else {
        deps.log.error({ subscriptionId: sub.id }, 'a subscription has a price that is no plan of ours');
        // One that is neither the account's present plan nor what its checkout made is some other product's, and is not taken.
        if (!present && !own) return row.state;
      }
      if (row.subscription_id !== null && !present) {
        deps.log.error({ oldSubscriptionId: row.subscription_id, subscriptionId: sub.id }, 'one active subscription replaced another; the old one may still be billing');
      }
      // What Shortline paused is lifted by Shortline, not by a payment: the plan and the dates are kept, the pause is not.
      const held = row.state === 'paused' && row.paused_why === 'operator';
      await c.query(
        `update core.billing set state = $2, paused_why = $3, ${claim}, plan = $5, paid_through = $6, ends = $7, trialing = $8, past_due_since = null,
                customer_id = $9, subscription_id = $10, updated_at = $11 where account_id = $1`,
        [accountId, held ? 'paused' : 'active', held ? 'operator' : null, own, plan, sub.periodEnd, sub.ends, sub.trialing, sub.customerId, sub.id, at]);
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

/**
 * Pauses the account and, unless `tell` is false, tells its owner in the same transaction. The one statement of a pause:
 * the caller holds the account's billing row in `c` and has read from it that the account is to be paused.
 */
export async function pause(c: PoolClient, publicUrl: string, accountId: string, why: PausedWhy, at: Date, tell = true): Promise<void> {
  await c.query("update core.billing set state = 'paused', paused_why = $2, updated_at = $3 where account_id = $1", [accountId, why, at]);
  if (tell) await mailOwner(c, accountId, 'paused', (o) => pausedLetter({ publicUrl, to: o.to, accountName: o.accountName, why }));
}

/**
 * The operator gives the account a plan with nothing to pay (`cap`: a cap of its own, or null for the plan's), or takes
 * that away (`plan` null: the account is a trial that has ended, until it pays; one with a subscription has it read and
 * applied instead). A payment page the account had open is ended when a plan is given: there is nothing to pay.
 */
export async function setComp(deps: BillingDeps, accountId: string, plan: PlanId | null, cap: number | null = null): Promise<void> {
  const at = clockOf(deps);
  if (plan !== null) {
    await withTransaction(deps.pool, async (c) => {
      await takeRow(c, accountId);
      await c.query("update core.billing set state = 'comp', plan = $2, record_cap = $3, paused_why = null, was_comp = false, past_due_since = null, updated_at = $4 where account_id = $1", [accountId, plan, cap, at]);
    });
    await endWaiting(deps, accountId);
    return;
  }
  const before = await readRow(deps.pool, accountId);
  if (before.state !== 'comp' && before.state !== 'paused') return;
  const subscriptionId = before.subscription_id;
  const sub = subscriptionId === null ? null : await viaProvider(deps, () => deps.provider.subscription(subscriptionId));
  await withTransaction(deps.pool, async (c) => {
    const row = await takeRow(c, accountId);
    if (row.state === 'paused' && row.was_comp) {
      // Given, then paused: taking the plan away leaves it paused, with no plan of its own.
      await c.query('update core.billing set plan = $2, record_cap = null, was_comp = false, updated_at = $3 where account_id = $1', [accountId, TRIAL_PLAN, at]);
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
 * A pause tells the owner unless `tell` is false, and ends a payment page the account had open: a paused account is not to be charged for a new plan.
 */
export async function setPaused(deps: BillingDeps, accountId: string, paused: boolean, opts: { tell?: boolean } = {}): Promise<void> {
  const at = clockOf(deps);
  if (paused) {
    const did = await withTransaction(deps.pool, async (c) => {
      const row = await takeRow(c, accountId);
      if (row.state === 'paused' && row.paused_why === 'operator') return false;
      await pause(c, deps.publicUrl, accountId, 'operator', at, opts.tell !== false);
      // The plan and cap Shortline gave stay in the row, and the row remembers that they were given.
      if (row.state === 'comp') await c.query('update core.billing set was_comp = true where account_id = $1', [accountId]);
      return true;
    });
    if (!did) return;
    deps.mail.nudge();
    await endWaiting(deps, accountId);
    return;
  }
  const before = await readRow(deps.pool, accountId);
  if (before.state !== 'paused') return;
  const subscriptionId = before.subscription_id;
  const sub = subscriptionId === null || before.was_comp ? null : await viaProvider(deps, () => deps.provider.subscription(subscriptionId));
  await withTransaction(deps.pool, async (c) => {
    const row = await takeRow(c, accountId);
    if (row.state !== 'paused') return;
    if (row.was_comp) {
      await c.query("update core.billing set state = 'comp', paused_why = null, was_comp = false, updated_at = $2 where account_id = $1", [accountId, at]);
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
