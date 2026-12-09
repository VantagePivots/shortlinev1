// What every email of the account's own says: its subject and its text. Each ends with a blank line and `whyLine`.
import { nextPlanText, type PausedWhy } from '@shortline/shared/billing';
import { nextPlan, planOf, priceText, TRIAL_PLAN, type PlanId } from '@shortline/shared/plans';
import { forSpan } from '@shortline/shared/auth';

export interface Letter { subject: string; text: string }

/** A count with its digits grouped, as every sentence about records writes it. */
const num = (n: number) => n.toLocaleString('en-US');

/** The last lines of every letter: who sent it and why this address got it. */
export function whyLine(publicUrl: string, to: string, why: string): string {
  return `--\nShortline (${publicUrl}) sent this to ${to} because ${why}.`;
}

export function verifyLetter(a: { publicUrl: string; to: string; accountName: string; token: string }): Letter {
  return {
    subject: 'Verify your email address',
    text: `Welcome to Shortline. Verify your email address to finish setting up ${a.accountName}:\n\n`
      + `${a.publicUrl}/verify?token=${a.token}\n\nThis link works for 24 hours.\n\n`
      + whyLine(a.publicUrl, a.to, 'this address was used to sign up for Shortline'),
  };
}

export function inviteLetter(a: { publicUrl: string; to: string; accountName: string; token: string; days: number }): Letter {
  return {
    subject: `You're invited to ${a.accountName} on Shortline`,
    text: `You've been invited to join ${a.accountName} on Shortline. Choose a password to accept:\n\n`
      + `${a.publicUrl}/accept-invite?token=${a.token}\n\nThis link works for ${a.days} days.\n\n`
      + whyLine(a.publicUrl, a.to, `the owner of ${a.accountName} invited this address`),
  };
}

/**
 * To the owner, when the account's count of records reaches 80% or 95% of its cap, or all of it, in a climb. `records`
 * is the count that reached it. `fixed`: moving up a plan is not something this account can do for more room (its plan
 * was given by Shortline, or its cap is its own), so the letter does not speak of the next plan.
 */
export function capLetter(a: { publicUrl: string; to: string; accountName: string; plan: PlanId; records: number; cap: number; level: 80 | 95 | 100; ownCap?: boolean; fixed?: boolean }): Letter {
  const plan = planOf(a.plan).name;
  // An account with a cap of its own is told that number, not its plan's.
  const holds = a.ownCap ? 'it is set to hold' : `its ${plan} plan holds`;
  const largest = a.fixed === true || nextPlan(a.plan) === null;
  const account = `${a.publicUrl}/account`;
  const why = whyLine(a.publicUrl, a.to, `you are the owner of the ${a.accountName} account`);
  if (a.level === 100) {
    const room = largest ? 'delete records you no longer need' : 'delete records you no longer need or move up a plan';
    return {
      subject: `${a.accountName} has used all of its records`,
      text: `${a.accountName} has used all ${num(a.cap)} records ${holds}, so new records can't be added now. `
        + 'Everything already there can still be read, changed, exported and printed.\n\n'
        + `To add records again, ${room}: ${account}\n\n${a.fixed ? '' : `${nextPlanText(a.plan)}\n\n`}${why}`,
    };
  }
  const left = a.cap - a.records;
  const used = `${a.accountName} has used ${num(a.records)} of the ${num(a.cap)} records ${holds}`;
  const until = largest ? 'until some are deleted' : 'until some are deleted or the plan is moved up';
  return {
    subject: `${a.accountName} has used ${a.level}% of its records`,
    text: (a.level === 95 ? `${used}, so ${num(left)} ${left === 1 ? 'is' : 'are'} left.` : `${used}.`) + '\n\n'
      + `Nothing changes yet. When all ${num(a.cap)} are used, new records can't be added ${until}. Nothing already there is ever deleted or locked.\n\n`
      + (largest ? `See the account: ${account}` : `${nextPlanText(a.plan)} See the plans: ${account}`) + `\n\n${why}`,
  };
}

const PAYMENT_FIRST_LINE: Record<'now' | 'day7' | 'day13' | 'last', (plan: string, account: string) => string> = {
  now: (plan, account) => `The payment for the ${plan} plan of ${account} did not go through.`,
  day7: (plan, account) => `The payment for the ${plan} plan of ${account} is still unpaid.`,
  day13: (plan, account) => `The payment for the ${plan} plan of ${account} is still unpaid, and tomorrow is the last day.`,
  last: (plan, account) => `The payment for the ${plan} plan of ${account} is still unpaid, and today is the last day.`,
};

/** To the owner when a payment fails (`now`) and while it stays unpaid (`day7`, `day13`, and `last` for a reminder that is late, sent on the last day itself). `payBy` is the last day to put it right, `YYYY-MM-DD` in the account's time zone. */
export function paymentLetter(a: { publicUrl: string; to: string; accountName: string; plan: PlanId; payBy: string; when: 'now' | 'day7' | 'day13' | 'last' }): Letter {
  const subject = {
    now: `A payment for ${a.accountName} failed`,
    day7: `A payment for ${a.accountName} is still unpaid`,
    day13: `Tomorrow is the last day to pay for ${a.accountName}`,
    last: `Today is the last day to pay for ${a.accountName}`,
  }[a.when];
  return {
    subject,
    text: `${PAYMENT_FIRST_LINE[a.when](planOf(a.plan).name, a.accountName)}\n\n`
      + `Nothing changes for now. Update the payment details by ${a.payBy}: ${a.publicUrl}/account\n\n`
      + 'If it is still unpaid after that day, the account is paused: everything stays where it is and can still be read, exported and printed, but nothing can be added or changed until it is paid.\n\n'
      + whyLine(a.publicUrl, a.to, `you are the owner of the ${a.accountName} account`),
  };
}

