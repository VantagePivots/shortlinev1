import { randomUUID } from 'node:crypto';
import { PLAN_IDS, isPlanId, planOf, priceText, type PlanId } from '@shortline/shared/plans';
import { withTransaction, type Pool, type PoolClient } from '../db.js';
import {
  BadDelivery, CHECKOUT_MARK, ProviderDown, TRIAL_END_LEAD_HOURS, signatureFor, signedBy,
  type CheckoutRequest, type PaymentProvider, type ProviderCheckout, type ProviderEvent, type ProviderSubscription,
} from './provider.js';

// A payment provider of Shortline's own for development and tests: it takes no card and charges nothing. It keeps its
// checkouts, subscriptions and portal visits in `core.standin`, serves two plain pages a person can click through, and
// tells what it did the way a provider does, as signed deliveries. A checkout of its can be paid until the moment it
// was told to close at, or until it is ended, and never after, as the real provider's. It grants paid plans with no
// card, so it must never be made on a real host: whoever makes it (the server's start-up) is the one that guards that.

export interface StandinDeps { pool: Pool; publicUrl: string; secret?: string; now?: () => Date }

/** The key its deliveries are signed with. It protects nothing: the stand-in is not a provider, and anyone can read this. */
const STANDIN_SECRET = 'standin-secret';

type Status = 'active' | 'past_due' | 'ended';
interface CheckoutBody {
  plan: PlanId; email: string; customerId: string | null; successUrl: string; cancelUrl: string;
  trialEnd: string | null; paid: boolean; subscriptionId: string | null;
  /** The moment its page closes by itself, and whether it was ended before that. */
  expiresAt: string; ended: boolean;
}
interface SubscriptionBody {
  customerId: string; plan: PlanId; status: Status; periodEnd: string; ends: boolean; trialing: boolean;
  /** The day of the month (UTC) its payments fall on: that of the moment it started, or of its trial's end. */
  anchorDay: number;
}
interface PortalBody { customerId: string; returnUrl: string }
interface Bodies { checkout: CheckoutBody; subscription: SubscriptionBody; portal: PortalBody }
type Kind = keyof Bodies;
type Db = Pool | PoolClient;
type Told = Omit<ProviderEvent, 'id'>;

/**
 * The same time of the next month in UTC, on the day `anchorDay` (the day of the month the plan's payments fall on, the
 * day of `d` when not given); a day past that month's end is its last day, and the month after goes back to the anchor.
 */
function monthOn(d: Date, anchorDay = d.getUTCDate()): Date {
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(anchorDay, lastDay), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()));
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const PAGE_TEXT = 'This page stands in for the payment provider while Shortline is being developed and tested. No card is asked for and nothing is charged.';
const CLOSED_TEXT = 'This payment page has closed. Nothing was charged.';

interface Button { value: string; label: string }

