import { readFileSync } from 'node:fs';
import { BadDelivery, CHECKOUT_MARK, ProviderDown, signatureFor } from '../src/billing/provider.js';
import { loadConfig } from '../src/config.js';
import { STRIPE_API_VERSION, STRIPE_EVENT_TYPES, StripeProvider } from '../src/billing/stripe.js';

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/stripe/${name}.json`, import.meta.url), 'utf8'));
const ACCOUNT = '0b6f6c1e-3d5a-4f0e-9d53-3b1f0e8a7c11';
const config = { secretKey: 'sk_test_abc123', webhookSecret: 'whsec_test', prices: { starter: 'price_1MowQULkdIwHu7ixraBm864M', farm: 'price_farm', operation: 'price_operation' } };
const NOW = new Date('2026-12-07T15:00:00Z');
/** A provider whose requests are answered from `answers` ("METHOD /path" to a status and a body) and recorded. Every answer carries Stripe's request id. */
function stripe(answers: Record<string, { status?: number; body: unknown } | Error>) {
  const sent: { key: string; headers: Record<string, string>; form: Record<string, string>; hasBody: boolean; signal: AbortSignal | null }[] = [];
  const logged: object[] = [];
  const fake = (async (url: string | URL | Request, init?: RequestInit) => {
    const key = `${init?.method} ${new URL(String(url)).pathname}`;
    sent.push({ key, headers: Object.fromEntries(new Headers(init?.headers).entries()), form: Object.fromEntries(new URLSearchParams(String(init?.body ?? ''))),
      hasBody: init?.body != null, signal: init?.signal ?? null });
    expect(new URL(String(url)).origin).toBe('https://api.stripe.com');
    const hit = answers[key];
    if (hit instanceof Error) throw hit;
    if (!hit) return new Response('<html>bad gateway</html>', { status: 502, headers: { 'request-id': 'req_502' } });
    return new Response(JSON.stringify(hit.body), { status: hit.status ?? 200, headers: { 'request-id': `req_${sent.length}` } });
  }) as typeof fetch;
  const log = { warn: () => undefined, error: (d: object) => { logged.push(d); } };
  return { p: new StripeProvider({ config, log, fetch: fake }), sent, logged };
}
const expiresAt = new Date('2026-12-07T15:35:00.999Z');
const start = { accountId: ACCOUNT, plan: 'starter' as const, email: 'd@example.com', customerId: null, successUrl: 'https://a.example/x', cancelUrl: 'https://a.example/y', trialEnd: null, expiresAt };

test('starting a checkout asks what the documentation asks, with the key as the user of Basic auth and the version named', async () => {
  const s = stripe({ 'POST /v1/checkout/sessions': { body: fixture('checkout-session.open') } });
  const made = await s.p.startCheckout({ accountId: ACCOUNT, plan: 'starter', email: 'dana@example.com', customerId: null,
    successUrl: `https://app.example.com/account?checkout=${CHECKOUT_MARK}`, cancelUrl: 'https://app.example.com/account?left=1', trialEnd: null, expiresAt });
  expect(made).toEqual({ id: fixture('checkout-session.open').id, url: fixture('checkout-session.open').url });
  expect(s.sent).toEqual([{ key: 'POST /v1/checkout/sessions',
    headers: expect.objectContaining({ authorization: `Basic ${Buffer.from('sk_test_abc123:').toString('base64')}`, 'stripe-version': '2026-11-18.endive', 'content-type': 'application/x-www-form-urlencoded' }),
    form: { mode: 'subscription', 'line_items[0][price]': 'price_1MowQULkdIwHu7ixraBm864M', 'line_items[0][quantity]': '1', client_reference_id: ACCOUNT, customer_email: 'dana@example.com',
      // Cards only: a payment that takes days to arrive is a decision made in code, not by a dashboard setting.
      'payment_method_types[0]': 'card',
      success_url: 'https://app.example.com/account?checkout={CHECKOUT_SESSION_ID}', cancel_url: 'https://app.example.com/account?left=1',
      // The page closes at the moment asked for, in whole seconds: the provider refuses a payment after it.
      expires_at: '1796657700' },
    hasBody: true, signal: expect.any(AbortSignal) }]);
  expect(STRIPE_API_VERSION).toBe('2026-11-18.endive');
  // A customer the provider already knows is named, and no email is sent with it.
  await s.p.startCheckout({ accountId: ACCOUNT, plan: 'farm', email: 'dana@example.com', customerId: 'cus_Na6dX7aXxi11N4', successUrl: 'https://a.example/x', cancelUrl: 'https://a.example/y', trialEnd: null, expiresAt });
  expect(s.sent[1]!.form).toMatchObject({ customer: 'cus_Na6dX7aXxi11N4', 'line_items[0][price]': 'price_farm' });
  expect(s.sent[1]!.form).not.toHaveProperty('customer_email');
  expect(s.sent[1]!.form).not.toHaveProperty('subscription_data[trial_end]');
  // A card given during the trial does not shorten it: the first payment is taken when the trial ends, in whole seconds.
  await s.p.startCheckout({ ...start, trialEnd: new Date('2027-01-06T15:00:00Z') });
  expect(s.sent[2]!.form).toMatchObject({ 'subscription_data[trial_end]': '1799247600' });
  await s.p.startCheckout({ ...start, trialEnd: new Date('2027-01-06T15:00:00.999Z') });
  expect(s.sent[3]!.form['subscription_data[trial_end]']).toBe('1799247600');
});

