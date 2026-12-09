import { expect, test } from 'vitest';
import {
  BILLING_MESSAGES, RUN_PAUSED, capLine, capRefusal, dueLine, importFitsText, importRoomText, nextPlanText, ownerOnly, pausedLine, pausedRefusal, planLine,
  standingLine, stateWords, trialLine, usedText, type AccountBilling, type Standing, type Who,
} from '../src/billing.js';
import { SUPPORT_EMAIL } from '../src/site.js';

const OWNER: Who = { owner: true };
const OTHER: Who = { owner: false, ownerName: 'Dana Reyes' };
const usage = (records: number, cap = 5000) => ({ records, cap, level: records >= cap ? 'full' : records * 100 >= cap * 95 ? 'close' : records * 100 >= cap * 80 ? 'near' : 'ok' }) as const;
const billing = (over: Partial<AccountBilling>): AccountBilling => ({
  state: 'trial', pausedWhy: null, plan: 'starter', usage: usage(3412), trialDaysLeft: 23, nextPaymentOn: null, startsOn: null, endsOn: null, payBy: null, hasPaymentDetails: false, waiting: false,
  firstPaymentOn: '2026-12-30', firstPaymentAtOnce: false, ...over });
const standing = (over: Partial<Standing>): Standing => ({ state: 'active', isOwner: true, ownerName: 'Dana Reyes', usage: usage(100), pausedWhy: null, trialDaysLeft: null, payBy: null, ...over });

test('the count and the cap in words, as the cap nears and at it', () => {
  expect(usedText({ records: 3412, cap: 5000 })).toBe('3,412 of 5,000 records');
  expect(capLine(usage(3999))).toBeNull();
  expect(capLine(usage(4600))).toBe('You have used 4,600 of your 5,000 records.');
  expect(capLine(usage(4800))).toBe('You have used 4,800 of your 5,000 records. When they are used up, no more can be added.');
  expect(capLine(usage(5000))).toBe('You have used all 5,000 of your records, so no more can be added. Deleting records or moving up a plan makes room.');
  expect(capLine(usage(5200))).toBe('You have 5,200 records and your plan holds 5,000, so no more can be added. Deleting records or moving up a plan makes room.');
});

test('one of anything reads as one, and a cap of 0 says what is true of it', () => {
  expect([usedText({ records: 0, cap: 1 }), usedText({ records: 1, cap: 1 }), usedText({ records: 1, cap: 2 })]).toEqual(['0 of 1 record', '1 of 1 record', '1 of 2 records']);
  expect(capLine(usage(1, 1))).toBe('You have used your 1 record, so no more can be added. Deleting records or moving up a plan makes room.');
  expect(capLine(usage(2, 1))).toBe('You have 2 records and your plan holds 1, so no more can be added. Deleting records or moving up a plan makes room.');
  expect(capLine(usage(0, 0))).toBe('Your plan holds no records, so none can be added. Moving up a plan makes room.');
  expect(capLine(usage(3, 0))).toBe('Your plan holds no records, so none can be added. Moving up a plan makes room.');
  expect(capRefusal({ records: 1, cap: 1, adding: 1 }, OWNER))
    .toBe('This account has used its 1 record, so this one was not added. Delete records you no longer need, or move up a plan on the Account page.');
  expect(capRefusal({ records: 0, cap: 0, adding: 1 }, OWNER)).toBe("This account's plan holds no records, so this one was not added. Move up a plan on the Account page.");
  expect(capRefusal({ records: 0, cap: 0, adding: 2 }, OTHER)).toBe("This account's plan holds no records, so these 2 were not added. Ask Dana Reyes, the account's owner, to move up a plan.");
  expect(importRoomText(1, 0))
    .toBe("This line would not fit in the account's plan, so it can't be imported yet. Delete records you no longer need, or move up a plan.");
  expect(importRoomText(3988, 1)).toMatch(/^Only 1 of these 3,988 lines would fit/);
  expect(importFitsText({ ready: 1, room: 0, records: 5000, cap: 5000 }, OWNER))
    .toBe('This file has 1 line ready and the account has no room for more records (it has used all 5,000 of its records), so nothing was added. Delete records you no longer need, or move up a plan on the Account page.');
  expect(importFitsText({ ready: 2, room: 1, records: 0, cap: 1 }, OWNER))
    .toBe('This file has 2 lines ready and the account has room for 1 more record (it has used 0 of its 1), so nothing was added. Import a smaller file, delete records you no longer need, or move up a plan on the Account page.');
  expect(importFitsText({ ready: 3, room: 0, records: 0, cap: 0 }, OTHER))
    .toBe("This file has 3 lines ready and the account has no room for more records (its plan holds no records), so nothing was added. Ask Dana Reyes, the account's owner, to move up a plan.");
  expect([trialLine(1), stateWords(billing({ trialDaysLeft: 1 }))]).toEqual(['Your trial ends tomorrow.', '1 day left in your trial']);
});

