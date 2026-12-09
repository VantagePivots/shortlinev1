import { addDays } from '@shortline/shared/dates';
import { BILLING_LOCK, billingTick } from '../src/billing/clock.js';
import { ProviderDown } from '../src/billing/provider.js';
import { confirmCheckout, setComp, startCheckout } from '../src/billing/service.js';
import { qualified } from '../src/tenant/names.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
const DAY = 86_400_000;
/** A moment of a UTC day: `ms` after its first moment (noon by default). */
const on = (day: string, ms = DAY / 2) => new Date(Date.parse(`${day}T00:00:00Z`) + ms);
const LAST_MOMENT = DAY - 1;
/** A new account; `endTrial` ends its trial on the day of 2026-12-07, the day the tests that are not about the trial start on, so a plan paid for is paid for at once. */
async function account(h: Harness, email = 'dana@example.com', endTrial = false) {
  const o = await h.signUpVerified(email, 'Calaway Farms');
  if (endTrial) await h.pool.query("update core.billing set trial_ends_on = '2026-12-07' where account_id = $1", [o.accountId]);
  const me = { userId: o.userId, email, accountId: o.accountId, accountName: 'Calaway Farms', isOwner: true };
  const row = async () => (await h.pool.query<{ state: string; why: string | null; last: string; since: Date | null; paid: Date | null }>(
    'select state, paused_why as why, trial_ends_on::text as last, past_due_since as since, paid_through as paid from core.billing where account_id = $1', [o.accountId])).rows[0]!;
  return { o, me, row };
}
const tickAt = (h: Harness, at: Date, accountId?: string) => billingTick({ ...h.billing.deps, now: () => at }, accountId ? { accountId } : undefined);
const subjects = async (h: Harness) => { await h.mail.drain(); return h.mailer.sent.map((m) => m.subject).filter((s) => s !== 'Verify your email address'); };
async function subscribe(h: Harness, me: Parameters<typeof startCheckout>[1]) {
  const id = (await startCheckout(h.billing.deps, me, { plan: 'starter' })).url.split('/').at(-1)!;
  await h.provider.pay(id);
  await confirmCheckout(h.billing.deps, me, { checkout: id });
  return (await h.provider.checkout(id))!.subscriptionId!;
}

test('a trial: one email at 7 days left and one at 1, however often the clock runs, then paused once its last day is past, with one more', async () => {
  const h = await makeHarness();
  const a = await account(h);
  const last = (await a.row()).last;
  expect(await tickAt(h, on(addDays(last, -8)))).toMatchObject({ reminded: 0, paused: 0 });
  expect(await tickAt(h, on(addDays(last, -7)))).toMatchObject({ reminded: 1 });
  expect(await tickAt(h, on(addDays(last, -7), DAY / 2 + 60_000))).toMatchObject({ reminded: 0 });
  expect(await tickAt(h, on(addDays(last, -3)))).toMatchObject({ reminded: 0 });
  expect(await tickAt(h, on(addDays(last, -1), 0))).toMatchObject({ reminded: 1 });
  expect(await tickAt(h, on(last, 0))).toMatchObject({ reminded: 0, paused: 0 });
  expect(await tickAt(h, on(last, LAST_MOMENT))).toMatchObject({ reminded: 0, paused: 0 });
  expect((await a.row()).state).toBe('trial');
  expect(await tickAt(h, on(addDays(last, 1), 0))).toMatchObject({ paused: 1 });
  expect(await tickAt(h, on(addDays(last, 6)))).toMatchObject({ paused: 0 });
  expect(await a.row()).toMatchObject({ state: 'paused', why: 'trial' });
  expect(await subjects(h)).toEqual(['Your Shortline trial ends in 7 days', 'Your Shortline trial ends tomorrow', 'Calaway Farms is paused']);
  const first = h.mailer.sent.find((m) => m.subject === 'Your Shortline trial ends in 7 days')!.text;
  expect(first).toMatch(/^The trial of Calaway Farms ends on \d{4}-\d{2}-\d{2}\. To carry on after that day, add payment details: http:\/\/localhost:5173\/account\n\nThe Starter plan is \$29 a month for up to 5,000 records, with as many people as you like\.\n\nIf you do nothing, the account is paused after that day: everything stays where it is and can still be read, exported and printed, and adding payment details brings it back\.\n\n--\n/);
  expect(h.mailer.sent.at(-1)!.text).toMatch(/^The trial of Calaway Farms has ended\./);
});