test('every request that makes something carries its own idempotency key; a read carries none and sends no body', async () => {
  const s = stripe({ 'POST /v1/checkout/sessions': { body: fixture('checkout-session.open') }, 'POST /v1/billing_portal/sessions': { body: fixture('portal-session') },
    'GET /v1/subscriptions/sub_1': { body: fixture('subscription.active') } });
  await s.p.startCheckout(start);
  await s.p.startCheckout(start);
  await s.p.openPortal({ customerId: 'cus_1', returnUrl: 'https://a.example' });
  await s.p.subscription('sub_1');
  const keys = s.sent.map((r) => r.headers['idempotency-key']);
  expect(keys.slice(0, 3).every((k) => /^[0-9a-f-]{36}$/.test(k ?? ''))).toBe(true);
  expect(new Set(keys.slice(0, 3)).size).toBe(3);
  expect(keys[3]).toBeUndefined();
  expect(s.sent[3]).toMatchObject({ hasBody: false, signal: expect.any(AbortSignal) });
  expect(s.sent[3]!.headers).not.toHaveProperty('content-type');
});

test('a checkout, a portal and a subscription are read as the documentation writes them', async () => {
  const paid = fixture('checkout-session.paid');
  const s = stripe({
    [`GET /v1/checkout/sessions/${paid.id}`]: { body: paid }, 'GET /v1/checkout/sessions/cs_open': { body: fixture('checkout-session.open') },
    'GET /v1/checkout/sessions/cs_gone': { status: 404, body: fixture('error.resource-missing') },
    'GET /v1/checkout/sessions/cs_over': { body: fixture('checkout-session.expired') }, 'GET /v1/checkout/sessions/cs_slow': { body: { ...paid, payment_status: 'unpaid' } },
    'GET /v1/checkout/sessions/cs_pay': { body: { ...paid, mode: 'payment' } },
    'GET /v1/checkout/sessions/cs_other': { body: { ...paid, client_reference_id: 'order-17', payment_status: 'no_payment_required' } },
    'POST /v1/billing_portal/sessions': { body: fixture('portal-session') },
    'GET /v1/subscriptions/sub_1MowQVLkdIwHu7ixeRlqHVzs': { body: fixture('subscription.active') },
    'GET /v1/subscriptions/sub_due': { body: fixture('subscription.past-due') }, 'GET /v1/subscriptions/sub_over': { body: fixture('subscription.canceled') },
    'GET /v1/subscriptions/sub_ending': { body: fixture('subscription.ending') }, 'GET /v1/subscriptions/sub_flex': { body: fixture('subscription.ending-flexible') },
    'GET /v1/subscriptions/sub_trial': { body: { ...fixture('subscription.active'), status: 'trialing' } },
    'GET /v1/subscriptions/sub_gone': { status: 404, body: fixture('error.resource-missing') },
  });
  expect(await s.p.checkout(paid.id)).toEqual({ id: paid.id, accountId: ACCOUNT, paid: true, open: false, completed: true, customerId: 'cus_Na6dX7aXxi11N4', subscriptionId: 'sub_1MowQVLkdIwHu7ixeRlqHVzs' });
  expect(await s.p.checkout('cs_open')).toMatchObject({ paid: false, open: true, completed: false, customerId: null, subscriptionId: null });
  // Only one the provider calls open can still be paid: not one whose time ran out, and not one done whose payment is still to arrive.
  expect(await s.p.checkout('cs_over')).toMatchObject({ paid: false, open: false, completed: false });
  expect(await s.p.checkout('cs_slow')).toMatchObject({ paid: false, open: false, completed: true, subscriptionId: 'sub_1MowQVLkdIwHu7ixeRlqHVzs' });
  // A checkout that is not for a plan is none of ours; a reference that is not an account's id names no account.
  expect(await s.p.checkout('cs_pay')).toBeNull();
  expect(await s.p.checkout('cs_other')).toMatchObject({ accountId: null, paid: true });
  expect([await s.p.checkout('cs_gone'), await s.p.checkout('../v1/customers'), await s.p.checkout('x'.repeat(67)), await s.p.checkout(''), await s.p.subscription('sub_gone'), await s.p.subscription('a b')]).toEqual([null, null, null, null, null, null]);
  expect(s.sent.map((r) => r.key)).not.toContain('GET /v1/customers');
  expect(s.sent.filter((r) => !/^GET \/v1\/(checkout\/sessions|subscriptions)\/[A-Za-z0-9_]+$/.test(r.key))).toEqual([]);
  expect(await s.p.openPortal({ customerId: 'cus_Na6dX7aXxi11N4', returnUrl: 'https://app.example.com/account' })).toEqual({ url: fixture('portal-session').url });
  expect(s.sent.at(-1)!.form).toEqual({ customer: 'cus_Na6dX7aXxi11N4', return_url: 'https://app.example.com/account' });
  // The period's end is the item's; the plan is the one whose price it is.
  expect(await s.p.subscription('sub_1MowQVLkdIwHu7ixeRlqHVzs')).toEqual({ id: 'sub_1MowQVLkdIwHu7ixeRlqHVzs', customerId: 'cus_Na6dX7aXxi11N4', status: 'active', plan: 'starter',
    periodEnd: new Date(1682288167 * 1000), ends: false, trialing: false });
  expect((await s.p.subscription('sub_due'))!.status).toBe('past_due');
  expect(await s.p.subscription('sub_over')).toMatchObject({ status: 'ended' });
  expect([(await s.p.subscription('sub_ending'))!.ends, (await s.p.subscription('sub_flex'))!.ends]).toEqual([true, true]);
  expect(await s.p.subscription('sub_trial')).toMatchObject({ status: 'active', trialing: true });
});

