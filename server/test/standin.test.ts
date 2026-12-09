import { createHmac } from 'node:crypto';
import { BadDelivery, CHECKOUT_MARK, ProviderDown, signatureFor, signedBy } from '../src/billing/provider.js';
import { StandinProvider } from '../src/billing/standin.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const NOW = new Date('2026-12-07T15:00:00Z');
/** When a checkout begun at NOW closes, for the tests that are not about that. */
const expiresAt = new Date(NOW.getTime() + 35 * 60_000);
async function standin() {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  const told: { type: string; subscriptionId: string | null; checkoutId: string | null }[] = [];
  const p = new StandinProvider({ pool: h.pool, publicUrl: 'http://localhost:5173', now: () => NOW });
  p.deliver = async (raw, signature) => { told.push(p.readEvent(raw, signature, NOW)); };
  const start = (plan: 'starter' | 'farm' = 'starter', customerId: string | null = null, trialEnd: Date | null = null) => p.startCheckout({ accountId: o.accountId, plan, email: 'dana@example.com', customerId,
    successUrl: `http://localhost:5173/account?checkout=${CHECKOUT_MARK}`, cancelUrl: 'http://localhost:5173/account?left=1', trialEnd, expiresAt });
  return { h, o, p, told, start };
}

test('a checkout that is paid makes a subscription that renews a month on; one that is left makes none', async () => {
  const s = await standin();
  const left = await s.start();
  expect(left.url).toBe(`http://localhost:5173/api/standin/checkout/${left.id}`);
  expect(await s.p.leave(left.id)).toBe('http://localhost:5173/account?left=1');
  expect(await s.p.checkout(left.id)).toEqual({ id: left.id, accountId: s.o.accountId, paid: false, open: true, completed: false, customerId: null, subscriptionId: null });
  const c = await s.start('farm');
  expect(await s.p.pay(c.id)).toBe(`http://localhost:5173/account?checkout=${c.id}`);
  const paid = (await s.p.checkout(c.id))!;
  expect(paid).toMatchObject({ accountId: s.o.accountId, paid: true, open: false, completed: true, customerId: expect.stringMatching(/^scu_/), subscriptionId: expect.stringMatching(/^ss_/) });
  expect(await s.p.subscription(paid.subscriptionId!)).toEqual({ id: paid.subscriptionId, customerId: paid.customerId, status: 'active', plan: 'farm', periodEnd: new Date('2027-01-07T15:00:00Z'), ends: false, trialing: false });
  expect(s.told).toEqual([{ id: expect.stringMatching(/^se_/), type: 'checkout.completed', subscriptionId: paid.subscriptionId, checkoutId: c.id }]);
  // Paid twice, nothing more is made or told.
  await s.p.pay(c.id);
  expect(s.told).toHaveLength(1);
  expect([await s.p.checkout('sc_nope'), await s.p.subscription('ss_nope')]).toEqual([null, null]);
});

test('a checkout started with a trial end makes a subscription whose first payment is on that day; renewing moves it a month on and ends the trial', async () => {
  const s = await standin();
  const trialEnd = new Date('2027-01-06T08:00:00Z');
  const c = await s.start('starter', null, trialEnd);
  await s.p.pay(c.id);
  const id = (await s.p.checkout(c.id))!.subscriptionId!;
  expect(await s.p.subscription(id)).toMatchObject({ status: 'active', plan: 'starter', periodEnd: trialEnd, ends: false, trialing: true });
  await s.p.renew(id);
  expect(await s.p.subscription(id)).toMatchObject({ status: 'active', periodEnd: new Date('2027-02-06T08:00:00Z'), ends: false, trialing: false });
});