function pageHtml(lines: string[], buttons: Button[]): string {
  const form = buttons.map((b) => `    <button type="submit" name="do" value="${escapeHtml(b.value)}">${escapeHtml(b.label)}</button>`);
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<link rel="icon" href="data:,">',
    '<title>Stand-in payment page</title>',
    '<style>',
    'body { margin: 0; padding: 16px; font: 16px/1.5 system-ui, sans-serif; }',
    'main { max-width: 360px; margin: 0 auto; }',
    'form { display: flex; flex-direction: column; gap: 12px; }',
    'button { min-height: 48px; font: inherit; }',
    '</style>',
    '</head>',
    '<body>',
    '<main>',
    '  <h1>Stand-in payment page</h1>',
    `  <p>${PAGE_TEXT}</p>`,
    ...lines.map((l) => `  <p>${escapeHtml(l)}</p>`),
    '  <form method="post">',
    ...form,
    '  </form>',
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

/** The buttons of a portal's page: none but the way back once there is no subscription left to change. */
function portalButtons(sub: SubscriptionBody | null): Button[] {
  const back = { value: 'back', label: 'Back to Shortline' };
  if (!sub || sub.status === 'ended') return [back];
  return [
    ...PLAN_IDS.filter((id) => id !== sub.plan).map((id) => ({ value: `move:${id}`, label: `Move to ${planOf(id).name}` })),
    { value: 'fail', label: 'The card fails' },
    { value: 'fix', label: 'The card is put right' },
    { value: 'stop:period', label: 'Stop the plan at the end of what is paid' },
    { value: 'stop:now', label: 'Stop the plan now' },
    back,
  ];
}

export class StandinProvider implements PaymentProvider {
  readonly name = 'standin' as const;
  /**
   * Where each thing it does is told, as the provider's deliveries are: the bytes and their signature. Nothing is told
   * while `silent`. It is called after the change is made, and is told each thing once: it should only store what it is
   * given, since a throw reaches the caller of the change that was made all the same.
   */
  deliver: (raw: Buffer, signature: string) => Promise<void> = async () => undefined;
  silent = false;
  private readonly pool: Pool;
  private readonly publicUrl: string;
  private readonly secret: string;
  private readonly now: () => Date;

  constructor(deps: StandinDeps) {
    this.pool = deps.pool;
    this.publicUrl = deps.publicUrl.replace(/\/+$/, '');
    this.secret = deps.secret ?? STANDIN_SECRET;
    this.now = deps.now ?? (() => new Date());
  }

  async startCheckout(r: CheckoutRequest): Promise<{ id: string; url: string }> {
    // Refused as the real provider refuses it, so a caller that gets the window wrong fails its tests too.
    if (r.trialEnd && r.trialEnd.getTime() - this.now().getTime() < TRIAL_END_LEAD_HOURS * 3_600_000) {
      throw new ProviderDown(`The stand-in refuses a trial end less than ${TRIAL_END_LEAD_HOURS} hours ahead: ${r.trialEnd.toISOString()}`);
    }
    const id = `sc_${randomUUID()}`;
    const body: CheckoutBody = {
      plan: r.plan, email: r.email, customerId: r.customerId, successUrl: r.successUrl, cancelUrl: r.cancelUrl,
      trialEnd: r.trialEnd ? r.trialEnd.toISOString() : null, paid: false, subscriptionId: null,
      expiresAt: r.expiresAt.toISOString(), ended: false,
    };
    await this.insert(this.pool, 'checkout', id, r.accountId, body);
    return { id, url: this.pageUrl('checkout', id) };
  }

  async openPortal(r: { customerId: string; returnUrl: string }): Promise<{ url: string }> {
    const id = `sp_${randomUUID()}`;
    const { rows } = await this.pool.query<{ account_id: string | null }>(
      `select account_id from core.standin where kind = 'subscription' and body->>'customerId' = $1 order by created_at, id limit 1`, [r.customerId],
    );
    await this.insert(this.pool, 'portal', id, rows[0]?.account_id ?? null, { customerId: r.customerId, returnUrl: r.returnUrl });
    return { url: this.pageUrl('portal', id) };
  }

  async checkout(id: string): Promise<ProviderCheckout | null> {
    const row = await this.read(this.pool, 'checkout', id);
    return row ? this.checkoutOf(id, row) : null;
  }

  async endCheckout(id: string): Promise<ProviderCheckout | null> {
    return withTransaction(this.pool, async (c) => {
      // Taken as `pay` takes it, so a checkout paid and ended at once is one or the other.
      const row = await this.read(c, 'checkout', id, true);
      if (!row) return null;
      if (this.isOpen(row.body)) {
        row.body = { ...row.body, ended: true };
        await this.write(c, id, row.body);
      }
      return this.checkoutOf(id, row);
    });
  }

  /** Whether the checkout's page can still be paid. */
  private isOpen(b: CheckoutBody): boolean {
    return !b.paid && !b.ended && this.now().getTime() < Date.parse(b.expiresAt);
  }

  private checkoutOf(id: string, row: { accountId: string | null; body: CheckoutBody }): ProviderCheckout {
    const b = row.body;
    return { id, accountId: row.accountId, paid: b.paid, open: this.isOpen(b), completed: b.paid, customerId: b.customerId, subscriptionId: b.subscriptionId };
  }

  async subscription(id: string): Promise<ProviderSubscription | null> {
    const row = await this.read(this.pool, 'subscription', id);
    if (!row) return null;
    const b = row.body;
    return { id, customerId: b.customerId, status: b.status, plan: b.plan, periodEnd: new Date(b.periodEnd), ends: b.ends, trialing: b.trialing };
  }

  readEvent(raw: Buffer, signature: string | undefined, now: Date): ProviderEvent {
    if (!signedBy(raw, signature, this.secret, now)) throw new BadDelivery();
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new BadDelivery();
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new BadDelivery();
    const e = parsed as Record<string, unknown>;
    const text = (v: unknown) => typeof v === 'string' && v !== '';
    const textOrNull = (v: unknown) => v === null || text(v);
    if (!text(e.id) || !text(e.type) || !textOrNull(e.subscriptionId) || !textOrNull(e.checkoutId)) throw new BadDelivery();
    return { id: e.id as string, type: e.type as string, subscriptionId: e.subscriptionId as string | null, checkoutId: e.checkoutId as string | null };
  }

  /**
   * A customer and a subscription: a month on, or from the checkout's trial end. Paid twice, it answers the same and
   * makes nothing more. One that was ended, or whose time has run out, can no longer be paid: it throws.
   */
  async pay(checkoutId: string): Promise<string> {
    const { back, told } = await withTransaction(this.pool, async (c): Promise<{ back: string; told: Told | null }> => {
      const row = await this.read(c, 'checkout', checkoutId, true);
      if (!row) throw new Error(`The stand-in has no checkout ${checkoutId}`);
      const b = row.body;
      const back = b.successUrl.split(CHECKOUT_MARK).join(checkoutId);
      if (b.paid) return { back, told: null };
      if (!this.isOpen(b)) throw new Error(`The stand-in's checkout ${checkoutId} can no longer be paid`);
      // One account's checkouts paid at once wait for each other here, so its first paid checkout makes its only customer.
      if (b.customerId === null && row.accountId !== null) await c.query(`select pg_advisory_xact_lock(hashtext('core.standin customer ' || $1))`, [row.accountId]);
      const customerId = b.customerId ?? (await this.customerOf(c, row.accountId)) ?? `scu_${randomUUID()}`;
      const subscriptionId = `ss_${randomUUID()}`;
      const trialing = b.trialEnd !== null;
      const start = b.trialEnd ? new Date(b.trialEnd) : this.now();
      const periodEnd = b.trialEnd ?? monthOn(start).toISOString();
      const anchorDay = start.getUTCDate();
      await this.insert(c, 'subscription', subscriptionId, row.accountId, { customerId, plan: b.plan, status: 'active', periodEnd, ends: false, trialing, anchorDay });
      await this.write(c, checkoutId, { ...b, customerId, paid: true, subscriptionId });
      return { back, told: { type: 'checkout.completed', subscriptionId, checkoutId } };
    });
    if (told) await this.tell(told);
    return back;
  }

  /** Nothing is made. */
  async leave(checkoutId: string): Promise<string> {
    const row = await this.read(this.pool, 'checkout', checkoutId);
    if (!row) throw new Error(`The stand-in has no checkout ${checkoutId}`);
    return row.body.cancelUrl;
  }

  async move(subscriptionId: string, plan: PlanId): Promise<void> {
    await this.change(subscriptionId, (b) => [{ ...b, plan }, 'subscription.updated']);
  }

  /** The payment fails. */
  async fail(subscriptionId: string): Promise<void> {
    await this.change(subscriptionId, (b) => [{ ...b, status: 'past_due' }, 'payment.failed']);
  }

  /** Paid again. */
  async fix(subscriptionId: string): Promise<void> {
    await this.change(subscriptionId, (b) => [{ ...b, status: 'active' }, 'payment.paid']);
  }

  /** The paid time moves on a month, and a trial is over; a plan that ends with what is paid ends instead. */
  async renew(subscriptionId: string): Promise<void> {
    await this.change(subscriptionId, (b) => b.ends
      ? [{ ...b, status: 'ended' }, 'subscription.ended']
      : [{ ...b, status: 'active', periodEnd: monthOn(new Date(b.periodEnd), b.anchorDay).toISOString(), trialing: false }, 'payment.paid']);
  }

  /** Ends with what is paid, or now. */
  async stop(subscriptionId: string, when: 'period' | 'now'): Promise<void> {
    await this.change(subscriptionId, (b) => when === 'period'
      ? [{ ...b, ends: true }, 'subscription.updated']
      : [{ ...b, status: 'ended' }, 'subscription.ended']);
  }

  /** The stand-in's page for a checkout or a portal, as HTML; null when it has none of that id. */
  async page(kind: 'checkout' | 'portal', id: string): Promise<string | null> {
    if (kind === 'checkout') {
      const row = await this.read(this.pool, 'checkout', id);
      if (!row) return null;
      const plan = planOf(row.body.plan);
      // Closed unpaid, it offers nothing but the way back, as the provider's own closed page does.
      if (!row.body.paid && !this.isOpen(row.body)) return pageHtml([CLOSED_TEXT], [{ value: 'leave', label: 'Back to Shortline' }]);
      const first = row.body.trialEnd ? [`The first payment is taken on ${row.body.trialEnd.slice(0, 10)}; nothing is taken before then.`] : [];
      return pageHtml([row.body.email, ...first], [
        { value: 'pay', label: `Pay for ${plan.name}, ${priceText(plan.monthlyCents)} a month` },
        { value: 'leave', label: 'Go back without paying' },
      ]);
    }
    const row = await this.read(this.pool, 'portal', id);
    if (!row) return null;
    const sub = await this.subscriptionOf(this.pool, row.body.customerId);
    return pageHtml([], portalButtons(sub?.body ?? null));
  }

  /**
   * What pressing one of a page's buttons does (`action` is the button's `do`): where the person goes next; `gone` when
   * there is no page of that id; `invalid` when the page has no such button now. After any portal button but the way
   * back, the person is shown the portal's page again.
   */
  async press(kind: 'checkout' | 'portal', id: string, action: string): Promise<{ to: string } | 'gone' | 'invalid'> {
    if (kind === 'checkout') {
      const row = await this.read(this.pool, 'checkout', id);
      if (!row) return 'gone';
      if (action === 'pay') return row.body.paid || this.isOpen(row.body) ? { to: await this.pay(id) } : 'invalid';
      if (action === 'leave') return { to: await this.leave(id) };
      return 'invalid';
    }
    const row = await this.read(this.pool, 'portal', id);
    if (!row) return 'gone';
    const sub = await this.subscriptionOf(this.pool, row.body.customerId);
    if (!portalButtons(sub?.body ?? null).some((b) => b.value === action)) return 'invalid';
    if (action === 'back') return { to: row.body.returnUrl };
    const subscriptionId = sub!.id;
    const [verb, arg] = action.split(':');
    if (verb === 'move' && isPlanId(arg)) await this.move(subscriptionId, arg);
    else if (action === 'fail') await this.fail(subscriptionId);
    else if (action === 'fix') await this.fix(subscriptionId);
    else if (action === 'stop:period') await this.stop(subscriptionId, 'period');
    else if (action === 'stop:now') await this.stop(subscriptionId, 'now');
    return { to: this.pageUrl('portal', id) };
  }

  private pageUrl(kind: 'checkout' | 'portal', id: string): string {
    return `${this.publicUrl}/api/standin/${kind}/${id}`;
  }

  /** Changes a subscription that has not ended, and tells what happened; an ended one stays as it is and nothing is told. */
  private async change(id: string, how: (b: SubscriptionBody) => [SubscriptionBody, string]): Promise<void> {
    const told = await withTransaction(this.pool, async (c): Promise<Told | null> => {
      const row = await this.read(c, 'subscription', id, true);
      if (!row) throw new Error(`The stand-in has no subscription ${id}`);
      if (row.body.status === 'ended') return null;
      const [body, type] = how(row.body);
      await this.write(c, id, body);
      return { type, subscriptionId: id, checkoutId: null };
    });
    if (told) await this.tell(told);
  }

  private async tell(what: Told): Promise<void> {
    if (this.silent) return;
    const event: ProviderEvent = { id: `se_${randomUUID()}`, ...what };
    const raw = Buffer.from(JSON.stringify(event));
    await this.deliver(raw, signatureFor(raw, this.secret, this.now()));
  }

  /** The customer the account's first paid checkout made, if any. */
  private async customerOf(db: Db, accountId: string | null): Promise<string | null> {
    if (accountId === null) return null;
    const { rows } = await db.query<{ customer_id: string }>(
      `select body->>'customerId' as customer_id from core.standin
        where kind = 'checkout' and account_id = $1 and body @> '{"paid": true}' and body->>'customerId' is not null
        order by created_at, id limit 1`, [accountId],
    );
    return rows[0]?.customer_id ?? null;
  }

  /** The customer's subscription a portal changes: its latest that has not ended, else its latest. */
  private async subscriptionOf(db: Db, customerId: string): Promise<{ id: string; body: SubscriptionBody } | null> {
    const { rows } = await db.query<{ id: string; body: SubscriptionBody }>(
      `select id, body from core.standin where kind = 'subscription' and body->>'customerId' = $1
        order by body->>'status' = 'ended', created_at desc, id desc limit 1`, [customerId],
    );
    return rows[0] ?? null;
  }

  private async read<K extends Kind>(db: Db, kind: K, id: string, lock = false): Promise<{ accountId: string | null; body: Bodies[K] } | null> {
    const { rows } = await db.query<{ account_id: string | null; body: Bodies[K] }>(
      `select account_id, body from core.standin where id = $1 and kind = $2${lock ? ' for update' : ''}`, [id, kind],
    );
    const row = rows[0];
    if (!row) return null;
    if ('plan' in row.body && !isPlanId(row.body.plan)) throw new Error(`The stand-in's ${kind} ${id} names no plan`);
    return { accountId: row.account_id, body: row.body };
  }

  private async insert<K extends Kind>(db: Db, kind: K, id: string, accountId: string | null, body: Bodies[K]): Promise<void> {
    await db.query('insert into core.standin (id, kind, account_id, body) values ($1, $2, $3, $4)', [id, kind, accountId, JSON.stringify(body)]);
  }

  private async write(db: Db, id: string, body: CheckoutBody | SubscriptionBody): Promise<void> {
    await db.query('update core.standin set body = $2 where id = $1', [id, JSON.stringify(body)]);
  }
}
