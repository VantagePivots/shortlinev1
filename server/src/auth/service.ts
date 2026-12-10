import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Me } from '@tabulary/shared';
import { AUTH_MESSAGES, RESET_MINUTES } from '@tabulary/shared/auth';
import { todayIn } from '@tabulary/shared/forms';
import { TRIAL_DAYS, TRIAL_PLAN } from '@tabulary/shared/plans';
import type { Config } from '../config.js';
import { withTransaction, type Pool, type PoolClient } from '../db.js';
import { AppError } from '../errors.js';
import { isUniqueViolation } from '../lib/common.js';
import { inviteLetter, passwordLetter, resetLetter, signUpExistsLetter, verifyLetter } from '../mail/letters.js';
import { queueMail } from '../mail/queue.js';
import { accountTimeZone, knownTimeZone } from '../accounts/timeZone.js';
import { createTenantSchema } from '../tenant/schema.js';
import { THROTTLES, throttle } from './throttle.js';
import { hashPassword, verifyPassword } from './passwords.js';

export interface AuthDeps {
  pool: Pool;
  config: Config;
  /** The mail worker: told when a request has queued mail, so it is sent at once. */
  mail: { nudge(): void };
  /** False while sign-up is closed: the sign-up route then answers 403. */
  signUpOpen: boolean;
}

export const SESSION_DAYS = 30;
/** A session in use has its end moved when its last move was more than this many hours ago. */
export const RENEW_AFTER_HOURS = 24;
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

/** The unique key on a person's address (001_core.sql): only a clash on it is a taken address. */
const USERS_EMAIL_KEY = 'users_email_key';

/**
 * Makes an account and its owner in the caller's transaction: the account, its billing row (a trial whose last day is
 * counted from the account's own today), its tables and its owner. The owner has no password when `passwordHash` is
 * null (they choose one through a link), and counts as verified when `verified` is true.
 */
export async function createAccount(
  c: PoolClient,
  a: { accountId: string; userId: string; email: string; passwordHash: string | null; accountName: string; name?: string | null; timeZone?: unknown; verified: boolean },
): Promise<void> {
  await c.query('insert into core.accounts (id, name, time_zone) values ($1, $2, $3)',
    [a.accountId, a.accountName, await knownTimeZone(c, a.timeZone)]);
  await c.query(`insert into core.billing (account_id, plan, trial_ends_on)
    select id, $2, (now() at time zone time_zone)::date + $3::int from core.accounts where id = $1`, [a.accountId, TRIAL_PLAN, TRIAL_DAYS]);
  await createTenantSchema(c, a.accountId);
  await c.query(
    'insert into core.users (id, account_id, email, password_hash, is_owner, name, email_verified_at) values ($1, $2, $3, $4, true, $5, case when $6::boolean then now() end)',
    [a.userId, a.accountId, a.email, a.passwordHash, a.name ?? null, a.verified],
  );
}

/**
 * Makes an account, its owner and their verification link, and queues the verification email. An address that already
 * has a person makes nothing and answers the same, so sign-up never says whether an address has an account: that
 * address is told instead (`addressTaken`). The answer is then null.
 */
