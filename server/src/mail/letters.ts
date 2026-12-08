// What every email of the account's own says: its subject and its text. Each ends with a blank line and `whyLine`.
import { nextPlanText } from '@shortline/shared/billing';
import { nextPlan, planOf, type PlanId } from '@shortline/shared/plans';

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
 * is the count that reached it.
 */
export function capLetter(a: { publicUrl: string; to: string; accountName: string; plan: PlanId; records: number; cap: number; level: 80 | 95 | 100 }): Letter {
  const plan = planOf(a.plan).name;
  const largest = nextPlan(a.plan) === null;
  const account = `${a.publicUrl}/account`;
  const why = whyLine(a.publicUrl, a.to, `you are the owner of the ${a.accountName} account`);
  if (a.level === 100) {
    const room = largest ? 'delete records you no longer need' : 'delete records you no longer need or move up a plan';
    return {
      subject: `${a.accountName} has used all of its records`,
      text: `${a.accountName} has used all ${num(a.cap)} records its ${plan} plan holds, so new records can't be added now. `
        + 'Everything already there can still be read, changed, exported and printed.\n\n'
        + `To add records again, ${room}: ${account}\n\n${nextPlanText(a.plan)}\n\n${why}`,
    };
  }
  const left = a.cap - a.records;
  const used = `${a.accountName} has used ${num(a.records)} of the ${num(a.cap)} records its ${plan} plan holds`;
  const until = largest ? 'until some are deleted' : 'until some are deleted or the plan is moved up';
  return {
    subject: `${a.accountName} has used ${a.level}% of its records`,
    text: (a.level === 95 ? `${used}, so ${num(left)} ${left === 1 ? 'is' : 'are'} left.` : `${used}.`) + '\n\n'
      + `Nothing changes yet. When all ${num(a.cap)} are used, new records can't be added ${until}. Nothing already there is ever deleted or locked.\n\n`
      + (largest ? `See the account: ${account}` : `${nextPlanText(a.plan)} See the plans: ${account}`) + `\n\n${why}`,
  };
}
