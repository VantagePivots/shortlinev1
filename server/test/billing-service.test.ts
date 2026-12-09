import { applyEvents, applySubscription, confirmCheckout, leaveCheckout, openPortal, receiveEvent, setComp, setPaused, startCheckout } from '../src/billing/service.js';
import { paymentLetter, pausedLetter } from '../src/mail/letters.js';
import { pausedRefusal } from '@shortline/shared/billing';
import { todayIn } from '@shortline/shared/forms';
import { billingOf } from '../src/billing/standing.js';
import { CHECKOUT_MARK, CHECKOUT_OPEN_MINUTES, ProviderDown, signatureFor } from '../src/billing/provider.js';
import type { StandinProvider } from '../src/billing/standin.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
const NOW = new Date('2026-12-07T15:00:00Z');
/** The day of NOW: a trial that ends on it has nothing left to run, so a card given then is charged at once. */
const TODAY = '2026-12-07';
async function account(h: Harness, email = 'dana@example.com', trialEndsOn: string | null = TODAY) {
  const o = await h.signUpVerified(email, 'Calaway Farms');
  const me = { userId: o.userId, email, accountId: o.accountId, accountName: 'Calaway Farms', isOwner: true };
  if (trialEndsOn) await h.pool.query('update core.billing set trial_ends_on = $2 where account_id = $1', [o.accountId, trialEndsOn]);
  const state = async () => (await h.pool.query<{ state: string; plan: string; why: string | null }>('select state, plan, paused_why as why from core.billing where account_id = $1', [o.accountId])).rows[0]!;
  return { o, me, state };
}
const idOf = (url: string) => url.split('/').at(-1)!;
const MINUTE = 60_000;
const after = (minutes: number, ms = 0) => new Date(NOW.getTime() + minutes * MINUTE + ms);
/** The harness's stand-in with some of what it does replaced; everything else is still the stand-in's own. */
const providerWith = (h: Harness, over: Partial<StandinProvider>) => Object.assign(Object.create(h.provider) as StandinProvider, over);
/** The marker the provider's way-back address carries for a checkout. */
const markOf = async (h: Harness, checkout: string) => new URL(await h.provider.leave(checkout)).searchParams.get('mark')!;
const claimOf = async (h: Harness, accountId: string) =>
  (await h.pool.query<{ checkout_id: string | null; checkout_at: Date | null }>('select checkout_id, checkout_at from core.billing where account_id = $1', [accountId])).rows[0]!;
const checkoutsOf = async (h: Harness, accountId: string) =>
  (await h.pool.query<{ id: string }>("select id from core.standin where kind = 'checkout' and account_id = $1 order by created_at, id", [accountId])).rows.map((r) => r.id);
const WAITING = { code: 'conflict', message: 'The payment provider has not confirmed yet. If you gave payment details, this page will say so once it has; nothing is charged twice.' };
/** Pays for a plan the way a person does: leaves, pays on the stand-in, comes back. Answers the subscription's id. */
async function subscribe(h: Harness, me: Parameters<typeof startCheckout>[1], plan = 'starter') {
  const leave = await startCheckout(h.billing.deps, me, { plan });
  await h.provider.pay(idOf(leave.url));
  await confirmCheckout(h.billing.deps, me, { checkout: idOf(leave.url) });
  return (await h.pool.query<{ id: string }>('select subscription_id as id from core.billing where account_id = $1', [me.accountId])).rows[0]!.id;
}
/** A subscription at the stand-in that no account of the billing table holds yet. */
async function subscribeElsewhere(h: Harness, accountId: string) {
  const c = await h.provider.startCheckout({ accountId, plan: 'starter', email: 'x@example.com', customerId: null,
    successUrl: `http://localhost:5173/account?checkout=${CHECKOUT_MARK}`, cancelUrl: 'http://localhost:5173/account?left=1', trialEnd: null, expiresAt: after(CHECKOUT_OPEN_MINUTES) });
  await h.provider.pay(c.id);
  return (await h.provider.checkout(c.id))!.subscriptionId!;
}
const mails = async (h: Harness) => { await h.mail.drain(); return h.mailer.sent.map((m) => m.subject).filter((s) => s !== 'Verify your email address'); };
const trialEndOf = async (h: Harness, checkout: string) =>
  (await h.pool.query<{ t: string | null }>("select body->>'trialEnd' as t from core.standin where id = $1", [checkout])).rows[0]!.t;
/** Records what a service logs as an error, in place of the harness's quiet log. */
const logging = (h: Harness) => {
  const logged: { details: object; message: string }[] = [];
  return { logged, deps: { ...h.billing.deps, log: { warn: () => undefined, error: (details: object, message: string) => { logged.push({ details, message }); } } } };
};

test('adding payment details: leave, pay, come back, and the account is active with the day of its next payment', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const leave = await startCheckout(h.billing.deps, a.me, { plan: 'starter' });
  expect(leave.url).toMatch(/^http:\/\/localhost:5173\/api\/standin\/checkout\/sc_/);
  expect(await billingOf(h.pool, a.o.accountId, () => NOW)).toMatchObject({ state: 'trial', waiting: true, hasPaymentDetails: false });
  await h.provider.pay(idOf(leave.url));
  const back = await confirmCheckout(h.billing.deps, a.me, { checkout: idOf(leave.url) });
  expect(back).toEqual({ state: 'active', pausedWhy: null, plan: 'starter', usage: { records: 0, cap: 5000, level: 'ok' }, trialDaysLeft: null,
    nextPaymentOn: '2027-01-07', startsOn: null, endsOn: null, payBy: null, hasPaymentDetails: true, waiting: false, firstPaymentOn: null, firstPaymentAtOnce: false });
  // Confirmed again, by the page or by the event, nothing changes.
  await confirmCheckout(h.billing.deps, a.me, { checkout: idOf(leave.url) });
  expect(await h.billing.drainEvents()).toBe(1);
  expect(await a.state()).toEqual({ state: 'active', plan: 'starter', why: null });
});

test('a card given during the trial does not shorten it: the account is active, its plan starts the day after the trial and nothing is taken before', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h, 'dana@example.com', '2027-01-06');
  const checkout = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'farm' })).url);
  // The provider is asked to take the first payment at the start of the day after the last day, in the account's zone (UTC).
  expect(await trialEndOf(h, checkout)).toBe('2027-01-07T00:00:00.000Z');
  await h.provider.pay(checkout);
  const back = await confirmCheckout(h.billing.deps, a.me, { checkout });
  expect(back).toMatchObject({ state: 'active', plan: 'farm', trialDaysLeft: null, startsOn: '2027-01-07', nextPaymentOn: null, endsOn: null, hasPaymentDetails: true });
  expect(await h.provider.subscription((await h.provider.checkout(checkout))!.subscriptionId!)).toMatchObject({ trialing: true, periodEnd: new Date('2027-01-07T00:00:00Z') });
  expect((await h.pool.query('select trialing from core.billing where account_id = $1', [a.o.accountId])).rows).toEqual([{ trialing: true }]);
  // Cancelled before it starts: it ends on the trial's last day, and nothing is ever charged.
  const sub = (await h.provider.checkout(checkout))!.subscriptionId!;
  await h.provider.stop(sub, 'period');
  await h.billing.drainEvents();
  expect(await billingOf(h.pool, a.o.accountId, () => NOW)).toMatchObject({ state: 'active', startsOn: '2027-01-07', endsOn: '2027-01-06', nextPaymentOn: null });
  // Another account's first payment is taken when its trial ends: it renews from then, with no start day.
  const b = await account(h, 'other@example.com', '2027-01-06');
  const second = idOf((await startCheckout(h.billing.deps, b.me, { plan: 'starter' })).url);
  await h.provider.pay(second);
  await confirmCheckout(h.billing.deps, b.me, { checkout: second });
  await h.provider.renew((await h.provider.checkout(second))!.subscriptionId!);
  await h.billing.drainEvents();
  expect(await billingOf(h.pool, b.o.accountId, () => NOW)).toMatchObject({ state: 'active', startsOn: null, nextPaymentOn: '2027-02-07', endsOn: null });
});

test('the trial’s last day becomes the provider’s instant in the account’s zone, and reads back as the same day', async () => {
  const h = await makeHarness({ now: () => NOW });
  for (const [email, zone, instant] of [['la@example.com', 'America/Los_Angeles', '2027-01-07T08:00:00.000Z'], ['sy@example.com', 'Australia/Sydney', '2027-01-06T13:00:00.000Z'], ['ki@example.com', 'Pacific/Kiritimati', '2027-01-06T10:00:00.000Z']] as const) {
    const a = await account(h, email, '2027-01-06');
    await h.pool.query('update core.accounts set time_zone = $2 where id = $1', [a.o.accountId, zone]);
    const checkout = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'starter' })).url);
    expect([zone, await trialEndOf(h, checkout)]).toEqual([zone, instant]);
    await h.provider.pay(checkout);
    expect([zone, (await confirmCheckout(h.billing.deps, a.me, { checkout })).startsOn]).toEqual([zone, '2027-01-07']);
  }
});