export async function signUp(
  deps: AuthDeps,
  input: { email: string; password: string; accountName: string; name?: string | null; timeZone?: unknown },
): Promise<{ userId: string; accountId: string } | null> {
  const passwordHash = await hashPassword(input.password);
  const accountId = randomUUID();
  const userId = randomUUID();
  const token = newToken();
  try {
    await withTransaction(deps.pool, async (c) => {
      await createAccount(c, { accountId, userId, email: input.email, passwordHash, accountName: input.accountName, name: input.name, timeZone: input.timeZone, verified: false });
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
    if (!isUniqueViolation(err) || (err as { constraint?: unknown }).constraint !== USERS_EMAIL_KEY) throw err;
    await addressTaken(deps, input.email);
    return null;
  }
  return { userId, accountId };
}

/**
 * Someone signed up with an address that already has a person. One who has joined is told so by email; one invited who
 * never joined is sent their invitation again, since signing in or choosing a new password cannot work for them yet.
 */
async function addressTaken(deps: AuthDeps, email: string): Promise<void> {
  try {
    await mailTheTaken(deps, email);
  } catch (err) {
    // Over a limit on invitations: the answer is the same as for any address, and nothing is sent.
    if (!(err instanceof AppError) || err.code !== 'rate_limited') throw err;
  }
}

async function mailTheTaken(deps: AuthDeps, email: string): Promise<void> {
  await withTransaction(deps.pool, async (c) => {
    const { rows } = await c.query<{ id: string; account_id: string; email: string; password_hash: string | null; account_name: string }>(
      `select u.id, u.account_id, u.email::text as email, u.password_hash, a.name as account_name
       from core.users u join core.accounts a on a.id = u.account_id where u.email = $1`,
      [email],
    );
    const person = rows[0];
    if (!person) return;
    if (person.password_hash === null) {
      await inviteAgain(c, deps.config.publicUrl, { userId: person.id, accountId: person.account_id, accountName: person.account_name }, 'signup');
      return;
    }
    await queueMail(c, {
      kind: 'signup-exists', accountId: person.account_id, to: person.email,
      ...signUpExistsLetter({ publicUrl: deps.config.publicUrl, to: person.email }),
    });
  });
}

/**
 * Counts one invitation email to `email` and of the account, in the caller's transaction, so the count commits only with
 * the mail. The address's count is by the day, from the start of today in the account's time zone; it comes first, so a
 * mail refused for its address is not counted against the account. Refuses with `rate_limited`. An invitation sent again
 * because someone signed up with the address (`by` 'signup') is counted under a key of its own and not against the
 * account, so a stranger cannot spend the owner's allowance.
 */
export async function throttleInvitation(c: PoolClient, accountId: string, email: string, by: 'owner' | 'signup' = 'owner'): Promise<void> {
  const { rows } = await c.query<{ start: Date }>(
    `select ((now() at time zone time_zone)::date)::timestamp at time zone time_zone as start from core.accounts where id = $1`,
    [accountId],
  );
  if (by === 'signup') {
    await throttle(c, THROTTLES.inviteSignUp, email, undefined, rows[0]?.start);
    return;
  }
  await throttle(c, THROTTLES.inviteAddress, email, undefined, rows[0]?.start);
  await throttle(c, THROTTLES.inviteAccount, accountId);
}

/**
 * Sends a person invited who has not joined a new invitation link, in the caller's transaction; their older links stop
 * working. Their links are taken before the person, as accepting an invitation takes them, so the two never wait on each
 * other. A person who joined meanwhile is sent nothing. Whether it was sent.
 */
export async function inviteAgain(
  c: PoolClient, publicUrl: string, who: { userId: string; accountId: string; accountName: string }, by: 'owner' | 'signup' = 'owner',
): Promise<boolean> {
  await c.query(
    "update core.email_tokens set used_at = now() where user_id = $1 and purpose = 'invite' and used_at is null",
    [who.userId],
  );
  const { rows } = await c.query<{ email: string }>(
    'select email::text as email from core.users where id = $1 and password_hash is null for update',
    [who.userId],
  );
  const person = rows[0];
  if (!person) return false;
  await throttleInvitation(c, who.accountId, person.email, by);
  const token = newToken();
  await c.query(
    `insert into core.email_tokens (id, user_id, purpose, token_hash, expires_at)
     values ($1, $2, 'invite', $3, now() + make_interval(days => $4))`,
    [randomUUID(), who.userId, hashToken(token), INVITE_DAYS],
  );
  await queueMail(c, {
    kind: 'invite', accountId: who.accountId, to: person.email,
    ...inviteLetter({ publicUrl, to: person.email, accountName: who.accountName, token, days: INVITE_DAYS }),
  });
  return true;
}

/** No person has this id: a statement for nobody costs what it costs for someone and changes nothing. */
const NOBODY = '00000000-0000-0000-0000-000000000000';

/** Closes a person's open links of one purpose, so only the one made next works. */
async function closeLinks(c: PoolClient, userId: string, purpose: 'verify' | 'reset'): Promise<void> {
  await c.query(
    'update core.email_tokens set used_at = now() where user_id = $1 and purpose = $2 and used_at is null',
    [userId, purpose],
  );
}

/** Makes a person's link to choose a new password, in the caller's transaction: their older ones stop working. Answers its token. */
export async function newResetLink(c: PoolClient, userId: string): Promise<string> {
  await closeLinks(c, userId, 'reset');
  const token = newToken();
  await c.query(
    `insert into core.email_tokens (id, user_id, purpose, token_hash, expires_at)
     values ($1, $2, 'reset', $3, now() + make_interval(mins => $4))`,
    [randomUUID(), userId, hashToken(token), RESET_MINUTES],
  );
  return token;
}

/** Emails a link to choose a new password, when the address is a person who has one. Answers nothing either way. */
export async function forgotPassword(deps: AuthDeps, email: string): Promise<void> {
  await withTransaction(deps.pool, async (c) => {
    const { rows } = await c.query<{ id: string; account_id: string; email: string; password_hash: string | null }>(
      'select id, account_id, email::text as email, password_hash from core.users where email = $1',
      [email],
    );
    const person = rows[0];
    // Nobody, or a person invited who never joined: the same statement runs and nothing is written.
    if (!person || person.password_hash === null) {
      await closeLinks(c, NOBODY, 'reset');
      return;
    }
    const token = await newResetLink(c, person.id);
    await queueMail(c, {
      kind: 'reset', accountId: person.account_id, to: person.email,
      ...resetLetter({ publicUrl: deps.config.publicUrl, to: person.email, token, minutes: RESET_MINUTES }),
    });
  });
}

/** Tells a person by email that their password was changed today, in their account's time zone. */
async function queuePasswordLetter(c: PoolClient, publicUrl: string, who: { accountId: string; email: string }): Promise<void> {
  const day = todayIn(await accountTimeZone(c, who.accountId), new Date());
  await queueMail(c, { kind: 'reset', accountId: who.accountId, to: who.email, ...passwordLetter({ publicUrl, to: who.email, day }) });
}

/** Spends a reset link: the new password is set, the address counts as verified, every session of the person ends, and they are told by email. */
export async function resetPassword(deps: AuthDeps, token: string, password: string): Promise<void> {
  // The link first: a request with none that works costs a read, not a hash of its password.
  const live = await deps.pool.query(
    "select 1 from core.email_tokens where token_hash = $1 and purpose = 'reset' and used_at is null and expires_at > now()", [hashToken(token)]);
  if (live.rowCount === 0) throw new AppError('invalid', AUTH_MESSAGES.resetInvalid);
  const passwordHash = await hashPassword(password);
  await withTransaction(deps.pool, async (c) => {
    const spent = await c.query<{ user_id: string }>(
      `update core.email_tokens set used_at = now()
       where token_hash = $1 and purpose = 'reset' and used_at is null and expires_at > now()
       returning user_id`,
      [hashToken(token)],
    );
    const userId = spent.rows[0]?.user_id;
    if (!userId) throw new AppError('invalid', AUTH_MESSAGES.resetInvalid);
    await closeLinks(c, userId, 'reset');
    const { rows } = await c.query<{ account_id: string; email: string }>(
      `update core.users set password_hash = $2, email_verified_at = coalesce(email_verified_at, now()) where id = $1
       returning account_id, email::text as email`,
      [userId, passwordHash],
    );
    const person = rows[0]!;
    // The person's row is held (above) when their sessions go; a session's renewal never holds a session row while it takes the person's.
    await c.query('delete from core.sessions where user_id = $1', [userId]);
    await c.query('delete from core.login_failures where email = $1', [person.email]);
    await queuePasswordLetter(c, deps.config.publicUrl, { accountId: person.account_id, email: person.email });
  });
}

/** Changes the signed-in person's password; every session of theirs but `keepToken`'s ends, and they are told by email. */
export async function changePassword(deps: AuthDeps, me: Me, keepToken: string, current: string, password: string): Promise<void> {
  const wrong = () => new AppError('invalid', 'Some fields need attention', { current: AUTH_MESSAGES.currentWrong });
  const { rows } = await deps.pool.query<{ password_hash: string | null }>(
    'select password_hash from core.users where id = $1', [me.userId],
  );
  const stored = rows[0]?.password_hash;
  if (!stored || !(await verifyPassword(stored, current))) throw wrong();
  const passwordHash = await hashPassword(password);
  await withTransaction(deps.pool, async (c) => {
    // The links before the person, as a reset takes them.
    await closeLinks(c, me.userId, 'reset');
    // Only over the password just checked: one changed meanwhile, by a reset or another device, is not the one given.
    const changed = await c.query(
      'update core.users set password_hash = $2 where id = $1 and password_hash = $3',
      [me.userId, passwordHash, stored],
    );
    if (changed.rowCount !== 1) throw wrong();
    await c.query('delete from core.sessions where user_id = $1 and token_hash <> $2', [me.userId, hashToken(keepToken)]);
    await queuePasswordLetter(c, deps.config.publicUrl, { accountId: me.accountId, email: me.email });
  });
}

/** Emails a new verification link, when the address is a person still waiting to verify. Answers nothing either way. */
export async function resendVerification(deps: AuthDeps, email: string): Promise<void> {
  await withTransaction(deps.pool, async (c) => {
    const { rows } = await c.query<{ id: string; account_id: string; email: string; waiting: boolean; account_name: string }>(
      `select u.id, u.account_id, u.email::text as email,
              (u.password_hash is not null and u.email_verified_at is null) as waiting, a.name as account_name
       from core.users u join core.accounts a on a.id = u.account_id where u.email = $1`,
      [email],
    );
    const person = rows[0];
    // Nobody, a person invited who never joined, or one already verified: the same statement runs and nothing is written.
    if (!person?.waiting) {
      await closeLinks(c, NOBODY, 'verify');
      return;
    }
    await closeLinks(c, person.id, 'verify');
    const token = newToken();
    await c.query(
      `insert into core.email_tokens (id, user_id, purpose, token_hash, expires_at)
       values ($1, $2, 'verify', $3, now() + make_interval(hours => $4))`,
      [randomUUID(), person.id, hashToken(token), VERIFY_HOURS],
    );
    await queueMail(c, {
      kind: 'verify', accountId: person.account_id, to: person.email,
      ...verifyLetter({ publicUrl: deps.config.publicUrl, to: person.email, accountName: person.account_name, token }),
    });
  });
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
    await c.query('update core.users set last_seen_at = now() where id = $1', [user.id]);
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

/**
 * The session's person, and whether its end was just moved (the cookie is then sent again). A session last renewed more
 * than `RENEW_AFTER_HOURS` ago is renewed to `SESSION_DAYS` from now and its person noted as seen: one extra statement a
 * day for each session. By the database's clock, as the session's end is.
 */
export async function getSessionUser(pool: Pool, token: string | undefined): Promise<(Me & { renewed: boolean }) | null> {
  if (!token) return null;
  const hash = hashToken(token);
  const { rows } = await pool.query<{
    user_id: string; email: string; account_id: string; account_name: string; is_owner: boolean; stale: boolean;
  }>(
    `select u.id as user_id, u.email::text as email, a.id as account_id, a.name as account_name, u.is_owner,
            s.expires_at < now() + make_interval(days => $2) - make_interval(hours => $3) as stale
     from core.sessions s
     join core.users u on u.id = s.user_id
     join core.accounts a on a.id = u.account_id
     where s.token_hash = $1 and s.expires_at > now()`,
    [hash, SESSION_DAYS, RENEW_AFTER_HOURS],
  );
  const r = rows[0];
  if (!r) return null;
  let renewed = false;
  if (r.stale) {
    // Two statements, each committed on its own, so no row lock is held while the next is taken: a reset or a change of
    // password takes the person's row and then deletes their sessions, the other way round from a renewal that held both.
    const moved = await pool.query<{ user_id: string }>(
      `update core.sessions set expires_at = now() + make_interval(days => $2)
       where token_hash = $1 and expires_at > now() returning user_id`,
      [hash, SESSION_DAYS],
    );
    renewed = moved.rows.length > 0;
    if (renewed) await pool.query('update core.users set last_seen_at = now() where id = $1', [moved.rows[0]!.user_id]);
  }
  return { userId: r.user_id, email: r.email, accountId: r.account_id, accountName: r.account_name, isOwner: r.is_owner, renewed };
}
