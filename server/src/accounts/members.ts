import { randomUUID } from 'node:crypto';
import { withTransaction, type Pool } from '../db.js';
import { AppError } from '../errors.js';
import { AUTH_MESSAGES } from '@shortline/shared/auth';
import { isUuid, notFound } from '../lib/common.js';
import { hashPassword } from '../auth/passwords.js';
import { inviteExistsLetter, inviteLetter } from '../mail/letters.js';
import { queueMail } from '../mail/queue.js';
import { createSession, hashToken, INVITE_DAYS, inviteAgain, newToken, throttleInvitation, type AuthDeps } from '../auth/service.js';

export interface Member { userId: string; email: string; isOwner: boolean; pending: boolean }

export const MSG_INVITE_INVALID = 'That invitation link is no longer valid';
const MSG_ALREADY_HERE = 'That person is already in this account';

export async function listMembers(pool: Pool, accountId: string): Promise<Member[]> {
  const { rows } = await pool.query<{ id: string; email: string; is_owner: boolean; pending: boolean }>(
    `select id, email::text as email, is_owner, (password_hash is null) as pending
     from core.users where account_id = $1
     order by is_owner desc, lower(email::text), id`,
    [accountId],
  );
  return rows.map((r) => ({ userId: r.id, email: r.email, isOwner: r.is_owner, pending: r.pending }));
}

/**
 * Invites a person to the account by email, under the name the owner typed for them (null for none). An address that
 * already has a person in another account is answered, counted and limited exactly as any other address: nothing is made
 * in this account and that address is sent an email saying someone at this account tried to invite it. Only an address
 * already in this account, which the owner can see in their own list, is a conflict.
 */
export async function inviteMember(
  deps: AuthDeps, accountId: string, accountName: string, email: string, name: string | null = null,
): Promise<void> {
  const token = newToken();
  const userId = randomUUID();
  await withTransaction(deps.pool, async (c) => {
    // Before the person and the link are written, and kept whatever the address turns out to be: the count commits with the mail.
    await throttleInvitation(c, accountId, email);
    const made = await c.query(
      `insert into core.users (id, account_id, email, is_owner, name) values ($1, $2, $3, false, $4)
       on conflict (email) do nothing`,
      [userId, accountId, email, name],
    );
    if (made.rowCount === 0) {
      const { rows } = await c.query<{ account_id: string; email: string }>(
        'select account_id, email::text as email from core.users where email = $1', [email]);
      const person = rows[0];
      if (!person) throw new AppError('busy', 'Try again in a moment');
      // The owner can see their own people, so this says nothing they could not read in their list. The count is not kept.
      if (person.account_id === accountId) throw new AppError('conflict', MSG_ALREADY_HERE);
      await queueMail(c, {
        kind: 'invite-exists', accountId: person.account_id, to: person.email,
        ...inviteExistsLetter({ publicUrl: deps.config.publicUrl, to: person.email, accountName }),
      });
      return;
    }
    await c.query(
      `insert into core.email_tokens (id, user_id, purpose, token_hash, expires_at)
       values ($1, $2, 'invite', $3, now() + make_interval(days => $4))`,
      [randomUUID(), userId, hashToken(token), INVITE_DAYS],
    );
    // Last: the invitation's mail exists exactly when the invitation does, and the worker sends it, trying again until
    // the provider takes it.
    await queueMail(c, {
      kind: 'invite', accountId, to: email,
      ...inviteLetter({ publicUrl: deps.config.publicUrl, to: email, accountName, token, days: INVITE_DAYS }),
    });
  });
}

/** Sends a pending person a new invitation link; their older links stop working. Their email address. */
export async function resendInvite(deps: AuthDeps, accountId: string, accountName: string, userId: string): Promise<string> {
  if (!isUuid(userId)) throw notFound();
  return withTransaction(deps.pool, async (c) => {
    // A plain read takes no lock: the person's links are taken before the person, inside inviteAgain, as accepting takes them.
    const { rows } = await c.query<{ email: string; joined: boolean }>(
      'select email::text as email, (password_hash is not null) as joined from core.users where id = $1 and account_id = $2',
      [userId, accountId],
    );
    const person = rows[0];
    if (!person) throw notFound();
    if (person.joined) throw new AppError('conflict', AUTH_MESSAGES.joined);
    if (await inviteAgain(c, deps.config.publicUrl, { userId, accountId, accountName })) return person.email;
    // Accepted or taken back since the read: which one decides the answer.
    const { rows: now } = await c.query('select 1 from core.users where id = $1 and account_id = $2', [userId, accountId]);
    throw now.length ? new AppError('conflict', AUTH_MESSAGES.joined) : notFound();
  });
}

/**
 * Takes a pending person's invitation back: they, their links and any place they were given in an app are removed. Their
 * email address. The links go first and then the person, the order accepting an invitation takes them; a refusal rolls
 * the links back.
 */
export async function revokeInvite(deps: AuthDeps, accountId: string, userId: string): Promise<string> {
  if (!isUuid(userId)) throw notFound();
  return withTransaction(deps.pool, async (c) => {
    await c.query(
      'delete from core.email_tokens t using core.users u where t.user_id = u.id and u.id = $1 and u.account_id = $2',
      [userId, accountId],
    );
    const { rows } = await c.query<{ email: string; joined: boolean }>(
      `select email::text as email, (password_hash is not null) as joined from core.users
       where id = $1 and account_id = $2 for update`,
      [userId, accountId],
    );
    const person = rows[0];
    if (!person) throw notFound();
    if (person.joined) throw new AppError('conflict', AUTH_MESSAGES.joined);
    await c.query('delete from core.users where id = $1 and account_id = $2 and password_hash is null', [userId, accountId]);
    return person.email;
  });
}

/**
 * Spends the invite token, sets the password, verifies the email and starts a session. A name given replaces the one the
 * person was invited under; none keeps it.
 */
export async function acceptInvite(deps: AuthDeps, token: string, password: string, name: string | null = null): Promise<{ token: string }> {
  // The link first: a request with none that works costs a read, not a hash of its password.
  const live = await deps.pool.query(
    "select 1 from core.email_tokens where token_hash = $1 and purpose = 'invite' and used_at is null and expires_at > now()", [hashToken(token)]);
  if (live.rowCount === 0) throw new AppError('invalid', MSG_INVITE_INVALID);
  const passwordHash = await hashPassword(password);
  return withTransaction(deps.pool, async (c) => {
    const { rows } = await c.query<{ user_id: string }>(
      `update core.email_tokens set used_at = now()
       where token_hash = $1 and purpose = 'invite' and used_at is null and expires_at > now()
       returning user_id`,
      [hashToken(token)],
    );
    const row = rows[0];
    if (!row) throw new AppError('invalid', MSG_INVITE_INVALID);
    await c.query(
      `update core.users set password_hash = $2, email_verified_at = coalesce(email_verified_at, now()), name = coalesce($3, name)
       where id = $1`,
      [row.user_id, passwordHash, name],
    );
    return { token: await createSession(c, row.user_id) };
  });
}
