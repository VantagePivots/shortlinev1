// Plans: what an account pays for a month and how many records it may hold, the trial a new account starts with, the
// grace a failed payment is given, and how near its cap an account is. Everything here is the one statement of these
// figures and rules: the server applies them and both sides say them in words from them.

export type PlanId = 'starter' | 'farm' | 'operation';
/** One plan. `records` is its cap on the records of an account; `monthlyCents` its price for a month in US cents; `order` its place, smallest first. */
export interface Plan { id: PlanId; name: string; records: number; monthlyCents: number; order: number }

/**
 * The plans. The names, caps and prices here are stand-ins until the owner of Shortline sets them (docs/launch-checklist.md):
 * this is the one place they are written. The payment provider's own price ids are configuration, never code.
 */
export const PLANS: readonly Plan[] = [
  { id: 'starter', name: 'Starter', records: 5_000, monthlyCents: 2_900, order: 1 },
  { id: 'farm', name: 'Farm', records: 25_000, monthlyCents: 5_900, order: 2 },
  { id: 'operation', name: 'Operation', records: 100_000, monthlyCents: 11_900, order: 3 },
];

const IN_ORDER: readonly Plan[] = [...PLANS].sort((a, b) => a.order - b.order);

export const PLAN_IDS: readonly PlanId[] = IN_ORDER.map((p) => p.id);

export const isPlanId = (v: unknown): v is PlanId => typeof v === 'string' && (PLAN_IDS as readonly string[]).includes(v);

export function planOf(id: PlanId): Plan {
  const plan = PLANS.find((p) => p.id === id);
  if (!plan) throw new Error(`No plan ${String(id)}`);
  return plan;
}

/** The plan after this one in `order`; null for the largest. */
export function nextPlan(id: PlanId): Plan | null {
  return IN_ORDER[IN_ORDER.findIndex((p) => p.id === id) + 1] ?? null;
}

/** `$29`, `$29.50`: dollars, with cents only when there are some. */
export function priceText(cents: number): string {
  const dollars = Math.floor(cents / 100);
  const rest = cents % 100;
  return rest === 0 ? `$${dollars}` : `$${dollars}.${String(rest).padStart(2, '0')}`;
}

/** A new account's days with no payment details. */
export const TRIAL_DAYS = 30;
/** The plan whose cap a trial runs on. */
export const TRIAL_PLAN: PlanId = 'starter';
/** Days a failed payment changes nothing. */
export const GRACE_DAYS = 14;
/** Days after a failed payment the owner is emailed again. */
export const DUE_REMINDER_DAYS: readonly number[] = [7, 13];
/** Days left in a trial the owner is emailed at. */
export const TRIAL_REMINDER_DAYS: readonly number[] = [7, 1];
/** Per cent of the cap from which the line is shown. */
export const CAP_NEAR = 80;
/** Per cent of the cap from which the line is stronger. */
export const CAP_CLOSE = 95;

export type CapLevel = 'ok' | 'near' | 'close' | 'full';

/** How near the cap a count is: full at or over it; close from 95%; near from 80%. Whole-number arithmetic. A cap of 0 is full. */
export function capLevel(records: number, cap: number): CapLevel {
  if (records >= cap) return 'full';
  if (records * 100 >= cap * CAP_CLOSE) return 'close';
  if (records * 100 >= cap * CAP_NEAR) return 'near';
  return 'ok';
}

const DAY_MS = 86_400_000;

/** Whole days from `now` until `until`, rounded up, never below 0: 30 at the moment a 30-day trial starts, 1 through its last 24 hours, 0 once it is over. */
export function daysLeft(until: Date, now: Date): number {
  return Math.max(0, Math.ceil((until.getTime() - now.getTime()) / DAY_MS));
}