test('a server that was down over day 7 sends the reminder that is due now, never two; one down until the last day says so with today', async () => {
  const h = await makeHarness();
  const [a, b] = [await account(h), await account(h, 'late@example.com')];
  const last = (await a.row()).last;
  await h.pool.query('update core.billing set trial_ends_on = $2 where account_id = $1', [b.o.accountId, addDays(last, 5)]);
  expect(await tickAt(h, on(addDays(last, -1)), a.o.accountId)).toMatchObject({ reminded: 1 });
  expect(await subjects(h)).toEqual(['Your Shortline trial ends tomorrow']);
  expect(await tickAt(h, on(addDays(last, 5)), b.o.accountId)).toMatchObject({ reminded: 1, paused: 0 });
  expect(await subjects(h)).toEqual(['Your Shortline trial ends tomorrow', 'Your Shortline trial ends today']);
  expect(h.mailer.sent.at(-1)!.text).toMatch(/^The trial of Calaway Farms ends today\. To carry on after today, add payment details: http:\/\/localhost:5173\/account\n\n/);
  expect(await tickAt(h, on(addDays(last, 5), LAST_MOMENT), b.o.accountId)).toMatchObject({ reminded: 0 });
});

test('a failing payment: reminders on day 7 and day 13, paused the day after its last day; put right on day 10, it is active and reminded no more', async () => {
  let now = new Date('2026-12-07T15:00:00Z');
  const h = await makeHarness({ now: () => now });
  const [a, b] = [await account(h, undefined, true), await account(h, 'paid@example.com', true)];
  const subs = [await subscribe(h, a.me), await subscribe(h, b.me)];
  for (const s of subs) await h.provider.fail(s);
  await h.billing.drainEvents();
  const sinceDay = (await a.row()).since!.toISOString().slice(0, 10);
  const at = async (day: number, ms = DAY / 2) => { now = on(addDays(sinceDay, day), ms); return tickAt(h, now); };
  expect(await at(6)).toMatchObject({ reminded: 0 });
  expect(await at(7, 0)).toMatchObject({ reminded: 2 });
  expect(await at(8)).toMatchObject({ reminded: 0 });
  await at(10);
  await h.provider.fix(subs[1]!);
  await h.billing.drainEvents();
  expect((await b.row()).state).toBe('active');
  expect(await at(13, 0)).toMatchObject({ reminded: 1 });
  expect(await at(14, LAST_MOMENT)).toMatchObject({ paused: 0 });
  expect(await at(15, 0)).toMatchObject({ paused: 1 });
  expect([await a.row(), (await b.row()).state]).toEqual([expect.objectContaining({ state: 'paused', why: 'unpaid' }), 'active']);
  await h.mail.drain();
  const mine = h.mailer.sent.filter((m) => m.to === 'dana@example.com' && m.subject !== 'Verify your email address').map((m) => m.subject);
  expect(mine).toEqual(['A payment for Calaway Farms failed', 'A payment for Calaway Farms is still unpaid', 'Tomorrow is the last day to pay for Calaway Farms', 'Calaway Farms is paused']);
  expect(h.mailer.sent.at(-1)!.text).toMatch(/^The payment for Calaway Farms was not put right in time\./);
  // Paid after all, it is restored at once.
  await h.provider.fix(subs[0]!);
  await h.billing.drainEvents();
  expect((await a.row()).state).toBe('active');
});

test('a payment reminder that is late, first sent on the last day to pay, says today', async () => {
  let now = new Date('2026-12-07T15:00:00Z');
  const h = await makeHarness({ now: () => now });
  const a = await account(h, undefined, true);
  await h.provider.fail(await subscribe(h, a.me));
  await h.billing.drainEvents();
  const sinceDay = (await a.row()).since!.toISOString().slice(0, 10);
  now = on(addDays(sinceDay, 14));
  expect(await tickAt(h, now)).toMatchObject({ reminded: 1 });
  await h.mail.drain();
  const sent = h.mailer.sent.at(-1)!;
  expect(sent.subject).toBe('Today is the last day to pay for Calaway Farms');
  expect(sent.text).toMatch(/^The payment for the Starter plan of Calaway Farms is still unpaid, and today is the last day\.\n\n/);
  expect(await tickAt(h, now)).toMatchObject({ reminded: 0 });
});

