import { nextPlan, planOf, priceText, type CapLevel, type PlanId } from './plans.js';

// Billing: an account's state, what every signed-in person is told about it, the account page's facts, and every
// sentence both sides show about plans, the cap, a trial, a failing payment and a paused account. The server words
// its refusals with these and the web app draws them; neither writes these sentences anywhere else.

export type AccountState = 'trial' | 'active' | 'past_due' | 'paused' | 'comp';
/** Why an account is paused: its trial ended unpaid; a failed payment was not put right in time; its plan was cancelled and its paid time is over; the operator paused it. */
export type PausedWhy = 'trial' | 'unpaid' | 'ended' | 'operator';
export interface Usage { records: number; cap: number; level: CapLevel }
/** Whom a sentence is for: the owner, or someone who is told the owner's name. */
export type Who = { owner: true } | { owner: false; ownerName: string };

/** What every signed-in person is told about their account. */
export interface Standing {
  state: AccountState;
  isOwner: boolean;
  ownerName: string;                 // the owner's name, or their email while they have given none
  usage: Usage | null;               // for the owner and for an App admin of any app; null for everyone else
  trialDaysLeft: number | null;      // for the owner, in a trial
  payBy: string | null;              // for the owner, while a payment is failing: the last day to put it right, YYYY-MM-DD
}

/** The account page's facts, for the owner. Every date is a day in the account's time zone, YYYY-MM-DD. */
export interface AccountBilling {
  state: AccountState; pausedWhy: PausedWhy | null;
  plan: PlanId; usage: Usage;
  trialDaysLeft: number | null;      // trial only
  nextPaymentOn: string | null;      // active, renewing, and already paid for once
  startsOn: string | null;           // active, payment details given during the trial: the day the plan starts and the first payment is taken
  endsOn: string | null;             // active, cancelled: the last day paid for
  payBy: string | null;              // past_due
  hasPaymentDetails: boolean;        // the provider knows this account, so its own page of payment details can be opened
  waiting: boolean;                  // payment details were being added and the provider has not confirmed them yet
}

export interface PlanChoice { plan: PlanId }                        // POST /api/account/billing/checkout
export interface CheckoutBack { checkout: string }                  // POST /api/account/billing/confirm
export interface Leave { url: string }                              // where the browser goes: the provider's page

export const BILLING_MESSAGES = {
  plan: 'Choose one of the plans',
  usePortal: 'This account already has payment details. Use Change plan.',
  noDetails: 'This account has no payment details yet. Use Add payment details.',
  comp: "This account's plan was set for it by Shortline, so there is nothing to pay or change here.",
  providerDown: "The payment provider can't be reached right now. Try again in a moment.",
  back: 'That is not a page this account came back from',
  delivery: 'That delivery could not be read',
  waiting: 'Waiting for the payment provider to confirm...',
  notYet: 'The payment provider has not confirmed yet. If you gave payment details, this page will say so once it has; nothing is charged twice.',
  left: 'No payment details were added.',
  leaving: "Opening the payment provider's page...",
} as const;

/** A stopped automation run's note while its account is paused. */
export const RUN_PAUSED = 'This account is paused, so the automation did not run.';

const OWNER: Who = { owner: true };

/** A count with its digits grouped. */
const num = (n: number) => n.toLocaleString('en-US');
/** A count and its noun, the noun agreeing with the count. */
const count = (n: number, noun: string) => `${num(n)} ${n === 1 ? noun : `${noun}s`}`;

/** What to do about the cap: the owner moves up a plan themselves; anyone else asks the owner. */
const capAdvice = (who: Who, start: string) =>
  who.owner ? `${start}, or move up a plan on the Account page.` : `${start}, or ask ${who.ownerName}, the account's owner, to move up a plan.`;

/** `3,412 of 5,000 records` */
export function usedText(u: { records: number; cap: number }): string {
  return `${num(u.records)} of ${count(u.cap, 'record')}`;
}

/** The line about the cap, as it nears and at it; null while the count is not near it. */
export function capLine(u: Usage): string | null {
  switch (u.level) {
    case 'ok': return null;
    case 'near': return `You have used ${num(u.records)} of your ${count(u.cap, 'record')}.`;
    case 'close': return `You have used ${num(u.records)} of your ${count(u.cap, 'record')}. When they are used up, no more can be added.`;
    case 'full': {
      const start = u.records > u.cap
        ? `You have ${count(u.records, 'record')} and your plan holds ${num(u.cap)}`
        : `You have used all ${num(u.cap)} of your records`;
      return `${start}, so no more can be added. Deleting records or moving up a plan makes room.`;
    }
  }
}

/** Why an add was refused at the cap, and what to do. */
export function capRefusal(c: { records: number; cap: number; adding: number }, who: Who): string {
  const room = Math.max(0, c.cap - c.records);
  const which = c.adding === 1 ? 'this one was' : `these ${num(c.adding)} were`;
  const had = room === 0
    ? `This account has used all ${num(c.cap)} of its records`
    : `This account has room for ${num(room)} more ${room === 1 ? 'record' : 'records'} (it has used ${num(c.records)} of its ${num(c.cap)})`;
  return `${had}, so ${which} not added. ${capAdvice(who, 'Delete records you no longer need')}`;
}

/** An import's check, when not every ready line would fit. */
export function importRoomText(ready: number, room: number): string {
  const fit = room === 0 ? `None of these ${count(ready, 'line')}` : `Only ${num(room)} of these ${count(ready, 'line')}`;
  return `${fit} would fit in the account's plan, so none can be imported yet. Import a smaller file, delete records you no longer need, or move up a plan.`;
}

