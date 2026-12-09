import { randomUUID } from 'node:crypto';
import { PLAN_IDS, type PlanId } from '@shortline/shared/plans';
import type { StripeConfig } from '../config.js';
import {
  BadDelivery, CHECKOUT_MARK, DELIVERY_TOLERANCE_SECONDS, ProviderDown, signedBy,
  type CheckoutRequest, type PaymentProvider, type ProviderCheckout, type ProviderEvent, type ProviderSubscription, type SubStatus,
} from './provider.js';
import { isUuid } from '../lib/common.js';
import type { BillingLog } from './service.js';

// The payment provider on a real server: Stripe's HTTP API over fetch, and its webhook deliveries checked with
// node:crypto. Each request and each field read here is one Stripe's documentation names (server/test/fixtures/stripe/
// SOURCES.md says which page and when it was read). Nothing an event carries is believed but which thing it is about:
// the service reads that thing again from here before it changes an account.

/** The API version every request names, so an answer's shape is the one this file was written to. */
export const STRIPE_API_VERSION = '2026-11-18.endive';

/** The events the webhook endpoint is registered for. */
export const STRIPE_EVENT_TYPES: readonly string[] = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.paid',
  'invoice.payment_failed',
];

export interface StripeDeps {
  config: StripeConfig;
  log: BillingLog;
  fetch?: typeof fetch;
  /** The longest one request may take, in milliseconds (10000 when not given). */
  timeoutMs?: number;
}

const API = 'https://api.stripe.com';
const DEFAULT_TIMEOUT_MS = 10_000;
/** A Checkout Session's id is at most 66 characters; every id this file sends in a path is held to the same shape. */
const ID_SHAPE = /^[A-Za-z0-9_]{1,66}$/;

const STATUSES: Record<string, SubStatus> = {
  active: 'active', trialing: 'active',
  past_due: 'past_due', unpaid: 'past_due', paused: 'past_due',
  canceled: 'ended', incomplete_expired: 'ended',
  incomplete: 'pending',
};

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
/** An id as Stripe writes it: text, or an object expanded in its place, which holds it as `id`. Null when it is neither, or not an id's shape. */
function idOf(v: unknown): string | null {
  const id = isObject(v) ? v.id : v;
  return typeof id === 'string' && ID_SHAPE.test(id) ? id : null;
}

/** One answer from Stripe: its JSON, and the id Stripe gave the request, for the operator to look it up by. */
interface Answer { body: Json; requestId: string | undefined }

export class StripeProvider implements PaymentProvider {
  readonly name = 'stripe' as const;
  private readonly config: StripeConfig;
  private readonly log: BillingLog;
  private readonly fetch: typeof fetch;
  private readonly timeoutMs: number;
  private readonly planOfPrice: Map<string, PlanId>;

  constructor(deps: StripeDeps) {
    this.config = deps.config;
    this.log = deps.log;
    this.fetch = deps.fetch ?? globalThis.fetch;
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.planOfPrice = new Map(PLAN_IDS.map((id) => [deps.config.prices[id], id]));
  }

  async startCheckout(r: CheckoutRequest): Promise<{ id: string; url: string }> {
    const form: Record<string, string> = {
      mode: 'subscription',
      'line_items[0][price]': this.config.prices[r.plan],
      'line_items[0][quantity]': '1',
      success_url: r.successUrl.replace(CHECKOUT_MARK, '{CHECKOUT_SESSION_ID}'),
      cancel_url: r.cancelUrl,
      client_reference_id: r.accountId,
      // Cards only: a payment that takes days to arrive is never offered, whatever the Stripe account's settings have on.
      'payment_method_types[0]': 'card',
    };
    if (r.customerId) form.customer = r.customerId;
    else form.customer_email = r.email;
    // The first payment is taken when the trial ends, not when the card is given.
    if (r.trialEnd) form['subscription_data[trial_end]'] = String(Math.floor(r.trialEnd.getTime() / 1000));
    // Stripe itself closes the page at this moment: a checkout nobody came back from cannot be paid after it.
    form.expires_at = String(Math.floor(r.expiresAt.getTime() / 1000));
    const call = 'POST /v1/checkout/sessions';
    const a = (await this.request(call, form))!;
    const id = idOf(a.body.id);
    const url = text(a.body.url);
    if (!id || !url) throw this.unreadable(call, a);
    return { id, url };
  }

  async openPortal(r: { customerId: string; returnUrl: string }): Promise<{ url: string }> {
    const call = 'POST /v1/billing_portal/sessions';
    const a = (await this.request(call, { customer: r.customerId, return_url: r.returnUrl }))!;
    const url = text(a.body.url);
    if (!url) throw this.unreadable(call, a);
    return { url };
  }

  async checkout(id: string): Promise<ProviderCheckout | null> {
    if (!ID_SHAPE.test(id)) return null;
    const call = `GET /v1/checkout/sessions/${id}`;
    const a = await this.request(call);
    if (!a) return null;
    const b = a.body;
    const readId = idOf(b.id);
    if (!readId || typeof b.mode !== 'string' || typeof b.payment_status !== 'string' || typeof b.status !== 'string') throw this.unreadable(call, a);
    if (b.mode !== 'subscription') return null;
    const reference = text(b.client_reference_id);
    return {
      id: readId,
      accountId: reference !== null && isUuid(reference) ? reference : null,
      paid: b.payment_status === 'paid' || b.payment_status === 'no_payment_required',
      // `complete` and `expired` are the other two: neither can be paid on its page, and only `complete` can come to a plan.
      open: b.status === 'open',
      completed: b.status === 'complete',
      customerId: idOf(b.customer),
      subscriptionId: idOf(b.subscription),
    };
  }