test('ending a checkout asks the provider to expire it, then goes by what the checkout is read as after', async () => {
  const open = fixture('checkout-session.open');
  const paid = fixture('checkout-session.paid');
  const refusal = { status: 400, body: { error: { type: 'invalid_request_error', code: 'checkout_session_not_open', message: 'Only open sessions can be expired' } } };
  // Ended: the expire is asked for with nothing but the id, and the checkout then reads as closed and unpaid.
  const s = stripe({ [`POST /v1/checkout/sessions/${open.id}/expire`]: { body: fixture('checkout-session.expired') }, [`GET /v1/checkout/sessions/${open.id}`]: { body: fixture('checkout-session.expired') } });
  expect(await s.p.endCheckout(open.id)).toEqual({ id: open.id, accountId: ACCOUNT, paid: false, open: false, completed: false, customerId: null, subscriptionId: null });
  expect(s.sent.map((r) => [r.key, r.form])).toEqual([[`POST /v1/checkout/sessions/${open.id}/expire`, {}], [`GET /v1/checkout/sessions/${open.id}`, {}]]);
  expect(s.sent[0]!.headers).toMatchObject({ 'stripe-version': '2026-11-18.endive', 'idempotency-key': expect.stringMatching(/^[0-9a-f-]{36}$/) });
  // Paid a moment before: the provider refuses to expire it, and it is answered as paid.
  const late = stripe({ [`POST /v1/checkout/sessions/${paid.id}/expire`]: refusal, [`GET /v1/checkout/sessions/${paid.id}`]: { body: paid } });
  expect(await late.p.endCheckout(paid.id)).toMatchObject({ paid: true, open: false, subscriptionId: 'sub_1MowQVLkdIwHu7ixeRlqHVzs' });
  // Not ended and still open, whatever the answer to the expire was: the provider is down, never "ended".
  for (const answers of [{ [`POST /v1/checkout/sessions/${open.id}/expire`]: refusal, [`GET /v1/checkout/sessions/${open.id}`]: { body: open } },
    { [`POST /v1/checkout/sessions/${open.id}/expire`]: { body: fixture('checkout-session.expired') }, [`GET /v1/checkout/sessions/${open.id}`]: { body: open } },
    { [`GET /v1/checkout/sessions/${open.id}`]: { body: open } }]) {
    await expect(stripe(answers).p.endCheckout(open.id)).rejects.toBeInstanceOf(ProviderDown);
  }
  // The expire went through and the read after it did not: not known to be closed, so the provider is down.
  await expect(stripe({ [`POST /v1/checkout/sessions/${open.id}/expire`]: { body: fixture('checkout-session.expired') } }).p.endCheckout(open.id)).rejects.toBeInstanceOf(ProviderDown);
  // One the provider does not know, and an id that is no id: none, and nothing is asked for the second.
  const none = stripe({ 'POST /v1/checkout/sessions/cs_gone/expire': { status: 404, body: fixture('error.resource-missing') }, 'GET /v1/checkout/sessions/cs_gone': { status: 404, body: fixture('error.resource-missing') } });
  expect([await none.p.endCheckout('cs_gone'), await none.p.endCheckout('../v1/customers')]).toEqual([null, null]);
  expect(none.sent.map((r) => r.key)).toEqual(['POST /v1/checkout/sessions/cs_gone/expire', 'GET /v1/checkout/sessions/cs_gone']);
});

