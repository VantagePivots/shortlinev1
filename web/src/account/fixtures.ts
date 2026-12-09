import type { AccountBilling, Standing, Usage } from '@shortline/shared/billing';
import { capLevel } from '@shortline/shared/plans';

// An account's standing and its billing as the server sends them.

/** A count of records against a cap (the Starter plan's 5,000 unless given), with how near it the server says it is. */
export const usage = (records: number, cap = 5_000): Usage => ({ records, cap, level: capLevel(records, cap) });

/** An owner of an active account with 100 of 5,000 records; the owner's name is Dana Reyes. */
export const standing = (over: Partial<Standing> = {}): Standing => ({
  state: 'active',
  isOwner: true,
  ownerName: 'Dana Reyes',
  usage: usage(100),
  pausedWhy: null,
  trialDaysLeft: null,
  payBy: null,
  ...over,
});

/** A trial on the Starter plan with 23 days left and 3,412 of 5,000 records. */
export const billing = (over: Partial<AccountBilling> = {}): AccountBilling => ({
  state: 'trial',
  pausedWhy: null,
  plan: 'starter',
  usage: usage(3_412),
  trialDaysLeft: 23,
  firstPaymentOn: '2027-01-06',
  firstPaymentAtOnce: false,
  nextPaymentOn: null,
  startsOn: null,
  endsOn: null,
  payBy: null,
  hasPaymentDetails: false,
  waiting: false,
  ...over,
});