/** An import's run refused whole because its ready lines would not fit. */
export function importFitsText(c: { ready: number; room: number; records: number; cap: number }, who: Who): string {
  return `This file has ${count(c.ready, 'line')} ready and the account has room for ${num(c.room)} more ${c.room === 1 ? 'record' : 'records'}`
    + ` (it has used ${num(c.records)} of its ${num(c.cap)}), so nothing was added. ${capAdvice(who, 'Import a smaller file, delete records you no longer need')}`;
}

/** Why a write to a paused account was refused. */
export function pausedRefusal(who: Who): string {
  return who.owner
    ? 'This account is paused, so nothing can be added or changed. Add payment details on the Account page to carry on; everything is still here.'
    : `This account is paused, so nothing can be added or changed. ${who.ownerName}, the account's owner, can restore it; everything is still here.`;
}

/** The line on every page while the account is paused. */
export function pausedLine(who: Who): string {
  return who.owner
    ? 'This account is paused: nothing can be added or changed until it is paid for. Everything can still be read, exported and printed.'
    : `This account is paused: nothing can be added or changed. ${who.ownerName}, the account's owner, can restore it. Everything can still be read, exported and printed.`;
}

/** The line on every page in a trial's last days. */
export function trialLine(days: number): string {
  if (days <= 0) return 'Your trial ends today.';
  if (days === 1) return 'Your trial ends tomorrow.';
  return `Your trial ends in ${num(days)} days.`;
}

/** The line on every page while a payment is failing. */
export function dueLine(payBy: string): string {
  return `A payment for this account failed. Update the payment details by ${payBy}.`;
}

const PAUSED_WORDS: Record<PausedWhy, string> = {
  trial: 'Your trial has ended, so the account is paused. Add payment details to carry on; everything is still here.',
  unpaid: 'The account is paused because a payment failed and was not put right. Update the payment details to carry on; everything is still here.',
  ended: 'Your plan has ended, so the account is paused. Add payment details to carry on; everything is still here.',
  operator: 'Shortline has paused this account. Everything is still here.',
};

/** The account page's sentence for the account's state. */
export function stateWords(b: AccountBilling): string {
  const plan = planOf(b.plan);
  switch (b.state) {
    case 'trial': {
      const days = b.trialDaysLeft ?? 0;
      return days <= 0 ? 'Your trial ends today' : `${count(days, 'day')} left in your trial`;
    }
    case 'active':
      if (b.startsOn) return `Your ${plan.name} plan starts on ${b.startsOn}. You will not be charged before then.`;
      if (b.endsOn) return `Your ${plan.name} plan is paid until ${b.endsOn} and will not renew. After that day the account is paused until payment details are added.`;
      if (b.nextPaymentOn) return `Your ${plan.name} plan is paid. It renews on ${b.nextPaymentOn} for ${priceText(plan.monthlyCents)}.`;
      return `Your ${plan.name} plan is paid.`;
    case 'past_due':
      return `A payment failed. Update the payment details by ${b.payBy ?? ''}; after that day the account is paused until it is paid.`;
    case 'paused':
      return PAUSED_WORDS[b.pausedWhy ?? 'operator'];
    case 'comp':
      return `Your ${plan.name} plan was set for you by Shortline. There is nothing to pay.`;
  }
}

/** One plan on the account page: `Starter: 5,000 records, $29 a month` */
export function planLine(plan: PlanId): string {
  const p = planOf(plan);
  return `${p.name}: ${count(p.records, 'record')}, ${priceText(p.monthlyCents)} a month`;
}

/** The plan after this one, in words. */
export function nextPlanText(plan: PlanId): string {
  const next = nextPlan(plan);
  return next
    ? `The next plan up, ${next.name}, holds ${count(next.records, 'record')} for ${priceText(next.monthlyCents)} a month.`
    : 'This is the largest plan.';
}

/** The billing routes' and the account page's refusal for anyone but the owner. */
export function ownerOnly(ownerName: string): string {
  return `Only ${ownerName}, the account's owner, can see the plan and payments.`;
}

const TO_ACCOUNT = '/account';
const CAP_TONES: Record<Exclude<CapLevel, 'ok'>, 'note' | 'warn' | 'stop'> = { near: 'note', close: 'warn', full: 'stop' };

/** The line a page shows under its header, or null: the worst of paused, a failing payment, the cap and a trial's last week, in that order. `link` is where its one link goes and what it says. */
export function standingLine(s: Standing): { tone: 'note' | 'warn' | 'stop'; text: string; link: { to: '/account'; label: string } | null } | null {
  if (s.state === 'paused') {
    const who: Who = s.isOwner ? OWNER : { owner: false, ownerName: s.ownerName };
    return { tone: 'stop', text: pausedLine(who), link: s.isOwner ? { to: TO_ACCOUNT, label: 'Restore the account' } : null };
  }
  if (s.payBy !== null) return { tone: 'warn', text: dueLine(s.payBy), link: { to: TO_ACCOUNT, label: 'Update payment details' } };
  if (s.usage && s.usage.level !== 'ok') {
    return { tone: CAP_TONES[s.usage.level], text: capLine(s.usage) ?? '', link: { to: TO_ACCOUNT, label: 'See plans' } };
  }
  if (s.trialDaysLeft !== null && s.trialDaysLeft <= 7) {
    return { tone: 'note', text: trialLine(s.trialDaysLeft), link: { to: TO_ACCOUNT, label: 'Add payment details' } };
  }
  return null;
}
