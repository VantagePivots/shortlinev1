// The one gate of a paused account: a write or a design change is refused here, in words, whoever asks and whatever
// their role says; a read and an export pass.
import type { Me } from '@shortline/shared';
import { pausedRefusal, type PausedWhy } from '@shortline/shared/billing';
import { personNameSql } from '../accounts/people.js';
import type { AccessContext, Action } from '../access/authorize.js';
import type { Pool } from '../db.js';
import { AppError } from '../errors.js';
import type { Queryable } from '../schema/load.js';

/** A paused account, as a request's context carries it: whose name a refusal gives, and why it is paused. */
export interface Paused { ownerName: string; why: PausedWhy }

/** Whether the account is paused: one statement, null when it is not. */
export async function pausedOf(q: Queryable, accountId: string): Promise<Paused | null> {
  const { rows } = await q.query<{ owner_name: string; why: PausedWhy }>(
    `select coalesce((select ${personNameSql('o')} from core.users o where o.account_id = b.account_id and o.is_owner), '') as owner_name,
            b.paused_why as why
       from core.billing b where b.account_id = $1 and b.state = 'paused'`, [accountId]);
  return rows[0] ? { ownerName: rows[0].owner_name, why: rows[0].why } : null;
}

/** A paused account as a request's context carries it: also whether the caller is the account's owner, whatever role they are seeing the app as. */
export interface PausedFor extends Paused { owner: boolean }

const refusal = (owner: boolean, paused: Paused) =>
  new AppError('forbidden', pausedRefusal(owner ? { owner: true } : { owner: false, ownerName: paused.ownerName }, paused.why));

/** Refuses a write or a design change of a paused account (`forbidden`, `pausedRefusal`); `view` and `export` pass. */
export function requireOpen(ctx: AccessContext, action: Action): void {
  if (!ctx.paused || action === 'view' || action === 'export') return;
  throw refusal(ctx.paused.owner, ctx.paused);
}

/** The same for a route with no app context: making an app. */
export async function requireOpenAccount(pool: Pool, me: Me): Promise<void> {
  const paused = await pausedOf(pool, me.accountId);
  if (paused) throw refusal(me.isOwner, paused);
}
