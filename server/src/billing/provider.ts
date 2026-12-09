import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PlanId } from '@shortline/shared/plans';

// The payment provider as Shortline sees it. The billing service talks only to this interface: the stand-in
// (standin.ts) answers in development and in every test, the Stripe adapter on a real server. A delivery from the
// provider says only which checkout or subscription changed; the service asks the provider how that thing is now, so
// an event read twice, or after a later one, changes nothing a fresh read would not. Each event is told apart by its id.

/** The provider could not be reached, or answered an error. The service answers `busy`; the cause goes to the log. */
export class ProviderDown extends Error {
  constructor(message: string, options?: ErrorOptions) { super(message, options); this.name = 'ProviderDown'; }
}

/** A delivery that is not the provider's: no signature, a wrong one, an old one, or bytes that are not an event. */
export class BadDelivery extends Error {
  constructor(message = 'Not a delivery from the payment provider') { super(message); this.name = 'BadDelivery'; }
}

/** Where the provider puts its own id of a checkout in the address it sends a person back to. */
export const CHECKOUT_MARK = '{CHECKOUT_ID}';
/** How far, in seconds, a delivery's own time may be from the time it is read. */
export const DELIVERY_TOLERANCE_SECONDS = 300;

/** The least time, in hours, between starting a checkout and its `trialEnd`: Stripe's own floor for a trial on a checkout. */
export const TRIAL_END_LEAD_HOURS = 48;
/**
 * How long, in minutes, a checkout's page can be paid, counted from the moment the checkout was asked for. Stripe takes
 * nothing under 30 minutes after it makes the checkout; the five more are for a clock that is not Stripe's.
 */
export const CHECKOUT_OPEN_MINUTES = 35;

export type SubStatus = 'active' | 'past_due' | 'ended' | 'pending';

export interface ProviderSubscription {
  id: string;
  customerId: string;
  status: SubStatus;
  plan: PlanId | null;
  /** The end of the time paid for; while `trialing`, the moment the first payment is taken. */
  periodEnd: Date | null;
  /** True when it ends at `periodEnd` instead of renewing. */
  ends: boolean;
  /** True until its first payment is taken. */
  trialing: boolean;
}

/**
 * A checkout as the provider has it. `open`: its page can still be paid, so it is not paid, not ended, and its time has
 * not run out. `completed`: the person finished the page, whether or not the payment has arrived yet. One that is
 * neither `completed` nor `open` expired (it was ended, or its time ran out) and can come to nothing. One that is
 * `completed` and not `paid` is waiting for a payment that takes days to arrive.
 */
export interface ProviderCheckout { id: string; accountId: string | null; paid: boolean; open: boolean; completed: boolean; customerId: string | null; subscriptionId: string | null }

/** One delivery, read: what happened, and to which subscription or checkout. */
export interface ProviderEvent { id: string; type: string; subscriptionId: string | null; checkoutId: string | null }

export interface CheckoutRequest {
  accountId: string;
  plan: PlanId;
  email: string;
  customerId: string | null;
  successUrl: string;
  cancelUrl: string;
  /**
   * The moment the first payment is taken; null: at once. When given it must be at least `TRIAL_END_LEAD_HOURS` after
   * the moment of the call, as the provider refuses a nearer one (the refusal arrives as `ProviderDown`): inside that
   * window the caller passes null and the first payment is taken at once.
   */
  trialEnd: Date | null;
  /** The moment from which the checkout's page can no longer be paid: the provider itself refuses a payment after it. */
  expiresAt: Date;
}

export interface PaymentProvider {
  readonly name: 'standin' | 'stripe';
  /** Starts the adding of payment details for a plan. `successUrl` holds `CHECKOUT_MARK` where the checkout's id goes. */
  startCheckout(r: CheckoutRequest): Promise<{ id: string; url: string }>;
  /** A page of the provider where the person changes payment details, sees invoices, changes or stops the plan. */
  openPortal(r: { customerId: string; returnUrl: string }): Promise<{ url: string }>;
  /** A checkout as the provider has it now; null when it knows none of that id. */
  checkout(id: string): Promise<ProviderCheckout | null>;
  /**
   * Ends a checkout whose page is open, so that it can never be paid, and answers the checkout as the provider has it
   * after that: no longer `open`. One that was paid first is answered `paid` and is not ended; one already over is
   * answered as it is. Null when the provider knows none of that id. Throws `ProviderDown` when it could not be ended
   * and is still open.
   */
  endCheckout(id: string): Promise<ProviderCheckout | null>;
  /** A subscription as the provider has it now; null when it knows none of that id. */
  subscription(id: string): Promise<ProviderSubscription | null>;
  /** Reads a delivery: its signature over the bytes as they came, its age against `now`, then what it is about. Throws `BadDelivery`. */
  readEvent(raw: Buffer, signature: string | undefined, now: Date): ProviderEvent;
}

const HEX_SIGNATURE = /^[0-9a-f]{64}$/;

function hmacOf(raw: Buffer, seconds: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(`${seconds}.`).update(raw).digest();
}

/**
 * Whether `header` (`t=<seconds>,v1=<hex>[,v1=<hex>…]`, other entries ignored) holds a `v1` that is the HMAC-SHA256 of
 * `<t>.<raw>` under `secret`, compared in constant time, with `t` no further than `toleranceSeconds` from `now`.
 */
export function signedBy(raw: Buffer, header: string | undefined, secret: string, now: Date, toleranceSeconds = DELIVERY_TOLERANCE_SECONDS): boolean {
  if (!header) return false;
  const times: string[] = [];
  const signatures: string[] = [];
  for (const entry of header.split(',')) {
    const at = entry.indexOf('=');
    if (at === -1) continue;
    const key = entry.slice(0, at).trim();
    const value = entry.slice(at + 1).trim();
    if (key === 't') times.push(value);
    else if (key === 'v1') signatures.push(value);
  }
  // One time, written as whole seconds (at most 12 digits, far past any date this product will see, and exact as a number);
  // more than one could be read two ways, so it is none.
  if (times.length !== 1 || !/^\d{1,12}$/.test(times[0]!)) return false;
  const seconds = times[0]!;
  if (Math.abs(now.getTime() / 1000 - Number(seconds)) > toleranceSeconds) return false;
  const expected = hmacOf(raw, seconds, secret);
  let fits = false;
  // Every v1 is compared, whether or not one already fitted, so the time taken says nothing of which did.
  for (const hex of signatures) {
    if (!HEX_SIGNATURE.test(hex)) continue;
    if (timingSafeEqual(Buffer.from(hex, 'hex'), expected)) fits = true;
  }
  return fits;
}

/** The header `signedBy` accepts, for `raw` at `now`. */
export function signatureFor(raw: Buffer, secret: string, now: Date): string {
  const seconds = String(Math.floor(now.getTime() / 1000));
  return `t=${seconds},v1=${hmacOf(raw, seconds, secret).toString('hex')}`;
}