test.each([['active', 'active'], ['trialing', 'active'], ['past_due', 'past_due'], ['unpaid', 'past_due'], ['paused', 'past_due'], ['canceled', 'ended'], ['incomplete_expired', 'ended'],
  ['incomplete', 'pending'], ['something_new', 'pending']])('a subscription that is %s is %s to Shortline', async (status, ours) => {
  const s = stripe({ 'GET /v1/subscriptions/sub_1': { body: { ...fixture('subscription.active'), status } } });
  expect((await s.p.subscription('sub_1'))!.status).toBe(ours);
  expect(s.logged.length).toBe(status === 'something_new' ? 1 : 0);
});

test('a price that is no plan of ours leaves the plan unsaid', async () => {
  const sub = fixture('subscription.active');
  sub.items.data[0].price.id = 'price_someone_elses';
  const s = stripe({ 'GET /v1/subscriptions/sub_1': { body: sub } });
  expect((await s.p.subscription('sub_1'))!.plan).toBeNull();
});

test('a delivery is the provider’s only with a v1 signature over its raw body, no older than five minutes', () => {
  const { p } = stripe({});
  const raw = Buffer.from(JSON.stringify(fixture('event.subscription-updated')));
  const good = signatureFor(raw, 'whsec_test', NOW);
  expect(p.readEvent(raw, good, NOW)).toEqual({ id: fixture('event.subscription-updated').id, type: 'customer.subscription.updated', subscriptionId: 'sub_1MowQVLkdIwHu7ixeRlqHVzs', checkoutId: null });
  // As the header really arrives: more than one v1 while a secret is rolled, a v0 and entries to be passed over.
  const [t, v1] = good.split(',');
  expect(p.readEvent(raw, `${t},v1=${'a'.repeat(64)},${v1},v0=${'b'.repeat(64)},secret=whsec_****PzVt,destination=we_1,payload=a25aefc6`, NOW).type).toBe('customer.subscription.updated');
  const later = (s: number) => new Date(NOW.getTime() + s * 1000);
  for (const [body, sig, at] of [[raw, undefined, NOW], [raw, '', NOW], [raw, signatureFor(raw, 'whsec_other', NOW), NOW], [Buffer.from(`${raw}\n`), good, NOW], [raw, good, later(301)], [raw, good, later(-301)],
    [raw, `${t},${v1!.replace('v1=', 'v0=')}`, NOW]] as const) {
    expect(() => p.readEvent(body, sig, at)).toThrow(BadDelivery);
  }
  // The same bytes, read again from their parsed and re-written form, are not what was signed.
  const rewritten = Buffer.from(JSON.stringify(JSON.parse(String(raw)), null, 2));
  expect(() => p.readEvent(rewritten, good, NOW)).toThrow(BadDelivery);
  for (const junk of [Buffer.from('{"id":7}'), Buffer.from('not json'), Buffer.from('null'), Buffer.from('{"id":"evt_1","type":"invoice.paid","data":{"object":null}}'),
    Buffer.from('{"id":"","type":"invoice.paid","data":{"object":{}}}'), Buffer.from('[1]')]) {
    expect(() => p.readEvent(junk, signatureFor(junk, 'whsec_test', NOW), NOW)).toThrow(BadDelivery);
  }
});