const PAUSED_FIRST_LINE: Record<PausedWhy, (account: string) => string> = {
  trial: (account) => `The trial of ${account} has ended.`,
  unpaid: (account) => `The payment for ${account} was not put right in time.`,
  ended: (account) => `The plan of ${account} has ended.`,
  operator: (account) => `Shortline has paused ${account}.`,
};

/** To the owner when the account is paused. Paying brings it back, except when Shortline paused it: that letter has no link to pay. */
export function pausedLetter(a: { publicUrl: string; to: string; accountName: string; why: PausedWhy }): Letter {
  return {
    subject: `${a.accountName} is paused`,
    text: `${PAUSED_FIRST_LINE[a.why](a.accountName)}\n\n`
      + 'The account is paused: everyone can still sign in and read, export and print everything, but nothing can be added or changed. Nothing has been deleted and nothing will be.\n\n'
      + (a.why === 'operator' ? '' : `To carry on, add or update the payment details: ${a.publicUrl}/account\n\n`)
      + whyLine(a.publicUrl, a.to, `you are the owner of the ${a.accountName} account`),
  };
}

/**
 * To the owner while the trial is ending: with 7 days left, with 1 (`tomorrow`) and, for a reminder that is late, on the
 * trial's last day itself (`0`, `today`). `endsOn` is that last day, `YYYY-MM-DD` in the account's time zone.
 */
export function trialLetter(a: { publicUrl: string; to: string; accountName: string; endsOn: string; days: 7 | 1 | 0 }): Letter {
  const plan = planOf(TRIAL_PLAN);
  const subject = { 7: 'Your Shortline trial ends in 7 days', 1: 'Your Shortline trial ends tomorrow', 0: 'Your Shortline trial ends today' }[a.days];
  const first = a.days === 0
    ? `The trial of ${a.accountName} ends today. To carry on after today, add payment details: ${a.publicUrl}/account`
    : `The trial of ${a.accountName} ends on ${a.endsOn}. To carry on after that day, add payment details: ${a.publicUrl}/account`;
  return {
    subject,
    text: `${first}\n\n`
      + `The ${plan.name} plan is ${priceText(plan.monthlyCents)} a month for up to ${num(plan.records)} records, with as many people as you like.\n\n`
      + `If you do nothing, the account is paused after ${a.days === 0 ? 'today' : 'that day'}: everything stays where it is and can still be read, exported and printed, and adding payment details brings it back.\n\n`
      + whyLine(a.publicUrl, a.to, `you are the owner of the ${a.accountName} account`),
  };
}

/** To an address that already has an account, when someone signs up with it again. */
export function signUpExistsLetter(a: { publicUrl: string; to: string }): Letter {
  return {
    subject: 'Someone tried to sign up with your address',
    text: 'Someone tried to sign up for Shortline with this address, but you already have an account. Sign in here:\n\n'
      + `${a.publicUrl}/signin\n\nIf you have forgotten your password, choose Forgot your password? on that page. `
      + 'If it was not you, nothing has changed and you can ignore this email.\n\n'
      + whyLine(a.publicUrl, a.to, 'someone tried to sign up for Shortline with this address'),
  };
}

/** To an address that already has an account, when the owner of another account tried to invite it. */
export function inviteExistsLetter(a: { publicUrl: string; to: string; accountName: string }): Letter {
  return {
    subject: 'Someone tried to invite your address',
    text: `Someone at ${a.accountName} tried to invite this address to Shortline. This address already has a Shortline account, and one address belongs to one account, so nothing has changed. `
      + 'You can ignore this email.\n\n'
      + `To use your account, sign in here: ${a.publicUrl}/signin\n\n`
      + whyLine(a.publicUrl, a.to, `someone at ${a.accountName} tried to invite this address to Shortline`),
  };
}

/** A link to choose a new password, which works for `minutes` and once. */
export function resetLetter(a: { publicUrl: string; to: string; token: string; minutes: number }): Letter {
  return {
    subject: 'Choose a new Shortline password',
    text: 'Someone asked to choose a new password for the Shortline account of this address. If it was you, use this link:\n\n'
      + `${a.publicUrl}/reset?token=${a.token}\n\nIt works for ${forSpan(a.minutes)}, and once. `
      + 'If it was not you, nothing has changed and you can ignore this email.\n\n'
      + whyLine(a.publicUrl, a.to, 'a new password was asked for at this address'),
  };
}

/** Tells a person their password was changed, on `day` (`YYYY-MM-DD`, in the account's time zone). */
export function passwordLetter(a: { publicUrl: string; to: string; day: string }): Letter {
  return {
    subject: 'Your Shortline password was changed',
    text: `The password of your Shortline account was changed on ${a.day}. If it was you, there is nothing to do.\n\n`
      + `If it was not you, choose a new password now: ${a.publicUrl}/forgot\n\n`
      + whyLine(a.publicUrl, a.to, 'this is the address of the account whose password changed'),
  };
}

/** What the operator's mail test sends: a few lines that say where it came from and that nothing is wanted. */
export function testLetter(a: { publicUrl: string; to: string }): Letter {
  return {
    subject: 'Shortline mail test',
    text: 'This is a test of the mail Shortline sends. If you can read it, mail from this server reaches you and there is nothing to do.\n\n'
      + whyLine(a.publicUrl, a.to, 'the person who runs this Shortline server asked for a test mail to this address'),
  };
}
