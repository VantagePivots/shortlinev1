import { isDay } from './dates.js';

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

/** The plan after this one in `order`; null for the largest, and for an id that names no plan. */
export function nextPlan(id: PlanId): Plan | null {
  const at = IN_ORDER.findIndex((p) => p.id === id);
  return at === -1 ? null : IN_ORDER[at + 1] ?? null;
}

/** `$29`, `$29.50`, `$1,050`: dollars with their digits grouped, with cents only when there are some. */
export function priceText(cents: number): string {
  const dollars = Math.floor(cents / 100).toLocaleString('en-US');
  const rest = cents % 100;
  return rest === 0 ? `$${dollars}` : `$${dollars}.${String(rest).padStart(2, '0')}`;
}

/** A new account's days with no payment details. The trial's last day is the day of sign-up plus this many, in the account's time zone, so a new account has 30 days left (`addDays(today, TRIAL_DAYS)`, `daysLeft`). */
export const TRIAL_DAYS = 30;
/** The plan whose cap a trial runs on. */
export const TRIAL_PLAN: PlanId = 'starter';
/** Days a failed payment changes nothing. The last day to put it right is the day it failed plus this many, in the account's time zone (`addDays`). */
export const GRACE_DAYS = 14;
/** Days after a failed payment the owner is emailed again. */
export const DUE_REMINDER_DAYS: readonly number[] = [7, 13];
/** Days left in a trial the owner is emailed at. */
export const TRIAL_REMINDER_DAYS: readonly number[] = [7, 1];
/** Per cent of the cap from which the line is shown. */
export const CAP_NEAR = 80;
/** Per cent of the cap from which the line is stronger. */
export const CAP_CLOSE = 95;
/**
 * Per cent of the cap the count must fall below before the owner is emailed about CAP_NEAR again. The letter at the cap
 * is sent again once the count has been below CAP_CLOSE, and the one at CAP_CLOSE once it has been below CAP_NEAR.
 */
export const CAP_CLEAR = 70;

export type CapLevel = 'ok' | 'near' | 'close' | 'full';

/** How near the cap a count is: full at or over it; close from 95%; near from 80%. Whole-number arithmetic. A cap of 0 is full. */
export function capLevel(records: number, cap: number): CapLevel {
  if (records >= cap) return 'full';
  if (records * 100 >= cap * CAP_CLOSE) return 'close';
  if (records * 100 >= cap * CAP_NEAR) return 'near';
  return 'ok';
}

/** The day a `YYYY-MM-DD` date names, as a count of days since 1970-01-01. */
function dayNumber(day: string): number {
  if (!isDay(day)) throw new Error(`Not a day: ${day}`);
  // setUTCFullYear, so a year under 100 is not read as 19xx.
  return new Date(0).setUTCFullYear(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / 86_400_000;
}

/**
 * Whole calendar days from `today` until `last`, never below 0. Both are days written `YYYY-MM-DD`, worked out by the
 * server in the account's time zone: `last` is the last day of a trial (or the last day to put a failed payment right),
 * `today` the account's own date now. 1 all through the day before the last day, 0 all through the last day itself and
 * after it. A trial or a grace is over once the account's date is past its last day, never at an hour within it.
 */
export function daysLeft(last: string, today: string): number {
  return Math.max(0, dayNumber(last) - dayNumber(today));
}