test('an event names its subscription wherever the documentation puts it, and nothing else of it is believed', () => {
  const { p } = stripe({});
  const signed = (event: unknown) => { const raw = Buffer.from(JSON.stringify(event)); return p.readEvent(raw, signatureFor(raw, 'whsec_test', NOW), NOW); };
  const read = (name: string) => signed(fixture(name));
  expect(read('event.checkout-completed')).toEqual({ id: expect.stringMatching(/^evt_/), type: 'checkout.session.completed', subscriptionId: 'sub_1MowQVLkdIwHu7ixeRlqHVzs', checkoutId: expect.stringMatching(/^cs_/) });
  expect(read('event.invoice-payment-failed')).toMatchObject({ type: 'invoice.payment_failed', subscriptionId: 'sub_1MowQVLkdIwHu7ixeRlqHVzs', checkoutId: null });
  expect(read('event.invoice-paid.older')).toMatchObject({ type: 'invoice.paid', subscriptionId: 'sub_1MowQVLkdIwHu7ixeRlqHVzs' });
  // A subscription expanded into an object is named by its id; an invoice that is no subscription's names none.
  const failed = fixture('event.invoice-payment-failed');
  failed.data.object.parent.subscription_details.subscription = { id: 'sub_expanded', object: 'subscription' };
  expect(signed(failed).subscriptionId).toBe('sub_expanded');
  failed.data.object.parent = null;
  expect(signed(failed)).toMatchObject({ subscriptionId: null, checkoutId: null });
  // An id that is not of the provider's shape names nothing.
  const updated = fixture('event.subscription-updated');
  updated.data.object.id = '../v1/customers';
  expect(signed(updated).subscriptionId).toBeNull();
  const other = Buffer.from(JSON.stringify({ id: 'evt_x', type: 'charge.refunded', data: { object: { id: 'ch_1' } } }));
  expect(p.readEvent(other, signatureFor(other, 'whsec_test', NOW), NOW)).toEqual({ id: 'evt_x', type: 'charge.refunded', subscriptionId: null, checkoutId: null });
  expect(STRIPE_EVENT_TYPES).toEqual(['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed', 'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted', 'invoice.paid', 'invoice.payment_failed']);
});

test('an error answer, an answer that is not JSON and no answer are each the provider being down, and the key is in no error and no log line', async () => {
  const s = stripe({ 'POST /v1/checkout/sessions': { status: 401, body: fixture('error.invalid-key') }, 'GET /v1/subscriptions/sub_net': new TypeError('fetch failed') });
  const err = (await s.p.startCheckout(start).catch((e: unknown) => e)) as Error;
  expect(err).toBeInstanceOf(ProviderDown);
  await expect(s.p.subscription('sub_net')).rejects.toBeInstanceOf(ProviderDown);
  await expect(s.p.openPortal({ customerId: 'cus_1', returnUrl: 'https://a.example' })).rejects.toBeInstanceOf(ProviderDown);   // a 502 page
  expect(s.logged[0]).toEqual({ call: 'POST /v1/checkout/sessions', status: 401, type: 'invalid_request_error', code: undefined, requestId: 'req_1' });
  expect(s.logged[1]).toEqual({ call: 'GET /v1/subscriptions/sub_net', failure: 'TypeError' });
  expect(s.logged[2]).toEqual({ call: 'POST /v1/billing_portal/sessions', status: 502, type: undefined, code: undefined, requestId: 'req_502' });
  // The operator is given Stripe's own request id to look the call up by.
  expect(err.message).toContain('req_1');
  expect(JSON.stringify([err.message, String(err.stack), (err as Error & { cause?: unknown }).cause, s.logged])).not.toMatch(/sk_test|abc123|whsec|Invalid API Key/);
});