test('a customer is made by the first paid checkout of an account and kept after; a month on from the 31st is the month’s last day', async () => {
  const s = await standin();
  const first = await s.start();
  await s.p.pay(first.id);
  const customerId = (await s.p.checkout(first.id))!.customerId;
  const again = await s.start('farm');
  await s.p.pay(again.id);
  expect((await s.p.checkout(again.id))!.customerId).toBe(customerId);
  const late = new StandinProvider({ pool: s.h.pool, publicUrl: 'http://localhost:5173/', now: () => new Date('2027-01-31T23:30:00Z') });
  const c = await late.startCheckout({ accountId: s.o.accountId, plan: 'starter', email: 'dana@example.com', customerId: null, successUrl: 'http://x/', cancelUrl: 'http://x/', trialEnd: null, expiresAt: new Date('2027-02-01T00:00:00Z') });
  expect(c.url).toBe(`http://localhost:5173/api/standin/checkout/${c.id}`);
  await late.pay(c.id);
  const sub = (await late.subscription((await late.checkout(c.id))!.subscriptionId!))!;
  expect(sub.periodEnd).toEqual(new Date('2027-02-28T23:30:00Z'));
  // The month after a short one goes back to the day the plan started on.
  await late.renew(sub.id);
  expect((await late.subscription(sub.id))!.periodEnd).toEqual(new Date('2027-03-31T23:30:00Z'));
});

test('a trial end is taken only 48 hours or more after the moment of the call, by the stand-in’s own clock, as the provider takes it', async () => {
  const s = await standin();
  const ahead = (ms: number) => new Date(NOW.getTime() + ms);
  for (const near of [ahead(47 * 3_600_000 + 59 * 60_000), ahead(0), ahead(-86_400_000)]) {
    await expect(s.start('starter', null, near)).rejects.toThrow(ProviderDown);
  }
  const c = await s.start('starter', null, ahead(48 * 3_600_000));
  await s.p.pay(c.id);
  expect(await s.p.subscription((await s.p.checkout(c.id))!.subscriptionId!)).toMatchObject({ periodEnd: ahead(48 * 3_600_000), trialing: true });
  expect(await s.p.page('checkout', c.id)).toContain('<p>The first payment is taken on 2026-12-09; nothing is taken before then.</p>');
  expect(await s.p.page('checkout', (await s.start()).id)).not.toContain('The first payment');
  // The clock it is given, never the real one: in 2020 a trial ending two days on is taken.
  const then = new StandinProvider({ pool: s.h.pool, publicUrl: 'http://localhost:5173', now: () => new Date('2020-01-01T00:00:00Z') });
  await expect(then.startCheckout({ accountId: s.o.accountId, plan: 'starter', email: 'dana@example.com', customerId: null, successUrl: 'http://x/', cancelUrl: 'http://x/',
    trialEnd: new Date('2020-01-03T00:00:00Z'), expiresAt })).resolves.toMatchObject({ id: expect.stringMatching(/^sc_/) });
});

test('one account’s two checkouts paid at the same moment make one customer, every time of 20', async () => {
  const s = await standin();
  for (let i = 0; i < 20; i++) {
    const { rows } = await s.h.pool.query<{ id: string }>(
      `insert into core.accounts (id, name) values (gen_random_uuid(), $1) returning id`, [`Race ${i}`]);
    const start = () => s.p.startCheckout({ accountId: rows[0]!.id, plan: 'starter', email: 'dana@example.com', customerId: null, successUrl: 'http://x/', cancelUrl: 'http://x/', trialEnd: null, expiresAt });
    const [a, b] = [await start(), await start()];
    await Promise.all([s.p.pay(a.id), s.p.pay(b.id)]);
    expect((await s.p.checkout(a.id))!.customerId).toBe((await s.p.checkout(b.id))!.customerId);
  }
});

