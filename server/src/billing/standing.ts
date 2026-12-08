// What a person is told about their account: its state, its count against its cap, and the days of a trial or a grace
// that are left. Every number and date is worked out here, in the account's time zone, and only drawn by the browser.
import type { Me } from '@shortline/shared';
import { type AccountState, type PausedWhy, type Standing } from '@shortline/shared/billing';
import { addDays } from '@shortline/shared/dates';
import { todayIn } from '@shortline/shared/forms';
import { capLevel, daysLeft, GRACE_DAYS } from '@shortline/shared/plans';
import { personNameSql } from '../accounts/people.js';
import { notFound } from '../lib/common.js';
import type { Queryable } from '../schema/load.js';
import { capOf } from './counts.js';

interface StandingRow {
  state: AccountState; plan: string; record_cap: number | null; records: string; paused_why: PausedWhy | null;
  trial_ends_on: string | null; past_due_since: Date | null; time_zone: string; owner: string | null; admin: boolean;
}

/** What `me` is told about their account: one statement. */
export async function standingOf(q: Queryable, me: Me, now: () => Date = () => new Date()): Promise<Standing> {
  const { rows } = await q.query<StandingRow>(
    `select b.state, b.plan, b.record_cap, b.record_count::text as records, b.paused_why, b.trial_ends_on::text as trial_ends_on,
            b.past_due_since, a.time_zone,
            (select ${personNameSql('o')} from core.users o where o.account_id = a.id and o.is_owner) as owner,
            exists (select 1 from core.app_admins d join core.apps p on p.id = d.app_id
                     where d.user_id = $2 and p.account_id = a.id) as admin
       from core.accounts a join core.billing b on b.account_id = a.id where a.id = $1`,
    [me.accountId, me.userId]);
  const row = rows[0];
  if (!row) throw notFound();
  const at = now();
  const today = todayIn(row.time_zone, at);
  const records = Number(row.records);
  const cap = capOf(row);
  return {
    state: row.state,
    isOwner: me.isOwner,
    ownerName: row.owner ?? '',
    usage: me.isOwner || row.admin ? { records, cap, level: capLevel(records, cap) } : null,
    pausedWhy: me.isOwner && row.state === 'paused' ? row.paused_why : null,
    trialDaysLeft: me.isOwner && row.state === 'trial' && row.trial_ends_on ? daysLeft(row.trial_ends_on, today) : null,
    payBy: me.isOwner && row.state === 'past_due' && row.past_due_since
      ? addDays(todayIn(row.time_zone, row.past_due_since), GRACE_DAYS) : null,
  };
}