test('a plan that was stopped is paused once its paid time is over, and not a moment before; so is one stopped before it began', async () => {
  let now = new Date('2026-12-07T15:00:00Z');
  const h = await makeHarness({ now: () => now });
  const [a, b] = [await account(h, undefined, true), await account(h, 'early@example.com')];
  await h.provider.stop(await subscribe(h, a.me), 'period');
  // The other gives a card with two weeks of its trial left, and stops the plan before its first payment.
  await h.pool.query("update core.billing set trial_ends_on = '2026-12-20' where account_id = $1", [b.o.accountId]);
  await h.provider.stop(await subscribe(h, b.me), 'period');
  await h.billing.drainEvents();
  const paid = (await a.row()).paid!.getTime();
  now = new Date(paid - 1);
  expect(await tickAt(h, now, a.o.accountId)).toMatchObject({ paused: 0 });
  now = new Date(paid);
  expect(await tickAt(h, now, a.o.accountId)).toMatchObject({ paused: 1 });
  expect(await a.row()).toMatchObject({ state: 'paused', why: 'ended' });
  // A plan stopped before its first payment: its paid time is the trial's end, the first moment of the day after its last day.
  const starts = Date.parse('2026-12-21T00:00:00Z');
  expect((await b.row()).paid!.getTime()).toBe(starts);
  expect(await tickAt(h, new Date(starts - 1), b.o.accountId)).toMatchObject({ paused: 0 });
  expect((await b.row()).state).toBe('active');
  expect(await tickAt(h, new Date(starts), b.o.accountId)).toMatchObject({ paused: 1 });
  expect(await b.row()).toMatchObject({ state: 'paused', why: 'ended' });
});

test('an active account past its paid day is read again from the provider: a renewal never told is found, and so is an end', async () => {
  let now = new Date('2026-12-07T15:00:00Z');
  const h = await makeHarness({ now: () => now });
  const [a, b] = [await account(h, undefined, true), await account(h, 'gone@example.com', true)];
  const [renewed, ended] = [await subscribe(h, a.me), await subscribe(h, b.me)];
  h.provider.silent = true;
  await h.provider.renew(renewed);
  await h.provider.stop(ended, 'now');
  now = new Date('2027-01-08T15:00:01Z');                     // a day and a second past the paid day
  expect(await tickAt(h, now)).toMatchObject({ reread: 2 });
  expect((await a.row()).paid!.toISOString()).toBe('2027-02-07T15:00:00.000Z');
  expect(await b.row()).toMatchObject({ state: 'paused', why: 'ended' });
  expect(await tickAt(h, now)).toMatchObject({ reread: 0 });
});

test('a provider that cannot be reached leaves the account for the next tick', async () => {
  let now = new Date('2026-12-07T15:00:00Z');
  const h = await makeHarness({ now: () => now });
  const a = await account(h, undefined, true);
  await subscribe(h, a.me);
  now = new Date('2027-01-08T15:00:01Z');
  const errors: string[] = [];
  const down = Object.assign(Object.create(h.provider) as typeof h.provider, {
    subscription: async () => { throw new (await import('../src/billing/provider.js')).ProviderDown('no answer'); },
  });
  const deps = { ...h.billing.deps, provider: down, now: () => now, log: { warn: () => undefined, error: (_d: object, m: string) => { errors.push(m); } } };
  expect(await billingTick(deps)).toMatchObject({ reread: 0, paused: 0 });
  expect(errors).toEqual(['the payment provider could not be reached']);
  expect((await a.row()).state).toBe('active');
});

