import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { ProviderDown, signatureFor } from '../src/billing/provider.js';
import { StandinProvider } from '../src/billing/standin.js';
import { makeBilling } from '../src/billing/start.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

test('the account’s billing over HTTP: the owner’s only, a plan paid for through the stand-in’s page, and back', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  const member = await h.invitedMember(o.cookie, 'sam@example.com');
  const call = (cookie: string | null, method: 'GET' | 'POST', url: string, payload?: object) => h.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload ? { payload } : {}) });
  expect((await call(o.cookie, 'GET', '/api/account/billing')).json()).toMatchObject({ state: 'trial', plan: 'starter', trialDaysLeft: 30, waiting: false });
  for (const [method, url] of [['GET', '/api/account/billing'], ['POST', '/api/account/billing/checkout'], ['POST', '/api/account/billing/portal'], ['POST', '/api/account/billing/confirm']] as const) {
    expect([url, (await call(member.cookie, method, url, method === 'POST' ? {} : undefined)).statusCode, (await call(null, method, url)).statusCode]).toEqual([url, 403, 401]);
  }
  const { url } = (await call(o.cookie, 'POST', '/api/account/billing/checkout', { plan: 'starter' })).json();
  const path = new URL(url).pathname;
  const page = await h.app.inject({ method: 'GET', url: path });
  expect([page.statusCode, page.headers['content-type'], page.headers['cache-control']]).toEqual([200, 'text/html; charset=utf-8', 'no-store']);
  const paid = await h.app.inject({ method: 'POST', url: path, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'do=pay' });
  expect(paid.statusCode).toBe(303);
  const back = new URL(String(paid.headers.location));
  expect([back.pathname, back.searchParams.get('checkout')]).toEqual(['/account', path.split('/').at(-1)]);
  const confirmed = (await call(o.cookie, 'POST', '/api/account/billing/confirm', { checkout: back.searchParams.get('checkout') })).json();
  // Paid in the trial: active, and its plan starts the day after the trial's last day.
  expect(confirmed).toMatchObject({ state: 'active', hasPaymentDetails: true, trialDaysLeft: null, nextPaymentOn: null });
  expect(confirmed.startsOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect((await h.app.inject({ method: 'POST', url: path, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'do=dance' })).statusCode).toBe(422);
  expect((await h.app.inject({ method: 'GET', url: '/api/standin/checkout/sc_nope' })).statusCode).toBe(404);
});