test('the account’s answer says when a card given now would first be charged, and the provider is told that same day', async () => {
  let now = NOW;
  const h = await makeHarness({ now: () => now });
  const told = async (a: Awaited<ReturnType<typeof account>>, zone: string) => {
    const before = await billingOf(h.pool, a.o.accountId, () => now);
    const checkout = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'starter' })).url);
    const trialEnd = await trialEndOf(h, checkout);
    // The day the provider was told, read in the account's zone; with no trial end it charges the day it is paid: today.
    return { answered: [before.firstPaymentOn, before.firstPaymentAtOnce], provider: [todayIn(zone, trialEnd ? new Date(trialEnd) : now), trialEnd === null], checkout };
  };
  const cases: [string, string, string, [string, boolean]][] = [
    // Weeks of trial left: the day after its last day, in the account's own zone.
    ['far@example.com', 'UTC', '2027-01-06', ['2027-01-07', false]],
    ['la@example.com', 'America/Los_Angeles', '2027-01-06', ['2027-01-07', false]],
    ['ki@example.com', 'Pacific/Kiritimati', '2027-01-06', ['2027-01-07', false]],
    // The day after tomorrow is the nearest the provider can carry (57 hours off); tomorrow is 33, so the card is charged at once: today.
    ['carried@example.com', 'UTC', '2026-12-09', ['2026-12-10', false]],
    ['near@example.com', 'UTC', '2026-12-08', ['2026-12-07', true]],
    ['last@example.com', 'UTC', '2026-12-07', ['2026-12-07', true]],
    // Today is the account's own: in Kiritimati it is already the 8th.
    ['kinear@example.com', 'Pacific/Kiritimati', '2026-12-08', ['2026-12-08', true]],
  ];
  for (const [email, zone, last, expected] of cases) {
    const a = await account(h, email, last);
    await h.pool.query('update core.accounts set time_zone = $2 where id = $1', [a.o.accountId, zone]);
    const got = await told(a, zone);
    expect([email, got.answered]).toEqual([email, expected]);
    expect([email, got.provider]).toEqual([email, expected]);
    // Once payment details are given there is no first payment to foretell: the plan's own dates say it.
    await h.provider.pay(got.checkout);
    expect([email, await confirmCheckout(h.billing.deps, a.me, { checkout: got.checkout })]).toEqual([email, expect.objectContaining({ state: 'active', firstPaymentOn: null, firstPaymentAtOnce: false })]);
  }
  // The edge, to the millisecond: 49 hours before the day after the last day it is still carried, and a moment later it is not.
  const edge = await account(h, 'edge@example.com', '2027-01-06');
  now = new Date(Date.parse('2027-01-07T00:00:00Z') - 49 * 3_600_000);
  expect((await told(edge, 'UTC')).answered).toEqual(['2027-01-07', false]);
  const over = await account(h, 'over@example.com', '2027-01-06');
  now = new Date(now.getTime() + 1);
  const late = await told(over, 'UTC');
  expect([late.answered, late.provider]).toEqual([['2027-01-04', true], ['2027-01-04', true]]);
  // Not on trial: paused for it, or given a plan by Shortline, there is nothing to say.
  const paused = await account(h, 'paused@example.com', '2026-12-01');
  await h.billing.tick(paused.o.accountId);
  expect(await billingOf(h.pool, paused.o.accountId, () => now)).toMatchObject({ state: 'paused', firstPaymentOn: null, firstPaymentAtOnce: false });
  const comp = await account(h, 'comp@example.com', '2027-03-01');
  await setComp(h.billing.deps, comp.o.accountId, 'farm');
  expect(await billingOf(h.pool, comp.o.accountId, () => now)).toMatchObject({ state: 'comp', firstPaymentOn: null, firstPaymentAtOnce: false });
});

test('a trial that ends within the provider’s lead time takes the card’s first payment at once', async () => {
  const h = await makeHarness({ now: () => NOW });
  // Ends tomorrow: the next day's start is 33 hours away, under the 49 the provider needs; the day after is 57.
  const near = await account(h, 'near@example.com', '2026-12-08');
  const nearCheckout = idOf((await startCheckout(h.billing.deps, near.me, { plan: 'starter' })).url);
  expect(await trialEndOf(h, nearCheckout)).toBeNull();
  await h.provider.pay(nearCheckout);
  expect(await confirmCheckout(h.billing.deps, near.me, { checkout: nearCheckout })).toMatchObject({ state: 'active', startsOn: null, nextPaymentOn: '2027-01-07' });
  const far = await account(h, 'far@example.com', '2026-12-09');
  expect(await trialEndOf(h, idOf((await startCheckout(h.billing.deps, far.me, { plan: 'starter' })).url))).toBe('2026-12-10T00:00:00.000Z');
});

test('a checkout can be paid for 35 minutes and its claim lasts 45; a press while one is open ends it at the provider and begins another, so one page at most can be paid', async () => {
  let now = NOW;
  const h = await makeHarness({ now: () => now });
  const a = await account(h);
  const first = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'starter' })).url);
  // The provider is told when the page closes, and the claim is the longer of the two.
  expect((await h.pool.query("select body->>'expiresAt' as t from core.standin where id = $1", [first])).rows).toEqual([{ t: after(35).toISOString() }]);
  expect(await billingOf(h.pool, a.o.accountId, () => now)).toMatchObject({ waiting: true });
  // A person who left the page with the browser's Back button presses again: the old page is ended and cannot be paid after.
  now = after(10);
  const second = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'farm' })).url);
  expect(second).not.toBe(first);
  expect(await h.provider.checkout(first)).toMatchObject({ open: false, paid: false });
  await expect(h.provider.pay(first)).rejects.toThrow('can no longer be paid');
  expect(await checkoutsOf(h, a.o.accountId)).toEqual([first, second]);
  expect(await claimOf(h, a.o.accountId)).toEqual({ checkout_id: second, checkout_at: now });
  // Exactly one page of the account is open.
  const open = [];
  for (const id of await checkoutsOf(h, a.o.accountId)) if ((await h.provider.checkout(id))!.open) open.push(id);
  expect(open).toEqual([second]);
  // Paying the new one makes the one plan.
  h.provider.silent = true;
  await h.provider.pay(second);
  await confirmCheckout(h.billing.deps, a.me, { checkout: second });
  expect(await a.state()).toEqual({ state: 'active', plan: 'farm', why: null });
  expect((await h.pool.query("select count(*)::int as n from core.standin where kind = 'subscription' and account_id = $1", [a.o.accountId])).rows).toEqual([{ n: 1 }]);
  h.provider.silent = false;
  // A claim nobody came back from stops counting as waiting after 45 minutes.
  const b = await account(h, 'late@example.com');
  now = NOW;
  await startCheckout(h.billing.deps, b.me, { plan: 'starter' });
  now = after(45, -1);
  expect((await billingOf(h.pool, b.o.accountId, () => now)).waiting).toBe(true);
  now = after(45);
  expect((await billingOf(h.pool, b.o.accountId, () => now)).waiting).toBe(false);
});

test('a lapsed claim is never simply replaced: a checkout the provider still has open is ended there before another is made', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const first = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'starter' })).url);
  // This server's clock runs ahead of the provider's: the claim has lapsed here while the page there can still be paid.
  const ahead = { ...h.billing.deps, now: () => after(45) };
  expect((await h.provider.checkout(first))!.open).toBe(true);
  const second = idOf((await startCheckout(ahead, a.me, { plan: 'farm' })).url);
  expect(await h.provider.checkout(first)).toMatchObject({ open: false, paid: false });
  await expect(h.provider.pay(first)).rejects.toThrow('can no longer be paid');
  expect((await claimOf(h, a.o.accountId)).checkout_id).toBe(second);
  // One page at most can be paid at any moment.
  const open = [];
  for (const id of await checkoutsOf(h, a.o.accountId)) if ((await h.provider.checkout(id))!.open) open.push(id);
  expect(open).toEqual([second]);
  // The provider cannot be asked to end the old one: nothing is replaced, and the person is told to try again.
  const b = await account(h, 'other@example.com');
  const held = idOf((await startCheckout(h.billing.deps, b.me, { plan: 'starter' })).url);
  const down = { ...ahead, provider: providerWith(h, { endCheckout: async () => { throw new ProviderDown('x'); } }) };
  await expect(startCheckout(down, b.me, { plan: 'farm' })).rejects.toMatchObject({ code: 'busy' });
  expect(await checkoutsOf(h, b.o.accountId)).toEqual([held]);
  expect((await claimOf(h, b.o.accountId)).checkout_id).toBe(held);
});

test('a checkout that was paid and whose event never came is applied by the next press, and no second checkout is made', async () => {
  let now = NOW;
  const h = await makeHarness({ now: () => now });
  for (const [email, minutes] of [['soon@example.com', 5], ['late@example.com', 50]] as const) {
    now = NOW;
    const a = await account(h, email);
    const first = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'farm' })).url);
    h.provider.silent = true;
    await h.provider.pay(first);
    // The person closed the tab and comes back to the account page later: while the claim is live, and after it lapsed.
    now = after(minutes);
    await expect(startCheckout(h.billing.deps, a.me, { plan: 'starter' })).rejects.toMatchObject({ code: 'conflict', message: 'Your Farm plan is paid. It renews on 2027-01-07 for $59.' });
    expect(await a.state()).toEqual({ state: 'active', plan: 'farm', why: null });
    expect(await checkoutsOf(h, a.o.accountId)).toEqual([first]);
    expect(await claimOf(h, a.o.accountId)).toEqual({ checkout_id: null, checkout_at: null });
    expect((await h.pool.query("select count(*)::int as n from core.standin where kind = 'subscription' and account_id = $1", [a.o.accountId])).rows).toEqual([{ n: 1 }]);
  }
});

