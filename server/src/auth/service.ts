import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Me } from '@shortline/shared';
import { TRIAL_DAYS, TRIAL_PLAN } from '@shortline/shared/plans';
import type { Config } from '../config.js';
import { withTransaction, type Pool, type PoolClient } from '../db.js';
import { AppError } from '../errors.js';
import { isUniqueViolation } from '../lib/common.js';
import { verifyLetter } from '../mail/letters.js';
import { queueMail } from '../mail/queue.js';
import { knownTimeZone } from '../accounts/timeZone.js';
import { createTenantSchema } from '../tenant/schema.js';
import { hashPassword, verifyPassword } from './passwords.js';

export interface AuthDeps {
  pool: Pool;
  config: Config;
  /** The mail worker: told when a request has queued mail, so it is sent at once. */
  mail: { nudge(): void };
}

export const SESSION_DAYS = 30;
const VERIFY_HOURS = 24;
export const INVITE_DAYS = 7;
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MINUTES = 15;

export const MSG_BAD_LOGIN = 'Email or password is incorrect';
export const MSG_UNVERIFIED = 'Check your email to verify your address first';

export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

let dummyHash: Promise<string> | undefined;

export async function signUp(
  deps: AuthDeps,
  input: { email: string; password: string; accountName: string; name?: string | null; timeZone?: unknown },
): Promise<{ userId: string; accountId: string }> {
  const passwordHash = await hashPassword(input.password);
  const accountId = randomUUID();
  const userId = randomUUID();
  const token = newToken();
  try {
    await withTransaction(deps.pool, async (c) => {
      await c.query('insert into core.accounts (id, name, time_zone) values ($1, $2, $3)',
        [accountId, input.accountName, await knownTimeZone(c, input.timeZone)]);
      // The account's billing row: a trial whose last day is counted from the account's own today.
      await c.query(`insert into core.billing (account_id, plan, trial_ends_on)
        select id, $2, (now() at time zone time_zone)::date + $3::int from core.accounts where id = $1`, [accountId, TRIAL_PLAN, TRIAL_DAYS]);
      await createTenantSchema(c, accountId);
      await c.query(
        'insert into core.users (id, account_id, email, password_hash, is_owner, name) values ($1, $2, $3, $4, true, $5)',
        [userId, accountId, input.email, passwordHash, input.name ?? null],
      );
      await c.query(
        `insert into core.email_tokens (id, user_id, purpose, token_hash, expires_at)
         values ($1, $2, 'verify', $3, now() + make_interval(hours => $4))`,
        [randomUUID(), userId, hashToken(token), VERIFY_HOURS],
      );
      // Last: the mail exists exactly when the account does, and the worker sends it.
      await queueMail(c, {
        kind: 'verify', accountId, to: input.email,
        ...verifyLetter({ publicUrl: deps.config.publicUrl, to: input.email, accountName: input.accountName, token }),
      });
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new AppError('conflict', 'An account with that email already exists');
    }
    throw err;
  }
  return { userId, accountId };
}

export async function verifyEmail(deps: AuthDeps, token: string): Promise<void> {
  await withTransaction(deps.pool, async (c) => {
    const { rows } = await c.query<{ user_id: string }>(
      `update core.email_tokens set used_at = now()
       where token_hash = $1 and purpose = 'verify' and used_at is null and expires_at > now()
       returning user_id`,
      [hashToken(token)],
    );
    const row = rows[0];
    if (!row) throw new AppError('invalid', 'This verification link is no longer valid');
    await c.query(
      'update core.users set email_verified_at = coalesce(email_verified_at, now()) where id = $1',
      [row.user_id],
    );
  });
}

export async function logIn(deps: AuthDeps, email: string, password: string): Promise<{ token: string }> {
  const { pool } = deps;
  const failures = await pool.query<{ n: number }>(
    `select count(*)::int as n from core.login_failures
     where email = $1 and failed_at > now() - make_interval(mins => $2)`,
    [email, FAILURE_WINDOW_MINUTES],
  );
  if ((failures.rows[0]?.n ?? 0) >= MAX_FAILURES) {
    throw new AppError('rate_limited', 'Too many sign-in attempts. Try again in a few minutes');
  }

  const { rows } = await pool.query<{ id: string; password_hash: string | null; email_verified_at: Date | null }>(
    'select id, password_hash, email_verified_at from core.users where email = $1',
    [email],
  );
  const user = rows[0];
  // Unknown email or no password set: hash a dummy so timing matches a real check.
  dummyHash ??= hashPassword('dummy password for timing');
  const ok = await verifyPassword(user?.password_hash ?? (await dummyHash), password);
  if (!user || !user.password_hash || !ok) {
    await pool.query('insert into core.login_failures (email) values ($1)', [email]);
    throw new AppError('unauthenticated', MSG_BAD_LOGIN);
  }
  if (!user.email_verified_at) throw new AppError('email_unverified', MSG_UNVERIFIED);

  return withTransaction(pool, async (c) => {
    const token = await createSession(c, user.id);
    await c.query('delete from core.login_failures where email = $1', [email]);
    return { token };
  });
}

/** Starts a session for the user and returns the raw token for the cookie. */
export async function createSession(c: PoolClient, userId: string): Promise<string> {
  const token = newToken();
  await c.query(
    `insert into core.sessions (id, user_id, token_hash, expires_at)
     values ($1, $2, $3, now() + make_interval(days => $4))`,
    [randomUUID(), userId, hashToken(token), SESSION_DAYS],
  );
  return token;
}

export async function logOut(deps: AuthDeps, token: string): Promise<void> {
  await deps.pool.query('delete from core.sessions where token_hash = $1', [hashToken(token)]);
}

export async function getSessionUser(pool: Pool, token: string | undefined): Promise<Me | null> {
  if (!token) return null;
  const { rows } = await pool.query<{
    user_id: string; email: string; account_id: string; account_name: string; is_owner: boolean;
  }>(
    `select u.id as user_id, u.email::text as email, a.id as account_id, a.name as account_name, u.is_owner
     from core.sessions s
     join core.users u on u.id = s.user_id
     join core.accounts a on a.id = u.account_id
     where s.token_hash = $1 and s.expires_at > now()`,
    [hashToken(token)],
  );
  const r = rows[0];
  if (!r) return null;
  return { userId: r.user_id, email: r.email, accountId: r.account_id, accountName: r.account_name, isOwner: r.is_owner };
}
