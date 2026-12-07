import { randomUUID } from 'node:crypto';
import { withTransaction, type Pool } from '../db.js';
import { AppError } from '../errors.js';
import { isUniqueViolation } from '../lib/common.js';
import { hashPassword } from '../auth/passwords.js';
import { createSession, hashToken, INVITE_DAYS, newToken, type AuthDeps } from '../auth/service.js';

export interface Member { userId: string; email: string; isOwner: boolean; pending: boolean }

export const MSG_INVITE_INVALID = 'That invitation link is no longer valid';
const MSG_INVITE_NOT_SENT = "We couldn't send the invitation email. Try again.";
const MSG_EMAIL_TAKEN = 'Someone with that email already has a Shortline account';

export async function listMembers(pool: Pool, accountId: string): Promise<Member[]> {
  const { rows } = await pool.query<{ id: string; email: string; is_owner: boolean; pending: boolean }>(
    `select id, email::text as email, is_owner, (password_hash is null) as pending
     from core.users where account_id = $1
     order by is_owner desc, lower(email::text), id`,
    [accountId],
  );
  return rows.map((r) => ({ userId: r.id, email: r.email, isOwner: r.is_owner, pending: r.pending }));
}

/** Invites a person to the account by email, under the name the owner typed for them (null for none). */
export async function inviteMember(
  deps: AuthDeps, accountId: string, accountName: string, email: string, name: string | null = null,
): Promise<void> {
  const token = newToken();
  const userId = randomUUID();
  try {
    await withTransaction(deps.pool, async (c) => {
      await c.query('insert into core.users (id, account_id, email, is_owner, name) values ($1, $2, $3, false, $4)',
        [userId, accountId, email, name]);
      await c.query(
        `insert into core.email_tokens (id, user_id, purpose, token_hash, expires_at)
         values ($1, $2, 'invite', $3, now() + make_interval(days => $4))`,
        [randomUUID(), userId, hashToken(token), INVITE_DAYS],
      );
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError('conflict', MSG_EMAIL_TAKEN);
    throw err;
  }
  try {
    await deps.mailer.send({
      to: email,
      subject: `You're invited to ${accountName} on Shortline`,
      text: `You've been invited to join ${accountName} on Shortline. Choose a password to accept:\n\n${deps.config.publicUrl}/accept-invite?token=${token}\n\nThis link works for ${INVITE_DAYS} days.`,
    });
  } catch {
    // Nothing was delivered, so don't leave a pending member (and a stranded address) behind.
    await deps.pool.query('delete from core.users where id = $1 and password_hash is null', [userId]);
    throw new AppError('invalid', MSG_INVITE_NOT_SENT);
  }
}

/**
 * Spends the invite token, sets the password, verifies the email and starts a session. A name given replaces the one the
 * person was invited under; none keeps it.
 */
export async function acceptInvite(deps: AuthDeps, token: string, password: string, name: string | null = null): Promise<{ token: string }> {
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