test('coming back without paying ends that checkout at the provider and gives the claim back at once', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const first = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'starter' })).url);
  // The provider sends the person back to the server, which asks it about the checkout before the page is drawn.
  expect(await h.provider.leave(first)).toMatch(/^http:\/\/localhost:5173\/api\/account\/billing\/left\?mark=[0-9a-f]{32}$/);
  const mark = await markOf(h, first);
  await leaveCheckout(h.billing.deps, a.me, mark);
  expect(await h.provider.checkout(first)).toMatchObject({ open: false, paid: false });
  await expect(h.provider.pay(first)).rejects.toThrow('can no longer be paid');
  expect(await claimOf(h, a.o.accountId)).toEqual({ checkout_id: null, checkout_at: null });
  expect(await billingOf(h.pool, a.o.accountId, () => NOW)).toMatchObject({ state: 'trial', waiting: false, hasPaymentDetails: false });
  // Nobody waits for having looked at the payment page: another is begun in the same moment, and can be paid.
  const second = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'farm' })).url);
  await h.provider.pay(second);
  expect(await confirmCheckout(h.billing.deps, a.me, { checkout: second })).toMatchObject({ state: 'active', plan: 'farm', waiting: false });
  // Coming back again, with nothing begun, does nothing; nor does anyone's who is not the owner.
  await leaveCheckout(h.billing.deps, a.me, mark);
  expect(await a.state()).toEqual({ state: 'active', plan: 'farm', why: null });
  const b = await account(h, 'other@example.com');
  const theirs = idOf((await startCheckout(h.billing.deps, b.me, { plan: 'starter' })).url);
  await leaveCheckout(h.billing.deps, { ...b.me, isOwner: false }, await markOf(h, theirs));
  expect((await h.provider.checkout(theirs))!.open).toBe(true);
  // Paid in another tab, then the way back pressed in this one: it is applied, not ended.
  await h.provider.pay(theirs);
  await leaveCheckout(h.billing.deps, b.me, await markOf(h, theirs));
  expect(await b.state()).toEqual({ state: 'active', plan: 'starter', why: null });
});

test('a checkout whose payment is still on its way, or whose plan the provider cannot show yet, keeps its claim: nothing is ended and no second one is begun', async () => {
  let now = NOW;
  const h = await makeHarness({ now: () => now });
  const real = { subscription: h.provider.subscription.bind(h.provider), checkout: h.provider.checkout.bind(h.provider) };
  const slow: [string, Partial<StandinProvider>][] = [
    // Completed with a payment that takes days: the provider has the plan, not yet paid for.
    ['coming@example.com', { checkout: async (id) => ({ ...(await real.checkout(id))!, paid: false }), subscription: async (id) => ({ ...(await real.subscription(id))!, status: 'pending' }) }],
    // Paid, and the plan it made is not there to be read yet.
    ['unnamed@example.com', { checkout: async (id) => ({ ...(await real.checkout(id))!, subscriptionId: null }) }],
    ['unread@example.com', { subscription: async () => null }],
    // Completed with a payment on its way, and a subscription that is active at once (a delayed method bypasses incomplete).
    ['active@example.com', { checkout: async (id) => ({ ...(await real.checkout(id))!, paid: false }) }],
    // Paid, and the subscription already reads past due.
    ['due@example.com', { subscription: async (id) => ({ ...(await real.subscription(id))!, status: 'past_due' }) }],
  ];
  for (const [email, over] of slow) {
    now = NOW;
    const a = await account(h, email);
    const id = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'farm' })).url);
    h.provider.silent = true;
    await h.provider.pay(id);
    const deps = { ...h.billing.deps, provider: providerWith(h, over) };
    // Back on the page, by either way, and pressing again: the account is still a trial, still waiting, with its one checkout.
    expect([email, await confirmCheckout(deps, a.me, { checkout: id })]).toEqual([email, expect.objectContaining({ state: 'trial', waiting: true })]);
    await leaveCheckout(deps, a.me, await markOf(h, id));
    await expect(startCheckout(deps, a.me, { plan: 'starter' })).rejects.toMatchObject(WAITING);
    // Nor once the claim has lapsed: a second plan could be paid for beside the first.
    now = after(60);
    await expect(startCheckout(deps, a.me, { plan: 'starter' })).rejects.toMatchObject(WAITING);
    expect([email, (await claimOf(h, a.o.accountId)).checkout_id, await checkoutsOf(h, a.o.accountId)]).toEqual([email, id, [id]]);
    // The provider then has it whole: the same press applies it.
    await expect(startCheckout(h.billing.deps, a.me, { plan: 'starter' })).rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/^Your Farm plan is paid\./) });
    expect(await a.state()).toEqual({ state: 'active', plan: 'farm', why: null });
  }
});

test('a completed checkout whose payment is still on its way keeps its claim, ends nothing, and is applied once by the payment-succeeded event', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const id = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'farm' })).url);
  h.provider.silent = true;
  await h.provider.pay(id);
  const real = h.provider.checkout.bind(h.provider);
  const ended: string[] = [];
  const deps = { ...h.billing.deps, provider: providerWith(h, {
    checkout: async (c) => ({ ...(await real(c))!, paid: false }),
    endCheckout: async (c) => { ended.push(c); return null; },
  }) };
  const subscriptionId = (await real(id))!.subscriptionId!;
  expect(await confirmCheckout(deps, a.me, { checkout: id })).toMatchObject({ state: 'trial', waiting: true });
  await expect(startCheckout(deps, a.me, { plan: 'starter' })).rejects.toMatchObject(WAITING);
  expect(ended).toEqual([]);
  expect(await h.provider.subscription(subscriptionId)).toMatchObject({ status: 'active' });
  expect(await claimOf(h, a.o.accountId)).toMatchObject({ checkout_id: id });
  // The payment arrives: its event applies the plan once, and the claim goes with it.
  await h.pool.query("insert into core.payment_events (id, type, subscription_id, checkout_id, received_at) values ('se_async', 'checkout.session.async_payment_succeeded', null, $1, $2)", [id, NOW]);
  expect(await applyEvents(h.billing.deps)).toBe(1);
  expect(await a.state()).toEqual({ state: 'active', plan: 'farm', why: null });
  expect(await claimOf(h, a.o.accountId)).toEqual({ checkout_id: null, checkout_at: null });
  expect(await applyEvents(h.billing.deps)).toBe(0);
});

test('a card that was declined leaves an open page whose subscription reads incomplete: a press ends that page and begins another', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const first = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'starter' })).url);
  const real = { checkout: h.provider.checkout.bind(h.provider), end: h.provider.endCheckout.bind(h.provider) };
  const incomplete = async (c: Awaited<ReturnType<typeof real.checkout>>) => (c ? { ...c, subscriptionId: 'ss_incomplete' } : c);
  const declined = providerWith(h, {
    checkout: async (c) => incomplete(await real.checkout(c)),
    endCheckout: async (c) => incomplete(await real.end(c)),
    subscription: async (id) => ({ id, customerId: 'scu_1', status: 'pending', plan: 'starter', periodEnd: null, ends: false, trialing: false }),
  });
  const deps = { ...h.billing.deps, provider: declined };
  const second = idOf((await startCheckout(deps, a.me, { plan: 'farm' })).url);
  expect(second).not.toBe(first);
  expect(await h.provider.checkout(first)).toMatchObject({ open: false, completed: false, paid: false });
  expect((await claimOf(h, a.o.accountId)).checkout_id).toBe(second);
});

test('a claim left by a request that died is nobody’s after two minutes', async () => {
  let now = NOW;
  const h = await makeHarness({ now: () => now });
  const a = await account(h);
  // The request claimed the account and never came back from the provider.
  const dead = providerWith(h, { startCheckout: () => new Promise(() => undefined) });
  void startCheckout({ ...h.billing.deps, provider: dead }, a.me, { plan: 'starter' });
  await vi.waitFor(async () => expect((await claimOf(h, a.o.accountId)).checkout_id).toMatch(/^pending:/));
  await expect(startCheckout(h.billing.deps, a.me, { plan: 'farm' })).rejects.toMatchObject(WAITING);
  now = after(2, -1);
  expect((await billingOf(h.pool, a.o.accountId, () => now)).waiting).toBe(true);
  await expect(startCheckout(h.billing.deps, a.me, { plan: 'farm' })).rejects.toMatchObject(WAITING);
  now = after(2);
  expect((await billingOf(h.pool, a.o.accountId, () => now)).waiting).toBe(false);
  await leaveCheckout(h.billing.deps, a.me, 'x');           // a claim with no checkout yet is not the provider's to end
  const made = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'farm' })).url);
  expect(await claimOf(h, a.o.accountId)).toEqual({ checkout_id: made, checkout_at: now });
});

