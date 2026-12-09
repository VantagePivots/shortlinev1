import { THROTTLE_LIMITS, THROTTLE_MESSAGES } from '@shortline/shared/auth';
import { withTransaction } from '../db.js';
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
  // An invitation sent again because someone signed up with an invited address: counted apart from the owner's own resends.
  inviteSignUp: { what: 'invite-signup', ...THROTTLE_LIMITS.inviteAddress, words: THROTTLE_MESSAGES.inviteAddress },
  // Presses of Add payment details by one account: each can ask the payment provider several times and make a new page there.
  checkout: { what: 'billing-checkout', ...THROTTLE_LIMITS.signUp, words: 'Too many tries to add payment details in the last hour. Try again later.' },
} as const satisfies Record<string, Throttle>;

/**
 * Counts one more of `t` for `key` (trimmed and lower-cased), or refuses with `rate_limited` and `t.words` when `t.limit`
 * were counted in the last `t.minutes`, or since `since` when that is given. A refusal is not itself counted. The count
 * and the insert for one key run under a transaction-scoped advisory lock on that key (the pool is given a transaction
 * of its own; a client in a transaction holds the lock to that transaction's end), so a burst of parallel requests
 * cannot all read a count under the limit. The lock is on a hash of the key and is taken last among a request's locks.
 */
export async function throttle(q: Queryable, t: Throttle, key: string, now: () => Date = () => new Date(), since?: Date): Promise<void> {
  const at = now();
  const from = since ?? new Date(at.getTime() - t.minutes * 60_000);
  const k = key.trim().toLowerCase();
  await withTransaction(q, async (c) => {
    await c.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`${t.what}:${k}`]);
    const { rows } = await c.query<{ n: number }>(
      'select count(*)::int as n from core.throttle where what = $1 and key = $2 and at > $3', [t.what, k, from]);
    if ((rows[0]?.n ?? 0) >= t.limit) throw new AppError('rate_limited', t.words);
    await c.query('insert into core.throttle (what, key, at) values ($1, $2, $3)', [t.what, k, at]);
  });
}

/** The groups of an IPv6 address written out, eight of four hex digits; null when it is not one. */
function groupsOf(ip: string): string[] | null {
  let text = ip.split('%')[0]!.toLowerCase();
  const tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (tail) {
    const [a, b, c, d] = tail.slice(1).map(Number) as [number, number, number, number];
    text = `${text.slice(0, tail.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  const all = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...rest];
  return all.every((g) => /^[0-9a-f]{1,4}$/.test(g)) ? all.map((g) => g.padStart(4, '0')) : null;
}

/**
 * What a visitor's network address is counted as: an IPv4 address as it is, an IPv4-mapped IPv6 address as its IPv4, and any
 * other IPv6 address as the first 64 bits of it (one visitor holds a whole /64, so each address in it is the same visitor).
 */
export function networkOf(ip: string): string {
  const g = groupsOf(ip);
  if (!g) return ip;
  if (g.slice(0, 5).every((x) => x === '0000') && g[5] === 'ffff') {
    const hi = parseInt(g[6]!, 16);
    const lo = parseInt(g[7]!, 16);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return `${g.slice(0, 4).join(':')}::/64`;
}