test('the nightly recount takes each account once a day, corrects drift and reports it', async () => {
  const h = await makeHarness();
  const a = await account(h);
  await h.pool.query('update core.billing set record_count = 7 where account_id = $1', [a.o.accountId]);
  const at = new Date();
  expect(await tickAt(h, at)).toMatchObject({ recounted: 1, drift: 7 });
  expect(await tickAt(h, new Date(at.getTime() + DAY - 1))).toMatchObject({ recounted: 0 });
  expect(await tickAt(h, new Date(at.getTime() + DAY + 1))).toMatchObject({ recounted: 1, drift: 0 });
  expect((await h.pool.query('select record_count::int as n from core.billing')).rows).toEqual([{ n: 0 }]);
});

test('a recount that loses a race with a delete is skipped and logged, and the other accounts are counted all the same', async () => {
  const h = await makeHarness();
  const [a, b] = [await account(h), await account(h, 'other@example.com')];
  const app = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: a.o.cookie }, payload: { name: 'Shop' } })).json().id as string;
  const table = (await h.app.inject({ method: 'POST', url: `/api/apps/${app}/tables`, headers: { cookie: a.o.cookie }, payload: { name: 'Machines' } })).json().id as string;
  await h.pool.query('update core.billing set record_count = 4 where account_id = any($1)', [[a.o.accountId, b.o.accountId]]);
  const warned: string[] = [];
  const deps = { ...h.billing.deps, log: { warn: (_d: object, m: string) => { warned.push(m); }, error: () => undefined } };
  // The gate: another connection holds a table of the first account, so its recount cannot count it.
  const gate = await h.pool.connect();
  try {
    await gate.query('begin');
    await gate.query(`lock table ${qualified(a.o.accountId, table)} in access exclusive mode`);
    await h.limitStatements(400);
    expect(await billingTick(deps)).toMatchObject({ recounted: 1, drift: 4 });
  } finally {
    await gate.query('rollback');
    gate.release();
    await h.limitStatements(null);
  }
  expect(warned.filter((m) => m.includes('skipped'))).toEqual(['the nightly recount of an account was skipped']);
  expect((await h.pool.query('select account_id, record_count::int as n, recounted_at is not null as done from core.billing order by n')).rows)
    .toEqual(expect.arrayContaining([{ account_id: b.o.accountId, n: 0, done: true }, { account_id: a.o.accountId, n: 4, done: false }]));
  // The next tick takes it.
  expect(await billingTick(deps)).toMatchObject({ recounted: 1, drift: 4 });
});

test('two clocks at once: one does the work; a comp account is left alone; a tick for one account touches no other', async () => {
  const h = await makeHarness();
  const [a, b] = [await account(h), await account(h, 'comp@example.com')];
  await setComp(h.billing.deps, b.o.accountId, 'farm');
  const late = on(addDays((await a.row()).last, 1), 0);
  const holder = await h.pool.connect();
  try {
    await holder.query('select pg_advisory_lock($1)', [BILLING_LOCK]);
    expect(await tickAt(h, late)).toBeNull();
    // Named, it runs without the lock and for that account only.
    expect(await tickAt(h, late, b.o.accountId)).toMatchObject({ paused: 0, reminded: 0 });
    expect((await a.row()).state).toBe('trial');
  } finally {
    await holder.query('select pg_advisory_unlock($1)', [BILLING_LOCK]);
    holder.release();
  }
  expect(await tickAt(h, late)).toMatchObject({ paused: 1 });
  expect([(await a.row()).state, (await b.row()).state]).toEqual(['paused', 'comp']);
  const dev = await h.app.inject({ method: 'POST', url: '/api/dev/billing/tick', payload: { accountId: a.o.accountId, now: late.toISOString() } });
  expect([dev.statusCode, dev.json()]).toEqual([200, { changed: 0 }]);
  expect((await h.app.inject({ method: 'POST', url: '/api/dev/billing/tick', payload: { accountId: 'x', now: 'soon' } })).statusCode).toBe(422);
  // The lock is free again afterwards.
  expect(await tickAt(h, late)).not.toBeNull();
});

