import { THROTTLE_LIMITS, THROTTLE_MESSAGES } from '@shortline/shared/auth';
import { AppError } from '../errors.js';
import type { Queryable } from '../schema/load.js';

/** One thing a stranger can make the server do, and how often: `limit` times in `minutes`, refused in `words`. */
export interface Throttle { what: string; limit: number; minutes: number; words: string }

export const THROTTLES = {
  signUpNet: { what: 'signup-net', ...THROTTLE_LIMITS.signUp, words: THROTTLE_MESSAGES.signUp },                      // sign-ups from one network address
  verifyMail: { what: 'verify-mail', ...THROTTLE_LIMITS.verifyMail, words: THROTTLE_MESSAGES.verifyMail },             // verification emails to one address
  resetMail: { what: 'reset-mail', ...THROTTLE_LIMITS.resetMail, words: THROTTLE_MESSAGES.resetMail },                 // reset links to one address
  inviteAccount: { what: 'invite-account', ...THROTTLE_LIMITS.inviteAccount, words: THROTTLE_MESSAGES.inviteAccount }, // invitation emails of one account
  inviteAddress: { what: 'invite-address', ...THROTTLE_LIMITS.inviteAddress, words: THROTTLE_MESSAGES.inviteAddress }, // invitation emails to one address
} as const satisfies Record<string, Throttle>;

/**
 * Counts one more of `t` for `key` (trimmed and lower-cased), or refuses with `rate_limited` and `t.words` when `t.limit`
 * were counted in the last `t.minutes`, or since `since` when that is given. A refusal is not itself counted. Two requests
 * at the same instant can both be counted at the limit's edge: the limit is a brake, not a lock.
 */
export async function throttle(q: Queryable, t: Throttle, key: string, now: () => Date = () => new Date(), since?: Date): Promise<void> {
  const at = now();
  const from = since ?? new Date(at.getTime() - t.minutes * 60_000);
  const k = key.trim().toLowerCase();
  const { rows } = await q.query<{ n: number }>(
    'select count(*)::int as n from core.throttle where what = $1 and key = $2 and at > $3', [t.what, k, from]);
  if ((rows[0]?.n ?? 0) >= t.limit) throw new AppError('rate_limited', t.words);
  await q.query('insert into core.throttle (what, key, at) values ($1, $2, $3)', [t.what, k, at]);
}