test('what its portal does: the plan moved, the card failing and put right, the plan stopped at the end of what is paid and at once', async () => {
  const s = await standin();
  const c = await s.start();
  await s.p.pay(c.id);
  const id = (await s.p.checkout(c.id))!.subscriptionId!;
  const sub = async () => { const x = (await s.p.subscription(id))!; return [x.status, x.plan, x.periodEnd?.toISOString(), x.ends]; };
  await s.p.move(id, 'farm');
  expect(await sub()).toEqual(['active', 'farm', '2027-01-07T15:00:00.000Z', false]);
  await s.p.fail(id);
  expect((await sub())[0]).toBe('past_due');
  await s.p.fix(id);
  await s.p.renew(id);
  expect(await sub()).toEqual(['active', 'farm', '2027-02-07T15:00:00.000Z', false]);
  await s.p.stop(id, 'period');
  expect(await sub()).toEqual(['active', 'farm', '2027-02-07T15:00:00.000Z', true]);
  await s.p.stop(id, 'now');
  expect((await sub())[0]).toBe('ended');
  expect(s.told.map((e) => e.type)).toEqual(['checkout.completed', 'subscription.updated', 'payment.failed', 'payment.paid', 'payment.paid', 'subscription.updated', 'subscription.ended']);
  s.p.silent = true;
  await s.p.fix(id);
  expect(s.told).toHaveLength(7);
});

test('nothing is told while silent; an ended plan stays ended; a plan that ends with what is paid ends when it would renew', async () => {
  const s = await standin();
  const c = await s.start();
  await s.p.pay(c.id);
  const id = (await s.p.checkout(c.id))!.subscriptionId!;
  s.p.silent = true;
  await s.p.fail(id);
  expect((await s.p.subscription(id))!.status).toBe('past_due');
  expect(s.told).toHaveLength(1);
  s.p.silent = false;
  await s.p.stop(id, 'period');
  await s.p.renew(id);
  expect((await s.p.subscription(id))!.status).toBe('ended');
  for (const act of [() => s.p.fix(id), () => s.p.move(id, 'operation'), () => s.p.renew(id), () => s.p.stop(id, 'now')]) await act();
  expect(await s.p.subscription(id)).toMatchObject({ status: 'ended', plan: 'starter' });
  expect(s.told.map((e) => e.type)).toEqual(['checkout.completed', 'subscription.updated', 'subscription.ended']);
  await expect(s.p.fail('ss_nope')).rejects.toThrow(/no subscription ss_nope/);
  await expect(s.p.pay('sc_nope')).rejects.toThrow(/no checkout sc_nope/);
});

test('an event says only which things changed, so the same one twice and two out of order read alike: each is told apart by its id', async () => {
  const s = await standin();
  const raws: { raw: Buffer; signature: string }[] = [];
  s.p.deliver = async (raw, signature) => { raws.push({ raw, signature }); };
  const c = await s.start();
  await s.p.pay(c.id);
  const id = (await s.p.checkout(c.id))!.subscriptionId!;
  await s.p.move(id, 'operation');
  await s.p.fail(id);
  const [, moved, failed] = raws.map((d) => s.p.readEvent(d.raw, d.signature, NOW));
  // Delivered again, the same delivery reads as the same event; out of order, each still reads, and neither carries a
  // state that could undo the other: whoever applies them asks the provider for the subscription as it is now.
  const late = [raws[2]!, raws[1]!, raws[2]!].map((d) => s.p.readEvent(d.raw, d.signature, NOW));
  expect(late).toEqual([failed, moved, failed]);
  expect(new Set(raws.map((d) => s.p.readEvent(d.raw, d.signature, NOW).id)).size).toBe(3);
  for (const e of late) expect(Object.keys(e).sort()).toEqual(['checkoutId', 'id', 'subscriptionId', 'type']);
  expect(await s.p.subscription(failed!.subscriptionId!)).toMatchObject({ status: 'past_due', plan: 'operation' });
  // A delivery kept back past the tolerance is not read at all.
  expect(() => s.p.readEvent(raws[1]!.raw, raws[1]!.signature, new Date(NOW.getTime() + 301_000))).toThrow(BadDelivery);
});