test('what is no longer needed goes: sent mail after 30 days, applied events after 90, notices after 400', async () => {
  const h = await makeHarness();
  const a = await account(h);
  const at = new Date();
  const ago = (days: number) => new Date(at.getTime() - days * DAY);
  await h.mail.drain();
  await h.pool.query("update core.mail set sent_at = $1 where status = 'sent'", [ago(31)]);
  await h.pool.query("insert into core.payment_events (id, type, received_at, applied_at) values ('old', 't', $1, $1), ('new', 't', $2, $2), ('open', 't', $1, null)", [ago(91), ago(89)]);
  await h.pool.query("insert into core.billing_notices (account_id, kind, key, sent_at) values ($1, 'trial7', 'x', $2), ($1, 'trial1', 'y', $3)", [a.o.accountId, ago(401), ago(399)]);
  await tickAt(h, at);
  expect((await h.pool.query("select count(*)::int as n from core.mail where status = 'sent'")).rows).toEqual([{ n: 0 }]);
  expect((await h.pool.query('select id from core.payment_events order by id')).rows).toEqual([{ id: 'new' }, { id: 'open' }]);
  expect((await h.pool.query('select key from core.billing_notices')).rows).toEqual([{ key: 'y' }]);
});

/** A failing payment on a paid plan, and the day it failed. */
async function failing(h: Harness, email?: string) {
  const a = await account(h, email, true);
  const sub = await subscribe(h, a.me);
  await h.provider.fail(sub);
  await h.billing.drainEvents();
  return { a, sub, sinceDay: (await a.row()).since!.toISOString().slice(0, 10) };
}
const errorsOf = (h: Harness, now: () => Date, over: Partial<typeof h.provider> = {}) => {
  const errors: string[] = [];
  return { errors, deps: { ...h.billing.deps, provider: Object.assign(Object.create(h.provider) as typeof h.provider, over), now,
    log: { warn: () => undefined, error: (_d: object, m: string) => { errors.push(m); } } } };
};

test('a payment put right whose event was lost is not paused on day 15: the provider is asked first, and what it says is applied', async () => {
  let now = new Date('2026-12-07T15:00:00Z');
  const h = await makeHarness({ now: () => now });
  const [paid, unpaid, over] = [await failing(h), await failing(h, 'unpaid@example.com'), await failing(h, 'over@example.com')];
  // Nothing more is told: one card is put right, one plan is ended by the provider, one stays as it was.
  h.provider.silent = true;
  await h.provider.fix(paid.sub);
  await h.provider.stop(over.sub, 'now');
  now = on(addDays(paid.sinceDay, 15), 0);
  expect(await tickAt(h, now)).toMatchObject({ paused: 2 });
  expect(await paid.a.row()).toMatchObject({ state: 'active', why: null, since: null });
  expect(await unpaid.a.row()).toMatchObject({ state: 'paused', why: 'unpaid' });
  expect(await over.a.row()).toMatchObject({ state: 'paused', why: 'unpaid' });
  // The plan that ended is no longer the account's: paying again begins a new one.
  expect((await h.pool.query('select subscription_id from core.billing where account_id = $1', [over.a.o.accountId])).rows).toEqual([{ subscription_id: null }]);
  await h.mail.drain();
  expect(h.mailer.sent.filter((m) => m.subject === 'Calaway Farms is paused').map((m) => m.to).sort()).toEqual(['over@example.com', 'unpaid@example.com']);
});

test('while the provider cannot be asked nobody is paused for an unpaid plan, and it is logged; once it answers, the unpaid one is', async () => {
  let now = new Date('2026-12-07T15:00:00Z');
  const h = await makeHarness({ now: () => now });
  const f = await failing(h);
  now = on(addDays(f.sinceDay, 15), 0);
  let asked = 0;
  const down = errorsOf(h, () => now, { subscription: async () => { asked += 1; throw new ProviderDown('no answer'); } });
  expect(await billingTick(down.deps)).toMatchObject({ paused: 0 });
  expect(await billingTick(down.deps)).toMatchObject({ paused: 0 });
  expect(asked).toBe(2);                                       // once a tick, no more
  expect(await f.a.row()).toMatchObject({ state: 'past_due' });
  expect(down.errors).toEqual(Array(2).fill(['the payment provider could not be reached', 'an account that was to be paused was left as it is: the payment provider could not be asked first']).flat());
  expect(await subjects(h)).not.toContain('Calaway Farms is paused');
  expect(await tickAt(h, now)).toMatchObject({ paused: 1 });
  expect(await f.a.row()).toMatchObject({ state: 'paused', why: 'unpaid' });
});