test('a request whose claim was taken while the provider answered hands out no payment page: its checkout is ended', async () => {
  let now = NOW;
  const h = await makeHarness({ now: () => now });
  const a = await account(h);
  const held = gateCheckouts(h);
  const slow = startCheckout(h.billing.deps, a.me, { plan: 'starter' });
  await vi.waitFor(() => expect(held.calls.n).toBe(1));
  // Over two minutes on, its claim is taken by another request, which is held at the provider too.
  now = after(2);
  const other = startCheckout(h.billing.deps, a.me, { plan: 'farm' });
  await vi.waitFor(() => expect(held.calls.n).toBe(2));
  held.open();
  const results = await Promise.allSettled([slow, other]);
  expect(results[0]).toMatchObject({ status: 'rejected', reason: WAITING });
  const { url } = (results[1] as PromiseFulfilledResult<{ url: string }>).value;
  expect((await claimOf(h, a.o.accountId)).checkout_id).toBe(idOf(url));
  const open = [];
  for (const id of await checkoutsOf(h, a.o.accountId)) if ((await h.provider.checkout(id))!.open) open.push(id);
  expect(open).toEqual([idOf(url)]);
});

test('an account that became paid, comp or paused while the provider answered is handed no payment page', async () => {
  const h = await makeHarness({ now: () => NOW });
  const meanwhile: [string, (id: string) => Promise<unknown>, object][] = [
    ['paid@example.com', async (id) => applySubscription(h.billing.deps, id, (await h.provider.subscription(await subscribeElsewhere(h, id)))!), { code: 'conflict', message: 'Your Starter plan is paid. It renews on 2027-01-07 for $29.' }],
    ['comp@example.com', (id) => setComp(h.billing.deps, id, 'farm'), { code: 'conflict', message: "This account's plan was set for it by Shortline, so there is nothing to pay or change here." }],
    ['held@example.com', (id) => setPaused(h.billing.deps, id, true), { code: 'forbidden', message: pausedRefusal({ owner: true }, 'operator') }],
  ];
  for (const [email, change, refusal] of meanwhile) {
    const a = await account(h, email);
    const real = h.provider.startCheckout.bind(h.provider);
    let made = '';
    const provider = providerWith(h, { startCheckout: async (r) => { await change(a.o.accountId); const c = await real(r); made = c.id; return c; } });
    await expect(startCheckout({ ...h.billing.deps, provider }, a.me, { plan: 'farm' })).rejects.toMatchObject(refusal);
    // The page that was just made can never be paid, and the account is not left waiting for it.
    expect([email, await h.provider.checkout(made)]).toEqual([email, expect.objectContaining({ open: false, paid: false })]);
    expect([email, await claimOf(h, a.o.accountId)]).toEqual([email, { checkout_id: null, checkout_at: null }]);
  }
});

test('a subscription that is not what the account’s checkout made does not clear that checkout’s claim', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const mine = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'farm' })).url);
  // The account is made active by another subscription of its own customer while its payment page is open.
  await applySubscription(h.billing.deps, a.o.accountId, (await h.provider.subscription(await subscribeElsewhere(h, a.o.accountId)))!);
  expect(await a.state()).toEqual({ state: 'active', plan: 'starter', why: null });
  expect((await claimOf(h, a.o.accountId)).checkout_id).toBe(mine);
  // The page it came back from settles the claim: left unpaid, it is ended and the plan stays as it is.
  expect(await confirmCheckout(h.billing.deps, a.me, { checkout: mine })).toMatchObject({ state: 'active', plan: 'starter', waiting: false });
  expect(await h.provider.checkout(mine)).toMatchObject({ open: false, paid: false });
  expect(await claimOf(h, a.o.accountId)).toEqual({ checkout_id: null, checkout_at: null });
});

test('coming back confirms from the provider, never from the address', async () => {
  const h = await makeHarness({ now: () => NOW });
  const [a, b] = [await account(h), await account(h, 'other@example.com')];
  const unpaid = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'farm' })).url);
  // Not paid, whatever the address says: still a trial, and the page it came back from is ended, so nothing is waited for.
  expect(await confirmCheckout(h.billing.deps, a.me, { checkout: unpaid })).toMatchObject({ state: 'trial', waiting: false });
  expect(await h.provider.checkout(unpaid)).toMatchObject({ open: false, paid: false });
  const mine = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'farm' })).url);
  // Someone else's checkout, paid or not, is nothing to this account; nor is an id nobody has.
  const theirs = idOf((await startCheckout(h.billing.deps, b.me, { plan: 'farm' })).url);
  await h.provider.pay(theirs);
  for (const checkout of [theirs, 'sc_nope']) await expect(confirmCheckout(h.billing.deps, a.me, { checkout })).rejects.toMatchObject({ code: 'not_found' });
  // Asking about someone else's changes nothing of theirs or of this account's.
  expect((await claimOf(h, b.o.accountId)).checkout_id).toBe(theirs);
  expect((await claimOf(h, a.o.accountId)).checkout_id).toBe(mine);
  for (const checkout of ['', 'x'.repeat(201), 7, null]) {
    await expect(confirmCheckout(h.billing.deps, a.me, { checkout })).rejects.toMatchObject({ code: 'invalid', fields: { checkout: 'That is not a page this account came back from' } });
  }
  expect((await a.state()).state).toBe('trial');
  // A person who never comes back is still marked paid, by the event.
  await h.provider.pay(mine);
  expect(await h.billing.drainEvents()).toBe(2);
  expect(await a.state()).toEqual({ state: 'active', plan: 'farm', why: null });
  expect(await claimOf(h, a.o.accountId)).toEqual({ checkout_id: null, checkout_at: null });
});

test('an event is stored once and applied by reading the subscription again, so a repeat and a wrong order change nothing wrongly', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const sub = await subscribe(h, a.me);
  await h.billing.drainEvents();
  const deliver = async (id: string, type: string) => {
    const raw = Buffer.from(JSON.stringify({ id, type, subscriptionId: sub, checkoutId: null }));
    await receiveEvent(h.billing.deps, raw, signatureFor(raw, 'standin-secret', NOW));
  };
  // The card fails at the provider, and nothing is delivered; then an older "paid" arrives, twice, before the "failed".
  h.provider.silent = true;
  await h.provider.fail(sub);
  await deliver('se_old', 'payment.paid');
  await deliver('se_old', 'payment.paid');
  expect((await h.pool.query('select count(*)::int as n from core.payment_events where id = $1', ['se_old'])).rows).toEqual([{ n: 1 }]);
  expect(await h.billing.drainEvents()).toBe(1);
  expect((await a.state()).state).toBe('past_due');
  await deliver('se_new', 'payment.failed');
  expect(await h.billing.drainEvents()).toBe(1);
  expect((await a.state()).state).toBe('past_due');
  expect(await mails(h)).toEqual(['A payment for Calaway Farms failed']);
  expect(await billingOf(h.pool, a.o.accountId, () => NOW)).toMatchObject({ state: 'past_due', payBy: '2026-12-21', hasPaymentDetails: true });
  // Put right at the provider: the next thing it tells, whatever it is, makes the account active again.
  await h.provider.fix(sub);
  await deliver('se_any', 'subscription.updated');
  await h.billing.drainEvents();
  expect((await a.state()).state).toBe('active');
  // A delivery that is not the provider's stores nothing.
  await expect(receiveEvent(h.billing.deps, Buffer.from('{}'), 't=1,v1=00')).rejects.toThrow();
  expect((await h.pool.query('select count(*)::int as n from core.payment_events')).rows[0].n).toBe(4);
});

test('an event for a subscription no account has yet waits, and is applied once its checkout is known', async () => {
  let now = NOW;
  const h = await makeHarness({ now: () => now });
  const a = await account(h);
  const b = await account(h, 'other@example.com');
  const checkout = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'starter' })).url);
  h.provider.silent = true;
  await h.provider.pay(checkout);
  const sub = (await h.provider.checkout(checkout))!.subscriptionId!;
  const send = async (id: string, body: object) => { const raw = Buffer.from(JSON.stringify({ id, ...body })); await receiveEvent(h.billing.deps, raw, signatureFor(raw, 'standin-secret', now)); };
  await send('se_1', { type: 'subscription.updated', subscriptionId: sub, checkoutId: null });
  expect(await h.billing.drainEvents()).toBe(0);
  expect((await h.pool.query('select note, applied_at from core.payment_events')).rows).toEqual([{ note: 'waiting for its account', applied_at: null }]);
  expect((await a.state()).state).toBe('trial');
  await send('se_2', { type: 'checkout.completed', subscriptionId: sub, checkoutId: checkout });
  // The checkout's event has not been tried yet, so it goes first, and the one that waited finds its account in the same pass.
  expect(await h.billing.drainEvents()).toBe(2);
  expect((await a.state()).state).toBe('active');
  expect((await h.pool.query('select count(*)::int as n from core.payment_events where applied_at is null')).rows).toEqual([{ n: 0 }]);
  // One that never finds an account is given up after a day, in the open.
  const seen = logging(h);
  await send('se_3', { type: 'subscription.updated', subscriptionId: (await subscribeElsewhere(h, b.o.accountId)), checkoutId: null });
  now = new Date(NOW.getTime() + 86_400_001);
  expect(await applyEvents(seen.deps)).toBe(1);
  expect((await h.pool.query("select note from core.payment_events where id = 'se_3'")).rows).toEqual([{ note: 'given up' }]);
  expect(seen.logged.map((l) => l.message)).toEqual(['a delivery from the payment provider found no account and was given up']);
});