  async endCheckout(id: string): Promise<ProviderCheckout | null> {
    if (!ID_SHAPE.test(id)) return null;
    // Stripe expires only a session that is open, and answers an error for any other. Whatever it answers, the session
    // is read again and that reading is what is true: closed, paid a moment before, or unknown.
    let refused: ProviderDown | null = null;
    try {
      await this.request(`POST /v1/checkout/sessions/${id}/expire`, {});
    } catch (e) {
      if (!(e instanceof ProviderDown)) throw e;
      refused = e;
    }
    const now = await this.checkout(id);
    if (now?.open) throw refused ?? new ProviderDown(`POST /v1/checkout/sessions/${id}/expire was answered and the checkout is still open`);
    return now;
  }

  async subscription(id: string): Promise<ProviderSubscription | null> {
    if (!ID_SHAPE.test(id)) return null;
    const call = `GET /v1/subscriptions/${id}`;
    const a = await this.request(call);
    if (!a) return null;
    const b = a.body;
    const readId = idOf(b.id);
    const customerId = idOf(b.customer);
    if (!readId || !customerId || typeof b.status !== 'string') throw this.unreadable(call, a);
    let status = STATUSES[b.status];
    if (!status) {
      this.log.error({ call, status: b.status, requestId: a.requestId }, 'the payment provider gave a subscription a status this adapter does not know');
      status = 'pending';
    }
    // The period's end is on the item, not on the subscription.
    const items = isObject(b.items) && Array.isArray(b.items.data) ? b.items.data : [];
    const item: unknown = items[0];
    const price = isObject(item) && isObject(item.price) ? text(item.price.id) : null;
    const end = isObject(item) ? item.current_period_end : undefined;
    return {
      id: readId,
      customerId,
      status,
      plan: price === null ? null : this.planOfPrice.get(price) ?? null,
      periodEnd: typeof end === 'number' && Number.isFinite(end) ? new Date(end * 1000) : null,
      ends: b.cancel_at_period_end === true || b.cancel_at != null,
      trialing: b.status === 'trialing',
    };
  }

  readEvent(raw: Buffer, signature: string | undefined, now: Date): ProviderEvent {
    if (!signedBy(raw, signature, this.config.webhookSecret, now, DELIVERY_TOLERANCE_SECONDS)) throw new BadDelivery();
    let event: unknown;
    try {
      event = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new BadDelivery();
    }
    if (!isObject(event) || !text(event.id) || !text(event.type) || !isObject(event.data) || !isObject(event.data.object)) throw new BadDelivery();
    const id = event.id as string;
    const type = event.type as string;
    const object = event.data.object;
    if (type.startsWith('customer.subscription.')) return { id, type, subscriptionId: idOf(object.id), checkoutId: null };
    if (type.startsWith('invoice.')) {
      // Since API version 2025-03-31 an invoice names its subscription under `parent`; before, at `subscription`.
      const details = isObject(object.parent) && isObject(object.parent.subscription_details) ? object.parent.subscription_details : null;
      return { id, type, subscriptionId: idOf(details?.subscription) ?? idOf(object.subscription), checkoutId: null };
    }
    if (type.startsWith('checkout.session.')) return { id, type, subscriptionId: idOf(object.subscription), checkoutId: idOf(object.id) };
    return { id, type, subscriptionId: null, checkoutId: null };
  }

  /**
   * One request to Stripe, bounded by the time limit. A request that makes something carries an idempotency key of its
   * own. A 2xx answer is its JSON; a 404 to a read is null; anything else throws `ProviderDown`. What is logged and thrown
   * names the call, the status, Stripe's error type and code and its request id: never Stripe's own message (it can
   * repeat part of a key), the key, or the form.
   */
  private async request(call: string, form?: Record<string, string>): Promise<Answer | null> {
    const [method, path] = call.split(' ') as [string, string];
    const headers: Record<string, string> = {
      Authorization: `Basic ${Buffer.from(`${this.config.secretKey}:`).toString('base64')}`,
      'Stripe-Version': STRIPE_API_VERSION,
    };
    if (form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      headers['Idempotency-Key'] = randomUUID();
    }
    let response: Response;
    let body: unknown;
    try {
      response = await this.fetch(API + path, {
        method, headers, body: form ? new URLSearchParams(form).toString() : undefined, signal: AbortSignal.timeout(this.timeoutMs),
      });
      body = await response.json().catch(() => undefined);
    } catch (e) {
      const failure = e instanceof Error ? e.name : 'Error';
      this.log.error({ call, failure }, 'the payment provider could not be reached');
      throw new ProviderDown(`${call} was not answered (${failure})`);
    }
    const requestId = response.headers.get('request-id') ?? undefined;
    if (response.status === 404 && method === 'GET') return null;
    if (response.ok && isObject(body)) return { body, requestId };
    if (response.ok && Array.isArray(body)) throw this.unreadable(call, { body: {}, requestId });
    const error = isObject(body) && isObject(body.error) ? body.error : undefined;
    this.log.error({ call, status: response.status, type: error?.type, code: error?.code, requestId }, 'the payment provider refused a request');
    throw new ProviderDown(`${call} was answered ${response.status} (request ${requestId ?? 'without an id'})`);
  }

  private unreadable(call: string, a: Answer): ProviderDown {
    this.log.error({ call, requestId: a.requestId }, 'the payment provider answered in a shape this adapter does not read');
    return new ProviderDown(`${call} was answered in a shape this adapter does not read (request ${a.requestId ?? 'without an id'})`);
  }
}