test('a delivery is the stand-in’s only with its signature over the bytes as they came, no older than five minutes', async () => {
  const raw = Buffer.from('{"id":"se_1","type":"payment.paid","subscriptionId":"ss_1","checkoutId":null}');
  const good = signatureFor(raw, 'k', NOW);
  expect(good).toMatch(/^t=1796655600,v1=[0-9a-f]{64}$/);
  const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);
  expect([signedBy(raw, good, 'k', NOW), signedBy(raw, good, 'k', at(300)), signedBy(raw, good, 'k', at(301)), signedBy(raw, good, 'k', at(-301))]).toEqual([true, true, false, false]);
  expect([signedBy(raw, good, 'other', NOW), signedBy(Buffer.from(`${raw} `), good, 'k', NOW), signedBy(raw, undefined, 'k', NOW), signedBy(raw, '', 'k', NOW), signedBy(raw, 'v1=abc', 'k', NOW),
    signedBy(raw, `t=x,${good.split(',')[1]}`, 'k', NOW)]).toEqual([false, false, false, false, false, false]);
  // Entries it does not know are passed over; any one v1 that fits is enough; a v0 never is.
  const v1 = good.split(',')[1]!;
  expect(signedBy(raw, `t=1796655600,v1=${'0'.repeat(64)},${v1},v0=${'1'.repeat(64)},secret=x,payload=y`, 'k', NOW)).toBe(true);
  expect(signedBy(raw, `t=1796655600,${v1.replace('v1=', 'v0=')}`, 'k', NOW)).toBe(false);
  // Two times, or a v1 that is not whole hex, are not a signature.
  expect([signedBy(raw, `t=1796655600,t=1796655000,${v1}`, 'k', NOW), signedBy(raw, `t=1796655600,${v1}z`, 'k', NOW), signedBy(raw, `t=1796655600,${v1.slice(0, -2)}`, 'k', NOW)]).toEqual([false, false, false]);
  const s = await standin();
  expect(() => s.p.readEvent(raw, good, NOW)).toThrow(BadDelivery);
  expect(() => s.p.readEvent(Buffer.from('not json'), signatureFor(Buffer.from('not json'), 'standin-secret', NOW), NOW)).toThrow(BadDelivery);
  for (const body of ['null', '[]', '{"id":"se_1","type":"payment.paid","subscriptionId":1,"checkoutId":null}', '{"id":null,"type":"payment.paid","subscriptionId":null,"checkoutId":null}', '{"id":"se_1","type":"payment.paid"}']) {
    const bytes = Buffer.from(body);
    expect(() => s.p.readEvent(bytes, signatureFor(bytes, 'standin-secret', NOW), NOW)).toThrow(BadDelivery);
  }
  expect(s.p.readEvent(raw, signatureFor(raw, 'standin-secret', NOW), NOW)).toEqual({ id: 'se_1', type: 'payment.paid', subscriptionId: 'ss_1', checkoutId: null });
});

test('a delivery’s time is whole seconds of at most 12 digits: a 12-digit one is read and refused by the tolerance, a 13-digit one is unreadable', () => {
  const raw = Buffer.from('{"id":"se_1"}');
  const twelve = new Date(999_999_999_999_000);
  const header12 = signatureFor(raw, 'k', twelve);
  expect(header12).toMatch(/^t=999999999999,/);
  // Read: it fits when `now` is that time, and when the tolerance reaches it; far from `now` it is refused for its age alone.
  expect([signedBy(raw, header12, 'k', twelve), signedBy(raw, header12, 'k', NOW), signedBy(raw, header12, 'k', NOW, Number.MAX_SAFE_INTEGER)]).toEqual([true, false, true]);
  // Thirteen digits, signed correctly, are refused as unreadable whatever the tolerance.
  const sig13 = createHmac('sha256', 'k').update('1000000000000.').update(raw).digest('hex');
  expect(signedBy(raw, `t=1000000000000,v1=${sig13}`, 'k', NOW, Number.MAX_SAFE_INTEGER)).toBe(false);
});