test('going back without paying comes through the server, which ends that checkout before the account page is drawn', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  const member = await h.invitedMember(o.cookie, 'sam@example.com');
  const post = (path: string, payload: string) => h.app.inject({ method: 'POST', url: path, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload });
  const begin = async () => new URL((await h.app.inject({ method: 'POST', url: '/api/account/billing/checkout', headers: { cookie: o.cookie }, payload: { plan: 'farm' } })).json().url).pathname;
  const billing = async () => (await h.app.inject({ method: 'GET', url: '/api/account/billing', headers: { cookie: o.cookie } })).json();
  const first = await begin();
  expect(await billing()).toMatchObject({ state: 'trial', waiting: true });
  // The stand-in sends the person where the provider would: to the server's own address for a way back unpaid.
  const left = await post(first, 'do=leave');
  expect(left.statusCode).toBe(303);
  const leftUrl = new URL(String(left.headers.location));
  expect([leftUrl.origin, leftUrl.pathname, leftUrl.searchParams.get('mark')]).toEqual(['http://localhost:5173', '/api/account/billing/left', expect.stringMatching(/^[0-9a-f]{32}$/)]);
  const leftPath = `${leftUrl.pathname}${leftUrl.search}`;
  // Someone who is not signed in, and someone who is not the owner, are sent on to the page and change nothing.
  for (const cookie of [null, member.cookie]) {
    const res = await h.app.inject({ method: 'GET', url: leftPath, ...(cookie ? { headers: { cookie } } : {}) });
    expect([res.statusCode, res.headers.location, res.headers['cache-control']]).toEqual([303, 'http://localhost:5173/account?left=1', 'no-store']);
  }
  expect(await billing()).toMatchObject({ waiting: true });
  // The owner: the checkout is ended at the provider, and the account's answer no longer says it is waiting.
  // A link without the checkout's own marker, or with another's, changes nothing and still sends the person on.
  for (const url of ['/api/account/billing/left', '/api/account/billing/left?mark=nope']) {
    const stale = await h.app.inject({ method: 'GET', url, headers: { cookie: o.cookie } });
    expect([stale.statusCode, stale.headers.location]).toEqual([303, 'http://localhost:5173/account?left=1']);
    expect(await billing()).toMatchObject({ waiting: true });
  }
  const back = await h.app.inject({ method: 'GET', url: leftPath, headers: { cookie: o.cookie } });
  expect([back.statusCode, back.headers.location]).toEqual([303, 'http://localhost:5173/account?left=1']);
  expect(await billing()).toMatchObject({ state: 'trial', waiting: false, hasPaymentDetails: false });
  expect(await h.provider.checkout(first.split('/').at(-1)!)).toMatchObject({ open: false, paid: false });
  // The page left behind says it has closed and takes no payment; a new one is begun at once and paid.
  expect((await h.app.inject({ method: 'GET', url: first })).body).toContain('This payment page has closed. Nothing was charged.');
  expect((await post(first, 'do=pay')).statusCode).toBe(422);
  const second = await begin();
  expect(second).not.toBe(first);
  const paid = new URL(String((await post(second, 'do=pay')).headers.location));
  expect((await h.app.inject({ method: 'POST', url: '/api/account/billing/confirm', headers: { cookie: o.cookie }, payload: { checkout: paid.searchParams.get('checkout') } })).json())
    .toMatchObject({ state: 'active', plan: 'farm', waiting: false });
  // A provider that cannot be asked: the person still reaches the page, and the checkout is as it was.
  const other = await h.signUpVerified('other@example.com');
  const theirs = new URL((await h.app.inject({ method: 'POST', url: '/api/account/billing/checkout', headers: { cookie: other.cookie }, payload: { plan: 'starter' } })).json().url).pathname.split('/').at(-1)!;
  const real = h.provider.checkout.bind(h.provider);
  h.provider.checkout = async () => { throw new ProviderDown('x'); };
  const theirMark = new URL(await h.provider.leave(theirs)).searchParams.get('mark');
  const down = await h.app.inject({ method: 'GET', url: `/api/account/billing/left?mark=${theirMark}`, headers: { cookie: other.cookie } });
  h.provider.checkout = real;
  expect([down.statusCode, down.headers.location]).toEqual([303, 'http://localhost:5173/account?left=1']);
  expect((await h.provider.checkout(theirs))!.open).toBe(true);
});

test('the stand-in’s pages: a page that is gone, a button that is not there, a portal and the way back', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  const post = (path: string, payload: string | undefined) => h.app.inject({ method: 'POST', url: path, headers: { 'content-type': 'application/x-www-form-urlencoded' }, ...(payload === undefined ? {} : { payload }) });
  const gone = await h.app.inject({ method: 'GET', url: '/api/standin/portal/sp_nope' });
  expect([gone.statusCode, gone.headers['content-type'], gone.body]).toEqual([404, 'text/html; charset=utf-8', 'This page is no longer here.']);
  expect((await post('/api/standin/checkout/sc_nope', 'do=pay')).statusCode).toBe(404);
  const { url } = (await h.app.inject({ method: 'POST', url: '/api/account/billing/checkout', headers: { cookie: o.cookie }, payload: { plan: 'farm' } })).json();
  const path = new URL(url).pathname;
  for (const payload of [undefined, '', 'do=', 'do=move:farm', 'x=1']) {
    const res = await post(path, payload);
    expect([payload, res.statusCode, res.json()]).toEqual([payload, 422, { error: { code: 'invalid', message: 'That request could not be read' } }]);
  }
  const back = new URL(String((await post(path, 'do=pay')).headers.location));
  await h.app.inject({ method: 'POST', url: '/api/account/billing/confirm', headers: { cookie: o.cookie }, payload: { checkout: back.searchParams.get('checkout') } });
  const portal = await h.app.inject({ method: 'POST', url: '/api/account/billing/portal', headers: { cookie: o.cookie } });
  expect(portal.statusCode).toBe(200);
  const portalPath = new URL(portal.json().url).pathname;
  expect((await post(portalPath, 'do=move:starter')).headers.location).toBe(`http://localhost:5173${portalPath}`);
  expect((await post(portalPath, 'do=back')).headers.location).toBe('http://localhost:5173/account');
  expect((await post(portalPath, 'do=pay')).statusCode).toBe(422);
  // What is done on the portal's page is told by an event, stored.
  expect((await h.pool.query('select type from core.payment_events order by type')).rows.map((r) => r.type)).toContain('subscription.updated');
});