test('a time limit bounds every request, and running out of it is the provider being down', async () => {
  let seen: AbortSignal | undefined;
  const slow = ((_url: string | URL | Request, init?: RequestInit) => {
    seen = init?.signal ?? undefined;
    return Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
  }) as typeof fetch;
  const logged: object[] = [];
  const p = new StripeProvider({ config, log: { warn: () => undefined, error: (d) => { logged.push(d); } }, fetch: slow, timeoutMs: 50 });
  await expect(p.subscription('sub_1')).rejects.toBeInstanceOf(ProviderDown);
  expect(seen).toBeInstanceOf(AbortSignal);
  expect(logged).toEqual([{ call: 'GET /v1/subscriptions/sub_1', failure: 'TimeoutError' }]);
});

test('an answer in a shape this adapter does not read is the provider being down, with its request id, and is never taken as true', async () => {
  const s = stripe({
    'POST /v1/checkout/sessions': { body: { ...fixture('checkout-session.open'), url: null } },
    'POST /v1/billing_portal/sessions': { body: { id: 'bps_1' } },
    'GET /v1/subscriptions/sub_1': { body: { ...fixture('subscription.active'), customer: null } },
    'GET /v1/subscriptions/sub_2': { body: { ...fixture('subscription.active'), items: { data: [] } } },
    'GET /v1/checkout/sessions/cs_1': { body: { object: 'checkout.session', mode: 'subscription' } },
    'GET /v1/checkout/sessions/cs_3': { body: { ...fixture('checkout-session.open'), status: undefined } },
    'GET /v1/checkout/sessions/cs_2': { body: [1, 2] },
  });
  for (const call of [() => s.p.startCheckout(start), () => s.p.openPortal({ customerId: 'cus_1', returnUrl: 'https://a.example' }), () => s.p.subscription('sub_1'), () => s.p.checkout('cs_1'), () => s.p.checkout('cs_2'), () => s.p.checkout('cs_3')]) {
    const err = (await call().catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(ProviderDown);
    expect(err.message).toMatch(/req_\d+/);
  }
  expect(s.logged).toHaveLength(6);
  expect(s.logged[0]).toEqual({ call: 'POST /v1/checkout/sessions', requestId: 'req_1' });
  // A subscription with no item is read as having no plan and no period, not as an error.
  expect(await s.p.subscription('sub_2')).toMatchObject({ plan: null, periodEnd: null });
});

test('the configuration: every variable of PAYMENTS=stripe is asked for by name, a plan added needs its price and no code', () => {
  const env = { DATABASE_URL: 'postgres://u:p@localhost/db', SHORTLINE_DEV: '1', PAYMENTS: 'stripe', STRIPE_SECRET_KEY: 'sk_test_1', STRIPE_WEBHOOK_SECRET: 'whsec_1',
    STRIPE_PRICE_STARTER: 'price_s', STRIPE_PRICE_FARM: 'price_f', STRIPE_PRICE_OPERATION: 'price_o' };
  expect(loadConfig(env)).toMatchObject({ payments: 'stripe', stripe: { secretKey: 'sk_test_1', webhookSecret: 'whsec_1', prices: { starter: 'price_s', farm: 'price_f', operation: 'price_o' } } });
  expect(loadConfig({ ...env, PAYMENTS: '' })).toMatchObject({ payments: 'standin', stripe: null });
  for (const name of ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_PRICE_FARM']) expect(() => loadConfig({ ...env, [name]: '' })).toThrow(`${name} is required when PAYMENTS=stripe`);
  expect(() => loadConfig({ ...env, STRIPE_WEBHOOK_SECRET: 'secret' })).toThrow('STRIPE_WEBHOOK_SECRET must start with whsec_');
  expect(() => loadConfig({ ...env, STRIPE_PRICE_FARM: 'price_s' })).toThrow('Two plans have the same price');
  expect(() => loadConfig({ ...env, PAYMENTS: 'paypal' })).toThrow('PAYMENTS must be standin or stripe');
  expect(() => loadConfig({ DATABASE_URL: env.DATABASE_URL, PUBLIC_URL: 'https://a.example', FILES_DIR: '/tmp/x' })).toThrow('PAYMENTS is required unless SHORTLINE_DEV=1');
  // The stand-in is not refused here, on a real host or not: the start-up check of the launch (8b) refuses it.
  expect(loadConfig({ DATABASE_URL: env.DATABASE_URL, PUBLIC_URL: 'https://a.example', FILES_DIR: '/tmp/x', PAYMENTS: 'standin' })).toMatchObject({ payments: 'standin', stripe: null, devMode: false });
});