test('its pages work with no script, at a thumb’s size, and escape what they are given', async () => {
  const s = await standin();
  const c = await s.p.startCheckout({ accountId: s.o.accountId, plan: 'starter', email: '<b>@example.com', customerId: null, successUrl: `http://localhost:5173/account?checkout=${CHECKOUT_MARK}`, cancelUrl: 'http://localhost:5173/account?left=1', trialEnd: null, expiresAt });
  const page = (await s.p.page('checkout', c.id))!;
  expect(page).toMatch(/^<!doctype html>\n<html lang="en">/);
  expect(page).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
  expect(page).toContain('<link rel="icon" href="data:,">');
  expect(page).toContain('<h1>Stand-in payment page</h1>');
  expect(page).toContain('This page stands in for the payment provider while Shortline is being developed and tested. No card is asked for and nothing is charged.');
  expect(page).toContain('<button type="submit" name="do" value="pay">Pay for Starter, $29 a month</button>');
  expect(page).toContain('<button type="submit" name="do" value="leave">Go back without paying</button>');
  expect([page.includes('<script'), page.includes('<b>@example.com'), page.includes('&lt;b&gt;@example.com'), page.includes('min-height: 48px')]).toEqual([false, false, true, true]);
  await s.p.pay(c.id);
  const portal = await s.p.openPortal({ customerId: (await s.p.checkout(c.id))!.customerId!, returnUrl: 'http://localhost:5173/account' });
  expect(portal.url).toMatch(/^http:\/\/localhost:5173\/api\/standin\/portal\/sp_[0-9a-f-]{36}$/);
  const html = (await s.p.page('portal', portal.url.split('/').at(-1)!))!;
  for (const name of ['Move to Farm', 'Move to Operation', 'The card fails', 'The card is put right', 'Stop the plan at the end of what is paid', 'Stop the plan now', 'Back to Shortline']) expect(html).toContain(`>${name}</button>`);
  expect(html).not.toContain('Move to Starter');
  expect(html).toContain('<button type="submit" name="do" value="move:farm">Move to Farm</button>');
  expect(await s.p.page('checkout', 'sc_nope')).toBeNull();
  expect(await s.p.page('portal', c.id)).toBeNull();
});

test('a button pressed on its pages does what it names and says where the person goes next', async () => {
  const s = await standin();
  const c = await s.start();
  expect(await s.p.press('checkout', c.id, 'sing')).toBe('invalid');
  expect(await s.p.press('checkout', 'sc_nope', 'pay')).toBe('gone');
  expect(await s.p.press('checkout', c.id, 'pay')).toEqual({ to: `http://localhost:5173/account?checkout=${c.id}` });
  const { customerId, subscriptionId } = (await s.p.checkout(c.id))!;
  const portal = await s.p.openPortal({ customerId: customerId!, returnUrl: 'http://localhost:5173/account' });
  const pid = portal.url.split('/').at(-1)!;
  for (const bad of ['move:starter', 'move:gold', 'stop:later', 'move:', '']) expect(await s.p.press('portal', pid, bad)).toBe('invalid');
  expect(await s.p.press('portal', pid, 'move:operation')).toEqual({ to: portal.url });
  expect(await s.p.press('portal', pid, 'fail')).toEqual({ to: portal.url });
  expect(await s.p.subscription(subscriptionId!)).toMatchObject({ status: 'past_due', plan: 'operation' });
  expect(await s.p.press('portal', pid, 'back')).toEqual({ to: 'http://localhost:5173/account' });
  expect(await s.p.press('portal', pid, 'stop:now')).toEqual({ to: portal.url });
  // With nothing left to change, the portal offers only the way back.
  const ended = (await s.p.page('portal', pid))!;
  expect([ended.includes('Move to'), ended.includes('>Back to Shortline</button>')]).toEqual([false, true]);
  expect(await s.p.press('portal', pid, 'fix')).toBe('invalid');
  expect(s.told.map((e) => e.type)).toEqual(['checkout.completed', 'subscription.updated', 'payment.failed', 'subscription.ended']);
});