test('events that name nothing to apply, a checkout nobody has, and a subscription gone are done and noted', async () => {
  const h = await makeHarness({ now: () => NOW });
  const send = async (id: string, body: object) => { const raw = Buffer.from(JSON.stringify({ id, ...body })); await receiveEvent(h.billing.deps, raw, signatureFor(raw, 'standin-secret', NOW)); };
  await send('se_a', { type: 'charge.refunded', subscriptionId: null, checkoutId: null });
  await send('se_b', { type: 'checkout.completed', subscriptionId: null, checkoutId: 'sc_nope' });
  await send('se_c', { type: 'subscription.updated', subscriptionId: 'ss_nope', checkoutId: null });
  expect(await h.billing.drainEvents()).toBe(3);
  expect((await h.pool.query('select id, note from core.payment_events order by id')).rows).toEqual([
    { id: 'se_a', note: 'nothing to apply' }, { id: 'se_b', note: 'no account' }, { id: 'se_c', note: 'gone' }]);
});

test('a payment made at checkout that is still to come changes nothing, and one that fails is logged', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const checkout = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'starter' })).url);
  const send = async (id: string, type: string) => { const raw = Buffer.from(JSON.stringify({ id, type, subscriptionId: null, checkoutId: checkout })); await receiveEvent(h.billing.deps, raw, signatureFor(raw, 'standin-secret', NOW)); };
  const seen = logging(h);
  await send('se_1', 'checkout.session.completed');
  await send('se_2', 'checkout.session.async_payment_failed');
  expect(await applyEvents(seen.deps)).toBe(2);
  expect((await a.state()).state).toBe('trial');
  expect(seen.logged.map((l) => l.message)).toEqual(['a payment given at checkout failed']);
  // The payment then goes through: the event that says so confirms the checkout as `completed` does.
  await h.provider.pay(checkout);
  await send('se_3', 'checkout.session.async_payment_succeeded');
  expect(await applyEvents(seen.deps)).toBe(2);
  expect((await a.state()).state).toBe('active');
});

test('a provider that cannot be reached is asked once in a pass, and every event waits for it however long that is', async () => {
  let now = NOW;
  const h = await makeHarness({ now: () => now });
  const a = await account(h);
  const sub = await subscribe(h, a.me);
  await h.billing.drainEvents();
  h.provider.silent = true;
  await h.provider.fail(sub);
  const send = async (id: string, type: string) => { const raw = Buffer.from(JSON.stringify({ id, type, subscriptionId: sub, checkoutId: null })); await receiveEvent(h.billing.deps, raw, signatureFor(raw, 'standin-secret', now)); };
  for (const id of ['se_1', 'se_2', 'se_3']) await send(id, 'payment.failed');
  const seen = logging(h);
  let asked = 0;
  const down = { ...seen.deps, provider: providerWith(h, { subscription: async () => { asked += 1; throw new ProviderDown('secret detail'); } }) };
  expect(await applyEvents(down)).toBe(0);
  // One failed call, one line: the pass asks nothing more of a provider that has just failed.
  expect(asked).toBe(1);
  expect(seen.logged).toEqual([{ details: { provider: 'standin', message: 'secret detail' }, message: 'the payment provider could not be reached' }]);
  // Three days of that, and nothing is given up: the only fault was that the provider could not be asked.
  now = new Date(NOW.getTime() + 3 * 86_400_000);
  expect(await applyEvents(down)).toBe(0);
  expect((await h.pool.query('select count(*)::int as n from core.payment_events where applied_at is null')).rows).toEqual([{ n: 3 }]);
  expect(seen.logged.map((l) => l.message)).toEqual(['the payment provider could not be reached', 'the payment provider could not be reached']);
  // The provider answers again: every one of them is applied.
  expect(await h.billing.drainEvents()).toBe(3);
  expect((await a.state()).state).toBe('past_due');
});

test('confirming a checkout from the page and from the event at the same moment is done once, and so is a failed payment', async () => {
  const h = await makeHarness({ now: () => NOW });
  for (let run = 0; run < 20; run += 1) {
    const a = await account(h, `race${run}@example.com`);
    const checkout = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'starter' })).url);
    await h.provider.pay(checkout);
    const sub = (await h.provider.checkout(checkout))!.subscriptionId!;
    await Promise.all([confirmCheckout(h.billing.deps, a.me, { checkout }), h.billing.drainEvents(), confirmCheckout(h.billing.deps, a.me, { checkout })]);
    expect(await a.state()).toEqual({ state: 'active', plan: 'starter', why: null });
    // The card then fails, and the page, the event and the operator's own reading all apply it at once.
    await h.provider.fail(sub);
    const read = (await h.provider.subscription(sub))!;
    await Promise.all([confirmCheckout(h.billing.deps, a.me, { checkout }), h.billing.drainEvents(), applySubscription(h.billing.deps, a.o.accountId, read)]);
    expect(await a.state()).toEqual({ state: 'past_due', plan: 'starter', why: null });
  }
  // One letter each, however many applied it at once.
  expect((await mails(h)).filter((s) => s === 'A payment for Calaway Farms failed')).toHaveLength(20);
}, 120_000);

test('a plan moved up takes effect when the provider says so, and records can be added at once', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const sub = await subscribe(h, a.me);
  await h.pool.query('update core.billing set record_count = 5000 where account_id = $1', [a.o.accountId]);
  expect((await billingOf(h.pool, a.o.accountId, () => NOW)).usage).toEqual({ records: 5000, cap: 5000, level: 'full' });
  await h.provider.move(sub, 'farm');
  expect((await a.state()).plan).toBe('starter');            // not until it is told and applied
  await h.billing.drainEvents();
  expect(await a.state()).toMatchObject({ state: 'active', plan: 'farm' });
  expect((await billingOf(h.pool, a.o.accountId, () => NOW)).usage).toEqual({ records: 5000, cap: 25000, level: 'ok' });
});

test('a subscription whose price is no plan of ours leaves the plan as it is, in the open', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const sub = await subscribe(h, a.me, 'farm');
  const seen = logging(h);
  const read = (await h.provider.subscription(sub))!;
  expect(await applySubscription(seen.deps, a.o.accountId, { ...read, plan: null, ends: true })).toBe('active');
  expect(await a.state()).toMatchObject({ state: 'active', plan: 'farm' });
  expect((await billingOf(h.pool, a.o.accountId, () => NOW)).endsOn).toBe('2027-01-07');
  expect(seen.logged.map((l) => l.message)).toEqual(['a subscription has a price that is no plan of ours']);
});

test('a plan stopped with time paid for stays active until then; with none, the account is paused and the owner told', async () => {
  let now = NOW;
  const h = await makeHarness({ now: () => now });
  const a = await account(h);
  const sub = await subscribe(h, a.me);
  await h.provider.stop(sub, 'period');
  await h.billing.drainEvents();
  expect(await billingOf(h.pool, a.o.accountId, () => now)).toMatchObject({ state: 'active', nextPaymentOn: null, endsOn: '2027-01-07' });
  await h.provider.stop(sub, 'now');
  await h.billing.drainEvents();
  expect(await billingOf(h.pool, a.o.accountId, () => now)).toMatchObject({ state: 'active', endsOn: '2027-01-07' });
  // A new plan can be paid for now; the old one ending later does not undo it.
  const again = await subscribe(h, a.me, 'farm');
  expect(again).not.toBe(sub);
  expect(await applySubscription(h.billing.deps, a.o.accountId, (await h.provider.subscription(sub))!)).toBe('active');
  expect(await a.state()).toEqual({ state: 'active', plan: 'farm', why: null });
  // Ended with nothing paid ahead: paused, with one letter.
  now = new Date('2027-03-01T00:00:00Z');
  await h.provider.stop(again, 'now');
  await h.billing.drainEvents();
  expect(await a.state()).toEqual({ state: 'paused', plan: 'farm', why: 'ended' });
  expect(await mails(h)).toEqual(['Calaway Farms is paused']);
  expect(h.mailer.sent.at(-1)!.text).toMatch(/^The plan of Calaway Farms has ended\.\n\nThe account is paused: everyone can still sign in and read, export and print everything, but nothing can be added or changed\. Nothing has been deleted and nothing will be\.\n\nTo carry on, add or update the payment details: http:\/\/localhost:5173\/account\n\n--\n/);
  // Paying again restores it at once.
  await subscribe(h, a.me, 'starter');
  expect(await a.state()).toEqual({ state: 'active', plan: 'starter', why: null });
});

test('a card that fails and is never put right leaves the grace running even when the provider gives up', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const sub = await subscribe(h, a.me);
  await h.provider.fail(sub);
  await h.billing.drainEvents();
  await h.provider.stop(sub, 'now');
  await h.billing.drainEvents();
  expect(await a.state()).toEqual({ state: 'past_due', plan: 'starter', why: null });
  expect(await billingOf(h.pool, a.o.accountId, () => NOW)).toMatchObject({ payBy: '2026-12-21' });
});

