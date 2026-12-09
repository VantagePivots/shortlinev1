import { nextPlan, planOf, priceText, type CapLevel, type PlanId } from './plans.js';
import { SUPPORT_EMAIL } from './site.js';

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
  pausedWhy: PausedWhy | null;       // for the owner, while the account is paused
  trialDaysLeft: number | null;      // for the owner, in a trial: daysLeft(the trial's last day, today), calendar days in the account's time zone; 0 on the last day
  payBy: string | null;              // for the owner, while a payment is failing: the last day to put it right, YYYY-MM-DD in the account's time zone; paused once the account's date is past it
}

/** The account page's facts, for the owner. Every date is a day in the account's time zone, YYYY-MM-DD. */
export interface AccountBilling {
  state: AccountState; pausedWhy: PausedWhy | null;
  plan: PlanId; usage: Usage;
  trialDaysLeft: number | null;      // trial only: daysLeft(the trial's last day, today), calendar days in the account's time zone; 0 on the last day
  nextPaymentOn: string | null;      // active, renewing, and already paid for once
  startsOn: string | null;           // active, payment details given during the trial: the day the plan starts and the first payment is taken
  endsOn: string | null;             // active, cancelled: the last day paid for; with startsOn too, a plan cancelled before it started, and this is the trial's last day
  payBy: string | null;              // past_due: the last day to put the payment right; paused once the account's date is past it
  hasPaymentDetails: boolean;        // the provider knows this account, so its own page of payment details can be opened
  waiting: boolean;                  // payment details were being added and the provider has not confirmed them yet
  firstPaymentOn: string | null;     // trial, with no plan at the provider yet: the day the first payment would be taken if payment details were added now; null for every other account
  firstPaymentAtOnce: boolean;       // with firstPaymentOn: true when that day is today, because the trial ends too soon for the provider to wait for its end; false when it is the day after the trial's last day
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
/** A noun agreeing with a count. */
const noun = (n: number, word: string) => (n === 1 ? word : `${word}s`);
/** A count and its noun. */
const count = (n: number, word: string) => `${num(n)} ${noun(n, word)}`;

/** What makes room under the cap, ending a refusal: the owner moves up a plan themselves; anyone else asks the owner. */
const capAdvice = (who: Who, start: string) =>
  who.owner ? `${start}, or move up a plan on the Account page.` : `${start}, or ask ${who.ownerName}, the account's owner, to move up a plan.`;
/** With a cap of 0 deleting makes no room: only a larger plan does. */
const planAdvice = (who: Who) =>
  who.owner ? 'Move up a plan on the Account page.' : `Ask ${who.ownerName}, the account's owner, to move up a plan.`;

/** How full the account is, said of it after `it` or `This account`: `has used 3,412 of its 5,000`, and what is true at or over the cap. Not for a cap of 0. */
function hasUsed(records: number, cap: number): string {
  if (records > cap) return `has ${count(records, 'record')} and its plan holds ${num(cap)}`;
  if (records === cap) return cap === 1 ? 'has used its 1 record' : `has used all ${num(cap)} of its records`;
  return `has used ${num(records)} of its ${num(cap)}`;
}
/** The same in a refusal's brackets. */
const usedOfIts = (records: number, cap: number) => (cap === 0 ? 'its plan holds no records' : `it ${hasUsed(records, cap)}`);

/** `3,412 of 5,000 records` */
export function usedText(u: { records: number; cap: number }): string {
  return `${num(u.records)} of ${count(u.cap, 'record')}`;
}

/**
 * The line about the cap, as it nears and at it; null while the count is not near it. `canMoveUp` is false for an
 * account whose plan Shortline set, which has no plan to move up to: the line then names only what makes room.
 */
export function capLine(u: Usage, canMoveUp = true): string | null {
  switch (u.level) {
    case 'ok': return null;
    case 'near': return `You have used ${num(u.records)} of your ${count(u.cap, 'record')}.`;
    case 'close': return `You have used ${num(u.records)} of your ${count(u.cap, 'record')}. When they are used up, no more can be added.`;
    case 'full': {
      if (u.cap === 0) return canMoveUp ? 'Your plan holds no records, so none can be added. Moving up a plan makes room.' : 'Your plan holds no records, so none can be added.';
      const start = u.records > u.cap ? `You have ${count(u.records, 'record')} and your plan holds ${num(u.cap)}`
        : u.cap === 1 ? 'You have used your 1 record'
        : `You have used all ${num(u.cap)} of your records`;
      return `${start}, so no more can be added. ${canMoveUp ? 'Deleting records or moving up a plan makes room.' : 'Deleting records makes room.'}`;
    }
  }
}

/** Why an add was refused at the cap, and what to do. */
export function capRefusal(c: { records: number; cap: number; adding: number }, who: Who): string {
  const which = c.adding === 1 ? 'this one was' : `these ${num(c.adding)} were`;
  if (c.cap === 0) return `This account's plan holds no records, so ${which} not added. ${planAdvice(who)}`;
  const room = c.cap - c.records;
  const had = room > 0
    ? `This account has room for ${num(room)} more ${noun(room, 'record')} (${usedOfIts(c.records, c.cap)})`
    : `This account ${hasUsed(c.records, c.cap)}`;
  return `${had}, so ${which} not added. ${capAdvice(who, 'Delete records you no longer need')}`;
}

/** An import's check, when not every ready line would fit. */
export function importRoomText(ready: number, room: number): string {
  if (ready === 1) return "This line would not fit in the account's plan, so it can't be imported yet. Delete records you no longer need, or move up a plan.";
  const fit = room === 0 ? `None of these ${num(ready)} lines` : `Only ${num(room)} of these ${num(ready)} lines`;
  return `${fit} would fit in the account's plan, so none can be imported yet. Import a smaller file, delete records you no longer need, or move up a plan.`;
}

/** An import's run refused whole because its ready lines would not fit. */
export function importFitsText(c: { ready: number; room: number; records: number; cap: number }, who: Who): string {
  const room = c.room === 0 ? 'no room for more records' : `room for ${num(c.room)} more ${noun(c.room, 'record')}`;
  const advice = c.cap === 0 ? planAdvice(who)
    : capAdvice(who, c.ready === 1 ? 'Delete records you no longer need' : 'Import a smaller file, delete records you no longer need');
  return `This file has ${count(c.ready, 'line')} ready and the account has ${room} (${usedOfIts(c.records, c.cap)}), so nothing was added. ${advice}`;
}

const PAUSED_REFUSAL: Record<PausedWhy, string> = {
  trial: 'This account is paused because its trial has ended, so nothing can be added or changed. Add payment details on the Account page to carry on; everything is still here.',
  unpaid: 'This account is paused because a payment failed, so nothing can be added or changed. Update the payment details on the Account page to carry on; everything is still here.',
  ended: 'This account is paused because its plan has ended, so nothing can be added or changed. Add payment details on the Account page to carry on; everything is still here.',
  operator: `Shortline has paused this account, so nothing can be added or changed. Write to ${SUPPORT_EMAIL} about it; everything is still here.`,
};

/** Why a write to a paused account was refused: to the owner, why and what they can do; to anyone else, whom to ask. */
export function pausedRefusal(who: Who, why: PausedWhy | null): string {
  if (!who.owner) return `This account is paused, so nothing can be added or changed. Ask ${who.ownerName}, the account's owner, about it; everything is still here.`;
  return why ? PAUSED_REFUSAL[why] : 'This account is paused, so nothing can be added or changed; everything is still here.';
}

const PAUSED_LINE: Record<PausedWhy, string> = {
  trial: 'This account is paused because its trial has ended: nothing can be added or changed until payment details are added. Everything can still be read, exported and printed.',
  unpaid: 'This account is paused because a payment failed: nothing can be added or changed until the payment details are updated. Everything can still be read, exported and printed.',
  ended: 'This account is paused because its plan has ended: nothing can be added or changed until payment details are added. Everything can still be read, exported and printed.',
  operator: `Shortline has paused this account: nothing can be added or changed. Write to ${SUPPORT_EMAIL} about it. Everything can still be read, exported and printed.`,
};

/** The line on every page while the account is paused: to the owner, why and what they can do; to anyone else, whom to ask. */
export function pausedLine(who: Who, why: PausedWhy | null): string {
  if (!who.owner) return `This account is paused: nothing can be added or changed. Ask ${who.ownerName}, the account's owner, about it. Everything can still be read, exported and printed.`;
  return why ? PAUSED_LINE[why] : 'This account is paused: nothing can be added or changed. Everything can still be read, exported and printed.';
}

/** The line on every page in a trial's last days; `days` is `daysLeft` of the trial's last day, so 0 is the last day itself. */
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
  operator: `Shortline has paused this account. Write to ${SUPPORT_EMAIL} about it; everything is still here.`,
};

