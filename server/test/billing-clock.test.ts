import { addDays } from '@shortline/shared/dates';
import { BILLING_LOCK, billingTick } from '../src/billing/clock.js';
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
  const [a, b] = [await account(h, undefined, true), await account(h, 'early@example.com', true)];
  await h.provider.stop(await subscribe(h, a.me), 'period');
  await subscribe(h, b.me);
  await h.billing.drainEvents();
  const paid = (await a.row()).paid!.getTime();
  now = new Date(paid - 1);
  expect(await tickAt(h, now)).toMatchObject({ paused: 0 });
  now = new Date(paid);
  expect(await tickAt(h, now)).toMatchObject({ paused: 1 });
  expect(await a.row()).toMatchObject({ state: 'paused', why: 'ended' });
  // A plan stopped before its first payment: its paid time is the trial's end.
  await h.pool.query("update core.billing set ends = true, trialing = true, paid_through = $2 where account_id = $1", [b.o.accountId, new Date(paid + DAY)]);
  expect(await tickAt(h, new Date(paid + DAY - 1))).toMatchObject({ paused: 0 });
  expect(await tickAt(h, new Date(paid + DAY))).toMatchObject({ paused: 1 });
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