test('only the owner; what each state refuses; a provider that is down changes nothing', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  await h.pool.query("update core.users set name = 'Dana Reyes' where id = $1", [a.o.userId]);
  const member = { ...a.me, userId: (await h.invitedMember(a.o.cookie, 'sam@example.com')).userId, email: 'sam@example.com', isOwner: false };
  const only = { code: 'forbidden', message: "Only Dana Reyes, the account's owner, can see the plan and payments." };
  await expect(startCheckout(h.billing.deps, member, { plan: 'starter' })).rejects.toMatchObject(only);
  await expect(openPortal(h.billing.deps, member)).rejects.toMatchObject(only);
  await expect(confirmCheckout(h.billing.deps, member, { checkout: 'sc_1' })).rejects.toMatchObject(only);
  for (const plan of ['gold', '', null, 5]) await expect(startCheckout(h.billing.deps, a.me, { plan })).rejects.toMatchObject({ code: 'invalid', fields: { plan: 'Choose one of the plans' } });
  await expect(openPortal(h.billing.deps, a.me)).rejects.toMatchObject({ code: 'conflict', message: 'This account has no payment details yet. Use Add payment details.' });
  const seen = logging(h);
  const down = { ...seen.deps, provider: { ...h.provider, startCheckout: async () => { throw new ProviderDown('secret detail'); } } as never };
  await expect(startCheckout(down, a.me, { plan: 'starter' })).rejects.toMatchObject({ code: 'busy', message: "The payment provider can't be reached right now. Try again in a moment." });
  expect(seen.logged).toEqual([{ details: { provider: 'standin', message: 'secret detail' }, message: 'the payment provider could not be reached' }]);
  expect((await billingOf(h.pool, a.o.accountId, () => NOW)).waiting).toBe(false);
  await subscribe(h, a.me);
  await expect(startCheckout(h.billing.deps, a.me, { plan: 'farm' })).rejects.toMatchObject({ code: 'conflict', message: 'This account already has payment details. Use Change plan.' });
  expect((await openPortal(h.billing.deps, a.me)).url).toMatch(/\/api\/standin\/portal\/sp_/);
  // The operator's hand: a plan with nothing to pay, a cap of its own, and a pause.
  await setComp(h.billing.deps, a.o.accountId, 'operation', 250_000);
  expect(await billingOf(h.pool, a.o.accountId, () => NOW)).toMatchObject({ state: 'comp', plan: 'operation', usage: { cap: 250000 } });
  await expect(startCheckout(h.billing.deps, a.me, { plan: 'farm' })).rejects.toMatchObject({ code: 'conflict', message: "This account's plan was set for it by Shortline, so there is nothing to pay or change here." });
  await setPaused(h.billing.deps, a.o.accountId, true);
  expect(await a.state()).toMatchObject({ state: 'paused', why: 'operator' });
  await setPaused(h.billing.deps, a.o.accountId, false);
  // A plan Shortline gave is still Shortline's after a pause.
  expect((await a.state()).state).toBe('comp');
});

test('a provider that is down is `busy` from the portal, the page that comes back, and the operator’s reading too', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  await subscribe(h, a.me);
  const busy = { code: 'busy', message: "The payment provider can't be reached right now. Try again in a moment." };
  const throws = async () => { throw new ProviderDown('x'); };
  const down = { ...h.billing.deps, provider: { ...h.provider, openPortal: throws, checkout: throws, subscription: throws } as never };
  await expect(openPortal(down, a.me)).rejects.toMatchObject(busy);
  await expect(confirmCheckout(down, a.me, { checkout: 'sc_1' })).rejects.toMatchObject(busy);
  await setPaused(h.billing.deps, a.o.accountId, true);
  await expect(setPaused(down, a.o.accountId, false)).rejects.toMatchObject(busy);
  expect(await a.state()).toMatchObject({ state: 'paused', why: 'operator' });
});

test('what the operator does: a paused account stays paused when the provider says it is paid; a plan taken away ends the trial', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const sub = await subscribe(h, a.me);
  await setPaused(h.billing.deps, a.o.accountId, true);
  expect(await mails(h)).toEqual(['Calaway Farms is paused']);
  expect(h.mailer.sent.at(-1)!.text).toMatch(/^Shortline has paused Calaway Farms\.\n\nThe account is paused: [^\n]+\n\n--\n/);
  // Paused again, nothing more is sent; the provider telling it is paid does not lift what the operator did.
  await setPaused(h.billing.deps, a.o.accountId, true);
  await h.provider.renew(sub);
  await h.billing.drainEvents();
  expect(await a.state()).toEqual({ state: 'paused', plan: 'starter', why: 'operator' });
  expect(await mails(h)).toEqual(['Calaway Farms is paused']);
  // The operator restores it to what its provider gives, and again with a plan stopped and nothing ahead of it.
  await setPaused(h.billing.deps, a.o.accountId, false);
  expect(await a.state()).toEqual({ state: 'active', plan: 'starter', why: null });
  // Not paused: nothing to restore.
  await setPaused(h.billing.deps, a.o.accountId, false);
  expect((await a.state()).state).toBe('active');
  // A plan given and taken away: with a subscription, what the provider says; without, a trial that has ended.
  await setComp(h.billing.deps, a.o.accountId, 'operation', null);
  expect(await billingOf(h.pool, a.o.accountId, () => NOW)).toMatchObject({ state: 'comp', plan: 'operation', usage: { cap: 100000 } });
  await setComp(h.billing.deps, a.o.accountId, null);
  expect(await a.state()).toEqual({ state: 'active', plan: 'starter', why: null });
  const b = await account(h, 'other@example.com');
  await setComp(h.billing.deps, b.o.accountId, 'farm', 30_000);
  await setComp(h.billing.deps, b.o.accountId, null);
  expect(await b.state()).toEqual({ state: 'paused', plan: 'starter', why: 'trial' });
  expect((await billingOf(h.pool, b.o.accountId, () => NOW)).usage.cap).toBe(5000);
  // Restored with no subscription: a trial while its last day is not past, else it stays paused for its trial.
  await h.pool.query("update core.billing set trial_ends_on = '2026-12-06' where account_id = $1", [b.o.accountId]);
  await setPaused(h.billing.deps, b.o.accountId, false);
  expect(await b.state()).toEqual({ state: 'paused', plan: 'starter', why: 'trial' });
  await h.pool.query("update core.billing set trial_ends_on = '2026-12-07' where account_id = $1", [b.o.accountId]);
  await setPaused(h.billing.deps, b.o.accountId, false);
  expect((await b.state()).state).toBe('trial');
  await setPaused(h.billing.deps, b.o.accountId, true);
  await h.pool.query("update core.billing set trial_ends_on = '2026-12-06' where account_id = $1", [b.o.accountId]);
  await setPaused(h.billing.deps, b.o.accountId, false);
  expect(await b.state()).toEqual({ state: 'paused', plan: 'starter', why: 'trial' });
});

test('the letters about a failing payment and a paused account say what the plan of its Messages table says', () => {
  const base = { publicUrl: 'http://localhost:5173', to: 'dana@example.com', accountName: 'Calaway Farms', plan: 'starter' as const, payBy: '2026-12-21' };
  const rest = 'Nothing changes for now. Update the payment details by 2026-12-21: http://localhost:5173/account\n\nIf it is still unpaid after that day, the account is paused: everything stays where it is and can still be read, exported and printed, but nothing can be added or changed until it is paid.\n\n--\nShortline (http://localhost:5173) sent this to dana@example.com because you are the owner of the Calaway Farms account.';
  expect(paymentLetter({ ...base, when: 'now' })).toEqual({ subject: 'A payment for Calaway Farms failed', text: `The payment for the Starter plan of Calaway Farms did not go through.\n\n${rest}` });
  expect(paymentLetter({ ...base, when: 'day7' })).toEqual({ subject: 'A payment for Calaway Farms is still unpaid', text: `The payment for the Starter plan of Calaway Farms is still unpaid.\n\n${rest}` });
  expect(paymentLetter({ ...base, when: 'day13' })).toEqual({ subject: 'Tomorrow is the last day to pay for Calaway Farms',
    text: `The payment for the Starter plan of Calaway Farms is still unpaid, and tomorrow is the last day.\n\n${rest}` });
  expect(paymentLetter({ ...base, when: 'last' })).toEqual({ subject: 'Today is the last day to pay for Calaway Farms',
    text: `The payment for the Starter plan of Calaway Farms is still unpaid, and today is the last day.\n\n${rest}` });
  const firstLines = { trial: 'The trial of Calaway Farms has ended.', unpaid: 'The payment for Calaway Farms was not put right in time.', ended: 'The plan of Calaway Farms has ended.', operator: 'Shortline has paused Calaway Farms.' } as const;
  for (const why of ['trial', 'unpaid', 'ended', 'operator'] as const) {
    const letter = pausedLetter({ publicUrl: base.publicUrl, to: base.to, accountName: base.accountName, why });
    expect(letter.subject).toBe('Calaway Farms is paused');
    expect(letter.text.startsWith(`${firstLines[why]}\n\nThe account is paused: everyone can still sign in`)).toBe(true);
    // Paying does not lift what Shortline did, so that letter has no link to pay.
    expect(letter.text.includes('To carry on, add or update the payment details: http://localhost:5173/account')).toBe(why !== 'operator');
  }
});

/** Holds the stand-in's `startCheckout` until a test opens the gate, counting the calls that reached it. */
function gateCheckouts(h: Harness) {
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  const calls = { n: 0 };
  const real = h.provider.startCheckout.bind(h.provider);
  h.provider.startCheckout = async (r) => { calls.n += 1; await gate; return real(r); };
  return { open, calls };
}