/**
 * The account page's sentence for the account's state. A fact the state should carry and does not (the server should
 * never send that) is left out of the sentence, never printed empty.
 */
export function stateWords(b: AccountBilling): string {
  const plan = planOf(b.plan);
  switch (b.state) {
    case 'trial':
      if (b.trialDaysLeft === null) return 'You are in your trial';
      return b.trialDaysLeft <= 0 ? 'Your trial ends today' : `${count(b.trialDaysLeft, 'day')} left in your trial`;
    case 'active':
      if (b.startsOn && b.endsOn) return `Your ${plan.name} plan was cancelled before it started, so you will not be charged. After ${b.endsOn} the account is paused until payment details are added.`;
      if (b.startsOn) return `Your ${plan.name} plan starts on ${b.startsOn}. You will not be charged before then.`;
      if (b.endsOn) return `Your ${plan.name} plan is paid until ${b.endsOn} and will not renew. After that day the account is paused until payment details are added.`;
      if (b.nextPaymentOn) return `Your ${plan.name} plan is paid. It renews on ${b.nextPaymentOn} for ${priceText(plan.monthlyCents)}.`;
      return `Your ${plan.name} plan is paid.`;
    case 'past_due':
      return b.payBy
        ? `A payment failed. Update the payment details by ${b.payBy}; after that day the account is paused until it is paid.`
        : 'A payment failed. Update the payment details to carry on.';
    case 'paused':
      return b.pausedWhy ? PAUSED_WORDS[b.pausedWhy] : 'The account is paused. Everything is still here.';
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

/**
 * The line a page shows under its header, or null: the worst of paused, a failing payment, the cap and a trial's last
 * week, in that order. `link` is where its one link goes and what it says. A paused account's owner is sent to the
 * Account page to restore it, unless Shortline paused it: paying does not lift that, so there is no link.
 */
export function standingLine(s: Standing): { tone: 'note' | 'warn' | 'stop'; text: string; link: { to: '/account'; label: string } | null } | null {
  if (s.state === 'paused') {
    const who: Who = s.isOwner ? OWNER : { owner: false, ownerName: s.ownerName };
    const restorable = s.isOwner && s.pausedWhy !== null && s.pausedWhy !== 'operator';
    return { tone: 'stop', text: pausedLine(who, s.pausedWhy), link: restorable ? { to: TO_ACCOUNT, label: 'Restore the account' } : null };
  }
  if (s.payBy !== null) return { tone: 'warn', text: dueLine(s.payBy), link: { to: TO_ACCOUNT, label: 'Update payment details' } };
  if (s.usage && s.usage.level !== 'ok') {
    return { tone: CAP_TONES[s.usage.level], text: capLine(s.usage, s.state !== 'comp') ?? '', link: { to: TO_ACCOUNT, label: 'See plans' } };
  }
  if (s.trialDaysLeft !== null && s.trialDaysLeft <= 7) {
    return { tone: 'note', text: trialLine(s.trialDaysLeft), link: { to: TO_ACCOUNT, label: 'Add payment details' } };
  }
  return null;
}

/** What the account page says at the two hand-offs to the payment provider's pages, and while it waits for a plan change to show. */
export const HANDOFF_MESSAGES = {
  portalDelay: "A change made on the provider's page can take a minute to show here.",
  changeChecking: 'Checking whether the plan has changed...',
  changeLate: 'The change has not shown yet. It can take a minute.',
} as const;

/** When the card given now is first charged, said beside the button that gives it: the day, or today when the trial ends too soon to wait for. */
export function firstPaymentWords(on: string, atOnce: boolean): string {
  return atOnce
    ? 'Your trial ends too soon for the first payment to wait: the card is charged today, when you add payment details.'
    : `You will not be charged before ${on}, the day after your trial ends.`;
}
