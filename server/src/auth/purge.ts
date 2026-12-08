import type { Pool } from '../db.js';

/**
 * Removes what is no longer needed: sign-in failures and throttle counts older than two days, sessions that ended, and
 * links used or ended more than a week ago. Answers how many rows went.
 */
export async function purgeOld(pool: Pool, now: () => Date = () => new Date()): Promise<number> {
  const at = now();
  const twoDays = new Date(at.getTime() - 2 * 86_400_000);
  const aWeek = new Date(at.getTime() - 7 * 86_400_000);
  let gone = 0;
  for (const [sql, params] of [
    ['delete from core.login_failures where failed_at < $1', [twoDays]],
    ['delete from core.throttle where at < $1', [twoDays]],
    ['delete from core.sessions where expires_at < $1', [at]],
    ['delete from core.email_tokens where (used_at is not null and used_at < $1) or expires_at < $1', [aWeek]],
  ] as const) {
    gone += (await pool.query(sql, [...params])).rowCount ?? 0;
  }
  return gone;
}