test('two checkouts begun at the same moment make one session at the provider and the other is told to wait', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const held = gateCheckouts(h);
  const first = startCheckout(h.billing.deps, a.me, { plan: 'starter' });
  await vi.waitFor(() => expect(held.calls.n).toBe(1));
  await expect(startCheckout(h.billing.deps, a.me, { plan: 'farm' })).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('has not confirmed yet') });
  expect(held.calls.n).toBe(1);
  held.open();
  const { url } = await first;
  expect((await h.pool.query('select checkout_id from core.billing where account_id = $1', [a.o.accountId])).rows).toEqual([{ checkout_id: idOf(url) }]);
  expect((await h.pool.query("select count(*)::int as n from core.standin where kind = 'checkout'")).rows).toEqual([{ n: 1 }]);
});

test('checkouts begun together on twenty accounts leave exactly one page that can be paid, the one of the answer that came last', async () => {
  const h = await makeHarness({ now: () => NOW });
  for (let run = 0; run < 20; run += 1) {
    const a = await account(h, `twice${run}@example.com`);
    const results = await Promise.allSettled([startCheckout(h.billing.deps, a.me, { plan: 'starter' }), startCheckout(h.billing.deps, a.me, { plan: 'starter' })]);
    expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
    // Whatever order they met in, one page at most can be paid, and it is the one the account's claim holds.
    const open: string[] = [];
    for (const id of await checkoutsOf(h, a.o.accountId)) if ((await h.provider.checkout(id))!.open) open.push(id);
    expect(open).toEqual([(await claimOf(h, a.o.accountId)).checkout_id]);
  }
}, 120_000);

test('a checkout the provider could not begin gives the claim back, and a new try is not held back', async () => {
  const h = await makeHarness({ now: () => NOW });
  const down = { ...h.billing.deps, provider: providerWith(h, { startCheckout: async () => { throw new ProviderDown('x'); } }) };
  const b = await account(h, 'other@example.com');
  await expect(startCheckout(down, b.me, { plan: 'farm' })).rejects.toMatchObject({ code: 'busy' });
  expect(await claimOf(h, b.o.accountId)).toEqual({ checkout_id: null, checkout_at: null });
  expect((await billingOf(h.pool, b.o.accountId, () => NOW)).waiting).toBe(false);
  expect(await startCheckout(h.billing.deps, b.me, { plan: 'farm' })).toMatchObject({ url: expect.any(String) });
});

test('one active subscription replacing another is logged with both ids', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const old = await subscribe(h, a.me);
  const c = await h.provider.startCheckout({ accountId: a.o.accountId, plan: 'farm', email: a.me.email, customerId: null,
    successUrl: `http://localhost:5173/account?checkout=${CHECKOUT_MARK}`, cancelUrl: 'http://localhost:5173/account?left=1', trialEnd: null, expiresAt: after(CHECKOUT_OPEN_MINUTES) });
  await h.provider.pay(c.id);
  const next = (await h.provider.checkout(c.id))!.subscriptionId!;
  const seen = logging(h);
  await applySubscription(seen.deps, a.o.accountId, (await h.provider.subscription(next))!);
  expect(seen.logged).toEqual([{ details: { oldSubscriptionId: old, subscriptionId: next }, message: 'one active subscription replaced another; the old one may still be billing' }]);
});

test('an account Shortline paused cannot add payment details', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  await setPaused(h.billing.deps, a.o.accountId, true);
  await expect(startCheckout(h.billing.deps, a.me, { plan: 'starter' })).rejects.toMatchObject({ code: 'forbidden', message: pausedRefusal({ owner: true }, 'operator') });
  expect((await h.pool.query("select count(*)::int as n from core.standin where kind = 'checkout'")).rows).toEqual([{ n: 0 }]);
});

test('a plan given by the operator comes back after a pause and a restore, with its cap', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  await setComp(h.billing.deps, a.o.accountId, 'farm', 30_000);
  await setPaused(h.billing.deps, a.o.accountId, true);
  expect(await a.state()).toEqual({ state: 'paused', plan: 'farm', why: 'operator' });
  await setPaused(h.billing.deps, a.o.accountId, false);
  expect(await a.state()).toEqual({ state: 'comp', plan: 'farm', why: null });
  expect((await billingOf(h.pool, a.o.accountId, () => NOW)).usage.cap).toBe(30_000);
  // Taken away while paused, it is gone for good.
  await setPaused(h.billing.deps, a.o.accountId, true);
  await setComp(h.billing.deps, a.o.accountId, null);
  expect(await a.state()).toEqual({ state: 'paused', plan: 'starter', why: 'operator' });
  await setPaused(h.billing.deps, a.o.accountId, false);
  // Its trial's last day is today, so it is a trial again, on the trial's plan and cap.
  expect(await a.state()).toEqual({ state: 'trial', plan: 'starter', why: null });
  expect((await billingOf(h.pool, a.o.accountId, () => NOW)).usage.cap).toBe(5000);
});

test('a plan given by the operator is remembered through a pause in the account’s own row, however long the pause', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const remembered = async () => (await h.pool.query<{ was_comp: boolean }>('select was_comp from core.billing where account_id = $1', [a.o.accountId])).rows[0]!.was_comp;
  await setComp(h.billing.deps, a.o.accountId, 'farm', 30_000);
  expect(await remembered()).toBe(false);
  await setPaused(h.billing.deps, a.o.accountId, true);
  expect(await remembered()).toBe(true);
  // Nothing of it is a notice, which the clock removes after 400 days.
  expect((await h.pool.query('select count(*)::int as n from core.billing_notices where account_id = $1', [a.o.accountId])).rows).toEqual([{ n: 0 }]);
  // While it is paused the provider says a plan of the account's is active: the plan and cap Shortline gave are kept.
  const sub = await subscribeElsewhere(h, a.o.accountId);
  expect(await applySubscription(h.billing.deps, a.o.accountId, (await h.provider.subscription(sub))!)).toBe('paused');
  expect(await a.state()).toEqual({ state: 'paused', plan: 'farm', why: 'operator' });
  expect((await billingOf(h.pool, a.o.accountId, () => NOW)).usage.cap).toBe(30_000);
  expect((await h.pool.query('select subscription_id from core.billing where account_id = $1', [a.o.accountId])).rows).toEqual([{ subscription_id: sub }]);
  await setPaused(h.billing.deps, a.o.accountId, false);
  expect(await a.state()).toEqual({ state: 'comp', plan: 'farm', why: null });
  expect((await billingOf(h.pool, a.o.accountId, () => NOW)).usage.cap).toBe(30_000);
  expect(await remembered()).toBe(false);
  // Given again while paused, it is comp at once and nothing is left to remember.
  await setPaused(h.billing.deps, a.o.accountId, true);
  await setComp(h.billing.deps, a.o.accountId, 'operation');
  expect([await a.state(), await remembered()]).toEqual([{ state: 'comp', plan: 'operation', why: null }, false]);
});

test('a pause that tells nobody queues no letter; an operator’s pause or plan ends a payment page that was open', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const open = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'starter' })).url);
  await setPaused(h.billing.deps, a.o.accountId, true, { tell: false });
  expect(await a.state()).toEqual({ state: 'paused', plan: 'starter', why: 'operator' });
  expect((await h.pool.query('select count(*)::int as n from core.mail where account_id = $1 and kind = $2', [a.o.accountId, 'paused'])).rows).toEqual([{ n: 0 }]);
  expect(await mails(h)).toEqual([]);
  // The page begun before the pause can no longer be paid, so a paused account is not charged.
  expect(await h.provider.checkout(open)).toMatchObject({ open: false, paid: false });
  expect(await claimOf(h, a.o.accountId)).toEqual({ checkout_id: null, checkout_at: null });
  const b = await account(h, 'other@example.com');
  const theirs = idOf((await startCheckout(h.billing.deps, b.me, { plan: 'starter' })).url);
  await setComp(h.billing.deps, b.o.accountId, 'farm');
  expect(await h.provider.checkout(theirs)).toMatchObject({ open: false, paid: false });
  // A provider that cannot be asked does not stop the operator: the pause stands, and the failure is logged.
  const c = await account(h, 'third@example.com');
  const kept = idOf((await startCheckout(h.billing.deps, c.me, { plan: 'starter' })).url);
  const seen = logging(h);
  await setPaused({ ...seen.deps, provider: providerWith(h, { checkout: async () => { throw new ProviderDown('x'); } }) }, c.o.accountId, true);
  expect((await c.state()).why).toBe('operator');
  expect((await claimOf(h, c.o.accountId)).checkout_id).toBe(kept);
  expect(seen.logged.map((l) => l.message)).toEqual(['the payment provider could not be reached']);
});

test('a subscription with a price that is no plan of ours is not taken as the plan of an account that has none', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const sub = (await h.provider.subscription(await subscribeElsewhere(h, a.o.accountId)))!;
  const seen = logging(h);
  expect(await applySubscription(seen.deps, a.o.accountId, { ...sub, plan: null })).toBe('trial');
  expect(await a.state()).toEqual({ state: 'trial', plan: 'starter', why: null });
  expect((await h.pool.query('select subscription_id, customer_id from core.billing where account_id = $1', [a.o.accountId])).rows).toEqual([{ subscription_id: null, customer_id: null }]);
  expect(seen.logged).toEqual([{ details: { subscriptionId: sub.id }, message: 'a subscription has a price that is no plan of ours' }]);
});