test('a checkout paid whose event was lost is found before its trial is paused, and by the clock once its claim has lapsed', async () => {
  let now = new Date('2026-12-07T15:00:00Z');
  const h = await makeHarness({ now: () => now });
  const [a, b, c, d] = [await account(h), await account(h, 'later@example.com'), await account(h, 'left@example.com'), await account(h, 'open@example.com')];
  for (const x of [a, c, d]) await h.pool.query("update core.billing set trial_ends_on = '2026-12-07' where account_id = $1", [x.o.accountId]);
  const begin = async (x: typeof a) => (await startCheckout(h.billing.deps, x.me, { plan: 'starter' })).url.split('/').at(-1)!;
  h.provider.silent = true;
  // Paid on the trial's last evening, and the provider's word of it never came.
  now = new Date('2026-12-07T23:50:00Z');
  const [mine, theirs] = [await begin(a), await begin(b)];
  await h.provider.pay(mine);
  await h.provider.pay(theirs);
  // Begun and never come back from, and begun and still being paid, as the trial runs out.
  const walked = await begin(c);
  now = new Date('2026-12-08T00:01:00Z');
  const paying = await begin(d);
  // The day after the last day: the paid one is asked about first and is active; the others are paused for their trial.
  expect(await tickAt(h, now)).toMatchObject({ paused: 2 });
  expect(await a.row()).toMatchObject({ state: 'active', why: null });
  expect(await c.row()).toMatchObject({ state: 'paused', why: 'trial' });
  expect(await d.row()).toMatchObject({ state: 'paused', why: 'trial' });
  // A page that is still being paid is not ended by the clock: paying it brings the account back.
  expect((await h.provider.checkout(paying))!.open).toBe(true);
  expect((await h.provider.checkout(walked))!.open).toBe(true);
  // A trial with weeks to run is not due for anything, until its claim has lapsed: then the clock asks, and applies what was paid.
  expect((await b.row()).state).toBe('trial');
  now = new Date('2026-12-08T00:35:00Z');                      // 45 minutes after it was begun
  expect(await tickAt(h, now)).toMatchObject({ paused: 0, reread: 1 });
  expect((await b.row()).state).toBe('active');
  // The one never come back from has run out at the provider by then: its claim is given back, and the account can begin again.
  const claims = async () => (await h.pool.query<{ id: string; c: string | null }>('select account_id as id, checkout_id as c from core.billing')).rows;
  expect((await claims()).filter((r) => r.c !== null).map((r) => r.id)).toEqual([d.o.accountId]);
  now = new Date('2026-12-08T00:46:00Z');
  await tickAt(h, now);
  expect((await claims()).filter((r) => r.c !== null)).toEqual([]);
  expect(await tickAt(h, now)).toMatchObject({ reread: 0 });
});

test('a lapsed claim waits when the provider cannot be asked, and a marker left by a request that died is given back', async () => {
  let now = new Date('2026-12-07T15:00:00Z');
  const h = await makeHarness({ now: () => now });
  const [a, b] = [await account(h), await account(h, 'dead@example.com')];
  const id = (await startCheckout(h.billing.deps, a.me, { plan: 'starter' })).url.split('/').at(-1)!;
  await h.pool.query("update core.billing set checkout_id = 'pending:0b6f6c1e-3d5a-4f0e-9d53-3b1f0e8a7c11', checkout_at = $2 where account_id = $1", [b.o.accountId, now]);
  now = new Date('2026-12-07T15:45:00Z');
  const down = errorsOf(h, () => now, { checkout: async () => { throw new ProviderDown('no answer'); } });
  expect(await billingTick(down.deps)).toMatchObject({ paused: 0, reread: 0 });
  expect(down.errors).toEqual(['the payment provider could not be reached']);
  const claim = async (accountId: string) => (await h.pool.query('select checkout_id from core.billing where account_id = $1', [accountId])).rows[0].checkout_id;
  expect([await claim(a.o.accountId), await claim(b.o.accountId)]).toEqual([id, null]);
  await tickAt(h, now);
  expect(await claim(a.o.accountId)).toBeNull();
});
