// The minute tick: what queues the runs of the date and schedule automations whose time has come, once each, and the
// sweep that keeps the run log to its limits. Neither runs an automation; the worker takes what they queue.
import type { AutomationTrigger } from '@shortline/shared';
import { AUTOMATION_LIMITS, dueDays, isTimeOfDay } from '@shortline/shared/automations';
import type { Pool } from 'pg';
import { withTransaction } from '../db.js';
import { reasonOf } from '../files/meta.js';
import { pgCode } from '../lib/common.js';
import type { StoreLog } from '../records/store.js';

/** The key of the advisory lock a tick holds, so two server processes never both queue the same minute. */
export const TICK_LOCK = 6_061_201;

export interface TickDeps { pool: Pool; log: StoreLog; now?: () => Date }

type TimedTrigger = Extract<AutomationTrigger, { kind: 'date' | 'schedule' }>;

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isWhole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** A stored trigger `dueDays` can read: a date trigger, or a schedule with a repeat it knows, each with its time of day. */
function timedTrigger(raw: unknown): TimedTrigger | null {
  if (!isObject(raw) || !isTimeOfDay(raw.at)) return null;
  if (raw.kind === 'date') return raw as TimedTrigger;
  if (raw.kind !== 'schedule' || !isObject(raw.repeat)) return null;
  const repeat = raw.repeat;
  const known = repeat.every === 'day'
    || (repeat.every === 'week' && Array.isArray(repeat.days) && repeat.days.every(isWhole))
    || (repeat.every === 'month' && isWhole(repeat.day));
  return known ? (raw as TimedTrigger) : null;
}

/**
 * One tick. Under the advisory lock, in one transaction: queues what fell due since the last tick, at most
 * `AUTOMATION_LIMITS.catchUpHours` back (the first tick ever looks one minute back), and notes this tick's time. Answers
 * how many runs it queued, or null when another process holds the lock.
 */
export async function tick(deps: TickDeps): Promise<{ queued: number } | null> {
  const { pool, log } = deps;
  const now = (deps.now ?? (() => new Date()))();
  try {
    return await withTransaction(pool, async (c) => {
      const { rows: [held] } = await c.query<{ held: boolean }>('select pg_try_advisory_xact_lock($1) as held', [TICK_LOCK]);
      if (!held?.held) return null;
      const { rows: [clock] } = await c.query<{ ticked_at: Date | null }>('select ticked_at from core.automation_clock');
      const last = clock?.ticked_at ?? null;
      const earliest = new Date(now.getTime() - AUTOMATION_LIMITS.catchUpHours * HOUR_MS);
      const from = last === null ? new Date(now.getTime() - MINUTE_MS) : (last < earliest ? earliest : last);
      // A clock set back queues nothing: the window is empty until the time it last ticked comes round again.
      const queued = from < now ? await tickWindow(pool, log, from, now) : 0;
      await c.query('update core.automation_clock set ticked_at = $1', [now]);
      return { queued };
    });
  } catch (err) {
    // The next tick covers this one's window, since the clock's row was left where it was.
    log.warn({ pgCode: pgCode(err) ?? '', pgMessage: reasonOf(err) }, 'automation tick failed');
    throw err;
  }
}

/**
 * Queues a run for each date or schedule automation, of every app or of one, for each day it fell due after `from` and
 * up to `to`: each automation and day once, however often it is asked. Takes no lock and leaves the clock's row alone.
 */
export async function tickWindow(pool: Pool, log: StoreLog, from: Date, to: Date, appId?: string): Promise<number> {
  const { rows } = await pool.query<{ id: string; app_id: string; trigger: unknown; time_zone: string }>(
    `select a.id, a.app_id, a.definition->'trigger' as trigger, c.time_zone
       from core.automations a
       join core.apps p on p.id = a.app_id
       join core.accounts c on c.id = p.account_id
      where a.enabled and a.trigger_kind in ('date', 'schedule') and ($1::uuid is null or a.app_id = $1::uuid)
      order by a.id`, [appId ?? null]);
  const automationIds: string[] = [];
  const appIds: string[] = [];
  const events: string[] = [];
  const dueKeys: string[] = [];
  for (const row of rows) {
    const trigger = timedTrigger(row.trigger);
    if (!trigger) {
      log.warn({ pgCode: '', pgMessage: `automation ${row.id}` }, 'automation trigger could not be read, so it was not ticked');
      continue;
    }
    for (const day of dueDays(trigger, row.time_zone, from, to)) {
      automationIds.push(row.id);
      appIds.push(row.app_id);
      events.push(trigger.kind);
      dueKeys.push(day);
    }
  }
  if (automationIds.length === 0) return 0;
  // The unique index makes every due run one run: a tick repeated after a failure, a window caught up twice, and a
  // time of day that comes twice when the clocks go back all meet it. An automation turned off since it was read is left.
  const queued = await pool.query(
    `insert into core.automation_runs (automation_id, app_id, event, due_key, status)
     select u.automation_id, u.app_id, u.event, u.due_key, 'queued'
       from unnest($1::uuid[], $2::uuid[], $3::text[], $4::text[]) as u(automation_id, app_id, event, due_key)
       join core.automations a on a.id = u.automation_id and a.enabled
     on conflict (automation_id, (coalesce(record_id, 0)), due_key) where due_key is not null do nothing`,
    [automationIds, appIds, events, dueKeys]);
  return queued.rowCount ?? 0;
}

/**
 * Removes finished runs older than `AUTOMATION_LIMITS.logDays` days, each app's finished runs past its newest `logRuns`,
 * and counts of mail older than a week. Answers how many runs it removed.
 */
export async function sweepRuns(pool: Pool, now: Date): Promise<number> {
  const old = await pool.query(
    `delete from core.automation_runs
      where status in ('done', 'failed', 'stopped') and finished_at < $1::timestamptz - make_interval(days => $2)`,
    [now, AUTOMATION_LIMITS.logDays]);
  const past = await pool.query(
    `delete from core.automation_runs r
      using (select id, row_number() over (partition by app_id order by id desc) as n from core.automation_runs) k
      where r.id = k.id and k.n > $1 and r.status in ('done', 'failed', 'stopped')`,
    [AUTOMATION_LIMITS.logRuns]);
  await pool.query('delete from core.automation_mail where day < $1::date - 7', [now]);
  return (old.rowCount ?? 0) + (past.rowCount ?? 0);
}