test('the provider’s deliveries: read from the bytes as they came, stored once, answered at once, refused when they are not its', async () => {
  const h = await makeHarness();
  const body = JSON.stringify({ id: 'se_1', type: 'payment.paid', subscriptionId: 'ss_none', checkoutId: null });
  const post = (payload: string, signature?: string) => h.app.inject({ method: 'POST', url: '/api/billing/events', payload,
    headers: { 'content-type': 'application/json', ...(signature ? { 'stripe-signature': signature } : {}) } });
  const good = signatureFor(Buffer.from(body), 'standin-secret', new Date());
  expect([(await post(body, good)).statusCode, (await post(body, good)).json()]).toEqual([200, { received: true }]);
  expect((await h.pool.query('select id, type from core.payment_events')).rows).toEqual([{ id: 'se_1', type: 'payment.paid' }]);
  // The same event with its spaces changed is not what was signed.
  for (const res of [await post(body), await post(body.replace('":"', '": "'), good), await post('not json', good), await post(body, 't=1,v1=00')]) {
    expect([res.statusCode, res.json()]).toEqual([400, { error: { code: 'invalid', message: 'That delivery could not be read' } }]);
  }
  expect((await h.pool.query('select count(*)::int as n from core.payment_events')).rows).toEqual([{ n: 1 }]);
  // Every other route still reads JSON as JSON.
  expect((await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'x@example.com', password: 'y' } })).statusCode).toBe(401);
});

test('a delivery is answered before it is applied, and the route itself starts the pass that applies it', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  const checkout = (await h.app.inject({ method: 'POST', url: '/api/account/billing/checkout', headers: { cookie: o.cookie }, payload: { plan: 'farm' } })).json().url.split('/').at(-1) as string;
  h.provider.silent = true;
  await h.provider.pay(checkout);
  const sub = (await h.provider.checkout(checkout))!.subscriptionId;
  // The provider's answer is held, as a slow one would be.
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  const real = h.provider.subscription.bind(h.provider);
  h.provider.subscription = async (id) => { await gate; return real(id); };
  const body = JSON.stringify({ id: 'se_9', type: 'checkout.completed', subscriptionId: sub, checkoutId: checkout });
  const posted = h.app.inject({ method: 'POST', url: '/api/billing/events', payload: body,
    headers: { 'content-type': 'application/json', 'stripe-signature': signatureFor(Buffer.from(body), 'standin-secret', new Date()) } });
  // The answer comes while the provider's is still held: a route that waited for the pass would never answer, and the test would end at its time limit.
  expect((await posted).json()).toEqual({ received: true });
  const state = async () => (await h.pool.query('select state, plan from core.billing where account_id = $1', [o.accountId])).rows;
  expect(await state()).toEqual([{ state: 'trial', plan: 'starter' }]);
  expect((await h.pool.query('select applied_at from core.payment_events')).rows).toEqual([{ applied_at: null }]);
  // Nobody asks for the pass: the route's own is the one that applies it once the provider answers.
  open();
  await vi.waitFor(async () => expect(await state()).toEqual([{ state: 'active', plan: 'farm' }]), { timeout: 5000 });
});

test('on a real host the stand-in is not there: its addresses answer as any other unknown address does', async () => {
  const h = await makeHarness();
  const config = loadConfig({ DATABASE_URL: 'postgres://u:p@localhost/db', SHORTLINE_DEV: '1', PAYMENTS: 'stripe', STRIPE_SECRET_KEY: 'sk_test_1', STRIPE_WEBHOOK_SECRET: 'whsec_1',
    STRIPE_PRICE_STARTER: 'price_s', STRIPE_PRICE_FARM: 'price_f', STRIPE_PRICE_OPERATION: 'price_o' });
  const quiet = { warn: () => undefined, error: () => undefined };
  const billing = makeBilling({ pool: h.pool, config, mailer: h.mailer, log: quiet });
  expect(billing.provider.name).toBe('stripe');
  const app = buildApp({ pool: h.pool, mailer: h.mailer, config, files: h.files, mail: billing.mail, billing, health: h.health, reads: h.reads, signUpOpen: true });
  try {
    const ask = async (method: 'GET' | 'POST', url: string) => {
      const res = await app.inject({ method, url, ...(method === 'POST' ? { headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'do=pay' } : {}) });
      return [res.statusCode, res.headers['content-type'], res.body];
    };
    for (const method of ['GET', 'POST'] as const) {
      const unknown = await ask(method, '/api/nothing/here/sc_x');
      expect(unknown[0]).toBe(404);
      for (const url of ['/api/standin/checkout/sc_x', '/api/standin/portal/sp_x']) expect([method, url, await ask(method, url)]).toEqual([method, url, unknown]);
    }
  } finally {
    await app.close();
  }
});