test('over the cap, a refusal says what the account holds, not that it used all of it', () => {
  expect(capRefusal({ records: 5200, cap: 5000, adding: 1 }, OWNER))
    .toBe('This account has 5,200 records and its plan holds 5,000, so this one was not added. Delete records you no longer need, or move up a plan on the Account page.');
  expect(importFitsText({ ready: 10, room: 0, records: 5200, cap: 5000 }, OTHER))
    .toBe("This file has 10 lines ready and the account has no room for more records (it has 5,200 records and its plan holds 5,000), so nothing was added. Import a smaller file, delete records you no longer need, or ask Dana Reyes, the account's owner, to move up a plan.");
});

test('an add refused at the cap says why and what to do, to the owner and to anyone else', () => {
  expect(capRefusal({ records: 5000, cap: 5000, adding: 1 }, OWNER))
    .toBe('This account has used all 5,000 of its records, so this one was not added. Delete records you no longer need, or move up a plan on the Account page.');
  expect(capRefusal({ records: 5000, cap: 5000, adding: 1 }, OTHER))
    .toBe("This account has used all 5,000 of its records, so this one was not added. Delete records you no longer need, or ask Dana Reyes, the account's owner, to move up a plan.");
  expect(capRefusal({ records: 4997, cap: 5000, adding: 14 }, OWNER))
    .toBe('This account has room for 3 more records (it has used 4,997 of its 5,000), so these 14 were not added. Delete records you no longer need, or move up a plan on the Account page.');
  expect(capRefusal({ records: 4999, cap: 5000, adding: 2 }, OTHER)).toContain('room for 1 more record (it has used 4,999 of its 5,000), so these 2 were not added.');
  expect(capRefusal({ records: 5000, cap: 5000, adding: 3 }, OWNER)).toContain('has used all 5,000 of its records, so these 3 were not added.');
});