test('an event for a new subscription of a customer the account already has finds the account by that customer', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const old = await subscribe(h, a.me);
  await h.billing.drainEvents();
  await h.provider.stop(old, 'now');
  await h.billing.drainEvents();
  const { customer_id: customerId } = (await h.pool.query<{ customer_id: string; subscription_id: string | null }>('select customer_id, subscription_id from core.billing where account_id = $1', [a.o.accountId])).rows[0]!;
  // The same customer pays again at the provider, and the only thing told is about the new subscription, not its checkout.
  h.provider.silent = true;
  const c = await h.provider.startCheckout({ accountId: a.o.accountId, plan: 'farm', email: a.me.email, customerId,
    successUrl: `http://localhost:5173/account?checkout=${CHECKOUT_MARK}`, cancelUrl: 'http://localhost:5173/account?left=1', trialEnd: null, expiresAt: after(CHECKOUT_OPEN_MINUTES) });
  await h.provider.pay(c.id);
  const next = (await h.provider.checkout(c.id))!.subscriptionId!;
  const raw = Buffer.from(JSON.stringify({ id: 'se_next', type: 'subscription.updated', subscriptionId: next, checkoutId: null }));
  await receiveEvent(h.billing.deps, raw, signatureFor(raw, 'standin-secret', NOW));
  expect(await h.billing.drainEvents()).toBe(1);
  expect(await a.state()).toEqual({ state: 'active', plan: 'farm', why: null });
  expect((await h.pool.query('select subscription_id, customer_id from core.billing where account_id = $1', [a.o.accountId])).rows).toEqual([{ subscription_id: next, customer_id: customerId }]);
  // A customer no account has: the event waits for its account, as before.
  const b = await account(h, 'other@example.com');
  const stray = await subscribeElsewhere(h, b.o.accountId);
  const raw2 = Buffer.from(JSON.stringify({ id: 'se_stray', type: 'subscription.updated', subscriptionId: stray, checkoutId: null }));
  await receiveEvent(h.billing.deps, raw2, signatureFor(raw2, 'standin-secret', NOW));
  expect(await h.billing.drainEvents()).toBe(0);
  expect((await b.state()).state).toBe('trial');
});

test('an event the provider cannot answer for holds the others for one pass at most, and is never given up for that', async () => {
  let now = NOW;
  const h = await makeHarness({ now: () => now });
  const [a, b] = [await account(h), await account(h, 'other@example.com')];
  const subA = await subscribe(h, a.me);
  const subB = await subscribe(h, b.me);
  await h.billing.drainEvents();
  h.provider.silent = true;
  await h.provider.fail(subB);
  const seen = logging(h);
  const real = h.provider.subscription.bind(h.provider);
  const broken = { ...seen.deps, provider: providerWith(h, { subscription: async (id: string) => { if (id === subA) throw new ProviderDown('unreadable'); return real(id); } }) };
  const send = async (id: string, subscriptionId: string, at: Date) => {
    const raw = Buffer.from(JSON.stringify({ id, type: 'subscription.updated', subscriptionId, checkoutId: null }));
    await receiveEvent({ ...h.billing.deps, now: () => at }, raw, signatureFor(raw, 'standin-secret', at));
  };
  await send('se_bad', subA, new Date(NOW.getTime() - 3_600_000));
  await send('se_good', subB, NOW);
  // The older one fails and ends its pass; the next pass begins with what has not been tried, so the good one is applied.
  expect(await applyEvents(broken)).toBe(0);
  expect((await b.state()).state).toBe('active');
  expect(await applyEvents(broken)).toBe(1);
  expect((await b.state()).state).toBe('past_due');
  // From then on the one that fails is tried last, so one that comes later is applied in the pass that first sees it.
  await h.provider.fix(subB);
  await send('se_later', subB, NOW);
  expect(await applyEvents(broken)).toBe(1);
  expect((await b.state()).state).toBe('active');
  // Days on it is still waiting, and is applied when the provider answers for it.
  now = new Date(NOW.getTime() + 5 * 86_400_000);
  expect(await applyEvents(broken)).toBe(0);
  expect((await h.pool.query("select applied_at, note from core.payment_events where id = 'se_bad'")).rows).toEqual([{ applied_at: null, note: 'the provider could not be asked' }]);
  expect(seen.logged.filter((l) => l.message.includes('given up'))).toEqual([]);
  expect(await h.billing.drainEvents()).toBe(1);
});

test('an event that cannot be applied though the provider answered is left for a day, holding nothing, and then given up', async () => {
  let now = NOW;
  const h = await makeHarness({ now: () => now });
  const [a, b] = [await account(h), await account(h, 'other@example.com')];
  const subA = await subscribe(h, a.me);
  const subB = await subscribe(h, b.me);
  await h.billing.drainEvents();
  h.provider.silent = true;
  await h.provider.fail(subB);
  // The provider answers for the first account's plan (it now ends with what is paid), and the database refuses what it says.
  await h.provider.stop(subA, 'period');
  await h.pool.query(`alter table core.billing add constraint refused_in_test check (account_id <> '${a.o.accountId}' or not ends) not valid`);
  const seen = logging(h);
  const send = async (id: string, subscriptionId: string, at: Date) => {
    const raw = Buffer.from(JSON.stringify({ id, type: 'subscription.updated', subscriptionId, checkoutId: null }));
    await receiveEvent({ ...h.billing.deps, now: () => at }, raw, signatureFor(raw, 'standin-secret', at));
  };
  await send('se_bad', subA, new Date(NOW.getTime() - 3_600_000));
  await send('se_good', subB, NOW);
  // Young: tried, logged and left, and the good one is applied in the same pass.
  expect(await applyEvents(seen.deps)).toBe(1);
  expect((await b.state()).state).toBe('past_due');
  expect((await h.pool.query("select applied_at from core.payment_events where id = 'se_bad'")).rows).toEqual([{ applied_at: null }]);
  expect(seen.logged.map((l) => l.message)).toEqual(['a delivery from the payment provider could not be applied']);
  // A day after it was received it is given up, once, in the open.
  now = new Date(NOW.getTime() + 23 * 3_600_000 + 1);
  expect(await applyEvents(seen.deps)).toBe(1);
  expect((await h.pool.query("select note from core.payment_events where id = 'se_bad'")).rows).toEqual([{ note: 'given up' }]);
  expect(seen.logged.filter((l) => l.message === 'a delivery from the payment provider could not be applied and was given up')).toHaveLength(1);
  expect(await applyEvents(seen.deps)).toBe(0);
});

test('the way back unpaid ends a checkout only when its marker is the account’s present one', async () => {
  let now = NOW;
  const h = await makeHarness({ now: () => now });
  const a = await account(h);
  const first = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'starter' })).url);
  const stale = await markOf(h, first);
  now = after(10);
  const second = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'farm' })).url);
  const present = await markOf(h, second);
  expect(present).not.toBe(stale);
  // A tab left open on the first page, its link pressed late: the second page is not ended.
  for (const mark of [stale, undefined, '', 'x']) {
    await leaveCheckout(h.billing.deps, a.me, mark);
    expect([mark, (await h.provider.checkout(second))!.open, (await claimOf(h, a.o.accountId)).checkout_id]).toEqual([mark, true, second]);
  }
  await leaveCheckout(h.billing.deps, a.me, present);
  expect(await h.provider.checkout(second)).toMatchObject({ open: false });
  expect(await claimOf(h, a.o.accountId)).toEqual({ checkout_id: null, checkout_at: null });
});

test('a plan given by Shortline that gains a subscription that charges is logged', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const l = logging(h);
  const id = idOf((await startCheckout(l.deps, a.me, { plan: 'farm' })).url);
  // The provider was down when the operator gave the plan, so the open page was not ended.
  await setComp({ ...l.deps, provider: providerWith(h, { checkout: async () => { throw new ProviderDown('x'); } }) }, a.o.accountId, 'starter');
  h.provider.silent = true;
  await h.provider.pay(id);
  l.logged.length = 0;
  await confirmCheckout(l.deps, a.me, { checkout: id });
  expect(await a.state()).toMatchObject({ state: 'comp' });
  expect(l.logged.map((e) => e.message)).toContain('a plan given by Shortline now has a subscription that charges');
});

test('presses of Add payment details are limited to ten an hour for an account, with a plain refusal; other accounts are not held', async () => {
  let now = NOW;
  const h = await makeHarness({ now: () => now });
  const a = await account(h);
  const b = await account(h, 'other@example.com');
  for (let i = 0; i < 10; i += 1) await startCheckout(h.billing.deps, a.me, { plan: i % 2 ? 'farm' : 'starter' });
  const before = await checkoutsOf(h, a.o.accountId);
  await expect(startCheckout(h.billing.deps, a.me, { plan: 'farm' })).rejects.toMatchObject({ code: 'rate_limited', message: 'Too many tries to add payment details in the last hour. Try again later.' });
  expect(await checkoutsOf(h, a.o.accountId)).toEqual(before);
  await startCheckout(h.billing.deps, b.me, { plan: 'starter' });
  now = after(61);
  await startCheckout(h.billing.deps, a.me, { plan: 'farm' });
  expect(await checkoutsOf(h, a.o.accountId)).toHaveLength(11);
});