test('a checkout can be paid until its time runs out or it is ended, and never after', async () => {
  const s = await standin();
  let now = NOW;
  const p = new StandinProvider({ pool: s.h.pool, publicUrl: 'http://localhost:5173', now: () => now });
  const start = () => p.startCheckout({ accountId: s.o.accountId, plan: 'starter', email: 'dana@example.com', customerId: null,
    successUrl: `http://localhost:5173/account?checkout=${CHECKOUT_MARK}`, cancelUrl: 'http://localhost:5173/account?left=1', trialEnd: null, expiresAt });
  // Its time runs out: open to the last millisecond before, closed from that moment on, with nothing made.
  const late = await start();
  now = new Date(expiresAt.getTime() - 1);
  expect(await p.checkout(late.id)).toMatchObject({ open: true, paid: false });
  now = expiresAt;
  expect(await p.checkout(late.id)).toEqual({ id: late.id, accountId: s.o.accountId, paid: false, open: false, completed: false, customerId: null, subscriptionId: null });
  await expect(p.pay(late.id)).rejects.toThrow(`The stand-in's checkout ${late.id} can no longer be paid`);
  expect(await p.press('checkout', late.id, 'pay')).toBe('invalid');
  const closed = (await p.page('checkout', late.id))!;
  expect([closed.includes('This payment page has closed. Nothing was charged.'), closed.includes('value="pay"'), closed.includes('<button type="submit" name="do" value="leave">Back to Shortline</button>')]).toEqual([true, false, true]);
  expect(await p.press('checkout', late.id, 'leave')).toEqual({ to: 'http://localhost:5173/account?left=1' });
  expect((await s.h.pool.query("select count(*)::int as n from core.standin where kind = 'subscription'")).rows).toEqual([{ n: 0 }]);
  // Ended while open: closed at once, and ending it again or after its time changes nothing.
  now = NOW;
  const ended = await start();
  expect(await p.endCheckout(ended.id)).toEqual({ id: ended.id, accountId: s.o.accountId, paid: false, open: false, completed: false, customerId: null, subscriptionId: null });
  await expect(p.pay(ended.id)).rejects.toThrow('can no longer be paid');
  expect(await p.endCheckout(ended.id)).toMatchObject({ open: false, paid: false });
  expect(await p.endCheckout(late.id)).toMatchObject({ open: false, paid: false });
  // One paid first is not ended: it is answered as paid, with what it made.
  const paid = await start();
  await p.pay(paid.id);
  expect(await p.endCheckout(paid.id)).toMatchObject({ paid: true, open: false, subscriptionId: expect.stringMatching(/^ss_/) });
  expect(await p.subscription((await p.checkout(paid.id))!.subscriptionId!)).toMatchObject({ status: 'active' });
  expect(await p.endCheckout('sc_nope')).toBeNull();
});

test('a checkout paid and ended at the same moment is one or the other, never both, every time of 20', async () => {
  const s = await standin();
  for (let run = 0; run < 20; run += 1) {
    const c = await s.start();
    const [paid, ended] = await Promise.allSettled([s.p.pay(c.id), s.p.endCheckout(c.id)]);
    const now = (await s.p.checkout(c.id))!;
    expect(now.open).toBe(false);
    expect(now.paid).toBe(paid.status === 'fulfilled');
    expect(ended.status).toBe('fulfilled');
    expect((await s.h.pool.query("select count(*)::int as n from core.standin where kind = 'subscription' and created_at >= (select created_at from core.standin where id = $1)", [c.id])).rows).toEqual([{ n: now.paid ? 1 : 0 }]);
  }
});