test('an import that would not fit says how many of its lines would', () => {
  expect(importRoomText(3988, 1588))
    .toBe("Only 1,588 of these 3,988 lines would fit in the account's plan, so none can be imported yet. Import a smaller file, delete records you no longer need, or move up a plan.");
  expect(importRoomText(3988, 0)).toMatch(/^None of these 3,988 lines would fit in the account's plan, so none can be imported yet\./);
  expect(importRoomText(2, 1)).toMatch(/^Only 1 of these 2 lines would fit/);
  expect(importFitsText({ ready: 3988, room: 1588, records: 3412, cap: 5000 }, OWNER))
    .toBe('This file has 3,988 lines ready and the account has room for 1,588 more records (it has used 3,412 of its 5,000), so nothing was added. Import a smaller file, delete records you no longer need, or move up a plan on the Account page.');
  expect(importFitsText({ ready: 5, room: 1, records: 4, cap: 5 }, OTHER))
    .toBe("This file has 5 lines ready and the account has room for 1 more record (it has used 4 of its 5), so nothing was added. Import a smaller file, delete records you no longer need, or ask Dana Reyes, the account's owner, to move up a plan.");
});

test('a paused account in words: the owner is told why and what they can do; anyone else is told to ask the owner', () => {
  const add = 'nothing can be added or changed';
  expect(pausedRefusal(OWNER, 'trial')).toBe(`This account is paused because its trial has ended, so ${add}. Add payment details on the Account page to carry on; everything is still here.`);
  expect(pausedRefusal(OWNER, 'unpaid')).toBe(`This account is paused because a payment failed, so ${add}. Update the payment details on the Account page to carry on; everything is still here.`);
  expect(pausedRefusal(OWNER, 'ended')).toBe(`This account is paused because its plan has ended, so ${add}. Add payment details on the Account page to carry on; everything is still here.`);
  expect(pausedRefusal(OWNER, 'operator')).toBe(`Shortline has paused this account, so ${add}. Write to ${SUPPORT_EMAIL} about it; everything is still here.`);
  expect(pausedRefusal(OWNER, null)).toBe(`This account is paused, so ${add}; everything is still here.`);
  for (const why of ['trial', 'unpaid', 'ended', 'operator', null] as const) {
    expect(pausedRefusal(OTHER, why)).toBe(`This account is paused, so ${add}. Ask Dana Reyes, the account's owner, about it; everything is still here.`);
    expect(pausedLine(OTHER, why)).toBe(`This account is paused: ${add}. Ask Dana Reyes, the account's owner, about it. Everything can still be read, exported and printed.`);
  }
  const read = 'Everything can still be read, exported and printed.';
  expect(pausedLine(OWNER, 'trial')).toBe(`This account is paused because its trial has ended: ${add} until payment details are added. ${read}`);
  expect(pausedLine(OWNER, 'unpaid')).toBe(`This account is paused because a payment failed: ${add} until the payment details are updated. ${read}`);
  expect(pausedLine(OWNER, 'ended')).toBe(`This account is paused because its plan has ended: ${add} until payment details are added. ${read}`);
  expect(pausedLine(OWNER, 'operator')).toBe(`Shortline has paused this account: ${add}. Write to ${SUPPORT_EMAIL} about it. ${read}`);
  expect(pausedLine(OWNER, null)).toBe(`This account is paused: ${add}. ${read}`);
  // Paying does not lift a pause Shortline made, and someone who is not the owner is told nothing about payment.
  for (const why of ['operator', null] as const) {
    expect(pausedRefusal(OWNER, why)).not.toMatch(/payment|paid/);
    expect(pausedLine(OWNER, why)).not.toMatch(/payment|paid/);
  }
  for (const why of ['trial', 'unpaid', 'ended', 'operator'] as const) expect(pausedLine(OTHER, why) + pausedRefusal(OTHER, why)).not.toMatch(/payment|paid|restore/i);
  expect(RUN_PAUSED).toBe('This account is paused, so the automation did not run.');
  expect(ownerOnly('Dana Reyes')).toBe("Only Dana Reyes, the account's owner, can see the plan and payments.");
});

test('the account page says each state in words', () => {
  expect([stateWords(billing({})), stateWords(billing({ trialDaysLeft: 1 })), stateWords(billing({ trialDaysLeft: 0 }))])
    .toEqual(['23 days left in your trial', '1 day left in your trial', 'Your trial ends today']);
  expect(stateWords(billing({ state: 'active', trialDaysLeft: null, nextPaymentOn: '2027-01-06' }))).toBe('Your Starter plan is paid. It renews on 2027-01-06 for $29.');
  expect(stateWords(billing({ state: 'active', trialDaysLeft: null, startsOn: '2027-01-06' }))).toBe('Your Starter plan starts on 2027-01-06. You will not be charged before then.');
  expect(stateWords(billing({ state: 'active', trialDaysLeft: null }))).toBe('Your Starter plan is paid.');
  // A plan given during the trial and cancelled before it started: it will not start, and the account pauses after the trial.
  expect(stateWords(billing({ state: 'active', trialDaysLeft: null, startsOn: '2027-01-07', endsOn: '2027-01-06' })))
    .toBe('Your Starter plan was cancelled before it started, so you will not be charged. After 2027-01-06 the account is paused until payment details are added.');
  // A cancelled plan says it will not renew, whatever the next payment's date says.
  expect(stateWords(billing({ state: 'active', trialDaysLeft: null, endsOn: '2027-01-06', nextPaymentOn: '2027-01-06' }))).toMatch(/is paid until 2027-01-06 and will not renew/);
  expect(stateWords(billing({ state: 'active', plan: 'farm', trialDaysLeft: null, endsOn: '2027-01-06' })))
    .toBe('Your Farm plan is paid until 2027-01-06 and will not renew. After that day the account is paused until payment details are added.');
  expect(stateWords(billing({ state: 'past_due', trialDaysLeft: null, payBy: '2026-12-21' })))
    .toBe('A payment failed. Update the payment details by 2026-12-21; after that day the account is paused until it is paid.');
  const paused = (pausedWhy: AccountBilling['pausedWhy']) => stateWords(billing({ state: 'paused', pausedWhy, trialDaysLeft: null }));
  expect(paused('trial')).toBe('Your trial has ended, so the account is paused. Add payment details to carry on; everything is still here.');
  expect(paused('unpaid')).toBe('The account is paused because a payment failed and was not put right. Update the payment details to carry on; everything is still here.');
  expect(paused('ended')).toBe('Your plan has ended, so the account is paused. Add payment details to carry on; everything is still here.');
  expect(paused('operator')).toBe(`Shortline has paused this account. Write to ${SUPPORT_EMAIL} about it; everything is still here.`);
  // A fact the server should have sent and did not is left out of the sentence, never printed empty.
  expect(paused(null)).toBe('The account is paused. Everything is still here.');
  expect(stateWords(billing({ state: 'past_due', trialDaysLeft: null }))).toBe('A payment failed. Update the payment details to carry on.');
  expect(stateWords(billing({ trialDaysLeft: null }))).toBe('You are in your trial');
  expect(stateWords(billing({ state: 'comp', plan: 'farm', trialDaysLeft: null }))).toBe('Your Farm plan was set for you by Shortline. There is nothing to pay.');
  expect([planLine('starter'), planLine('farm'), planLine('operation')]).toEqual(['Starter: 5,000 records, $29 a month', 'Farm: 25,000 records, $59 a month', 'Operation: 100,000 records, $119 a month']);
  expect([nextPlanText('starter'), nextPlanText('farm'), nextPlanText('operation')])
    .toEqual(['The next plan up, Farm, holds 25,000 records for $59 a month.', 'The next plan up, Operation, holds 100,000 records for $119 a month.', 'This is the largest plan.']);
});

test('the line under the header is the worst thing true of the account, with one link', () => {
  expect(standingLine(standing({}))).toBeNull();
  expect(standingLine(standing({ usage: usage(4600) }))).toEqual({ tone: 'note', text: 'You have used 4,600 of your 5,000 records.', link: { to: '/account', label: 'See plans' } });
  expect(standingLine(standing({ usage: usage(4800) }))?.tone).toBe('warn');
  expect(standingLine(standing({ usage: usage(5000) }))?.tone).toBe('stop');
  // Someone who is told no count is shown no line for it.
  expect(standingLine(standing({ isOwner: false, usage: null }))).toBeNull();
  expect([trialLine(5), trialLine(1), trialLine(0)]).toEqual(['Your trial ends in 5 days.', 'Your trial ends tomorrow.', 'Your trial ends today.']);
  expect(standingLine(standing({ state: 'trial', trialDaysLeft: 8 }))).toBeNull();
  expect(standingLine(standing({ state: 'trial', trialDaysLeft: 7 }))).toEqual({ tone: 'note', text: 'Your trial ends in 7 days.', link: { to: '/account', label: 'Add payment details' } });
  expect(dueLine('2026-12-21')).toBe('A payment for this account failed. Update the payment details by 2026-12-21.');
  // A failing payment comes before the cap; paused before everything.
  expect(standingLine(standing({ state: 'past_due', payBy: '2026-12-21', usage: usage(5000) })))
    .toEqual({ tone: 'warn', text: dueLine('2026-12-21'), link: { to: '/account', label: 'Update payment details' } });
  for (const why of ['trial', 'unpaid', 'ended'] as const) {
    expect(standingLine(standing({ state: 'paused', pausedWhy: why, usage: usage(5000) })))
      .toEqual({ tone: 'stop', text: pausedLine(OWNER, why), link: { to: '/account', label: 'Restore the account' } });
  }
  // Paying does not lift a pause Shortline made, so its owner is given no link to the account page.
  expect(standingLine(standing({ state: 'paused', pausedWhy: 'operator' }))).toEqual({ tone: 'stop', text: pausedLine(OWNER, 'operator'), link: null });
  expect(standingLine(standing({ state: 'paused', pausedWhy: null }))).toEqual({ tone: 'stop', text: pausedLine(OWNER, null), link: null });
  expect(standingLine(standing({ state: 'paused', isOwner: false, usage: null }))).toEqual({ tone: 'stop', text: pausedLine(OTHER, null), link: null });
  // The cap comes before a trial's last week.
  expect(standingLine(standing({ state: 'trial', trialDaysLeft: 3, usage: usage(4600) }))?.link?.label).toBe('See plans');
  expect(standingLine(standing({ state: 'trial', trialDaysLeft: 0 }))?.text).toBe('Your trial ends today.');
});

test('the words of the routes are the ones the plan lists', () => {
  expect(BILLING_MESSAGES).toEqual({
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
  });
});

test('an account whose plan Shortline set is not told to move up a plan it does not have', () => {
  expect(capLine(usage(5000), false)).toBe('You have used all 5,000 of your records, so no more can be added. Deleting records makes room.');
  expect(capLine(usage(5001), false)).toBe('You have 5,001 records and your plan holds 5,000, so no more can be added. Deleting records makes room.');
  expect(capLine({ records: 0, cap: 0, level: 'full' }, false)).toBe('Your plan holds no records, so none can be added.');
  expect(capLine(usage(5000))).toContain('moving up a plan');
  const s: Standing = { state: 'comp', isOwner: true, ownerName: 'Dana', usage: usage(5000), pausedWhy: null, trialDaysLeft: null, payBy: null };
  expect(standingLine(s)!.text).not.toContain('plan makes room');
  expect(standingLine({ ...s, state: 'active' })!.text).toContain('moving up a plan');
});
