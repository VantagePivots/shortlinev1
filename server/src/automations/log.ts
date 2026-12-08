// An app's run log: what each run of its automations did, read a page at a time, newest first, and `Run again` for a
// run that failed. Only those who design the app read it or run a run again: an outcome's words name records and values
// of the app. The record a run was for is named under the reader's own context, so one gone or out of their sight has
// no name. A run's time is the database's own stamp, shown as the account's wall clock.
import type { RunEntry, RunOutcome, RunPage, RunStatus, TriggerKind } from '@shortline/shared';
import { AUTOMATION_LIMITS, RUN_MESSAGES, wallClock } from '@shortline/shared/automations';
import { isRecordId } from '@shortline/shared/filter';
import { authorize, isSeeingAs, seeingAsRefusal, type AccessContext } from '../access/authorize.js';
import { accountTimeZone } from '../accounts/timeZone.js';
import { requireOpen } from '../billing/gate.js';
import type { Pool } from '../db.js';
import { AppError } from '../errors.js';
import { recordNames } from '../forms/service.js';
import { isUuid, notFound } from '../lib/common.js';
import type { RecordStore, StoreLog } from '../records/store.js';
import { requireDesign } from '../schema/service.js';
import { plainlyAutomations } from './service.js';

const NO_LOG: StoreLog = { warn: () => undefined };
const PAGE = AUTOMATION_LIMITS.logPage;

/** The statuses each `result` of the log's filter stands for. */
const RESULTS: Readonly<Record<string, readonly RunStatus[]>> = {
  done: ['done'], failed: ['failed'], stopped: ['stopped'], waiting: ['queued', 'running'],
};

interface RunRow {
  id: string; automation_id: string; automation_name: string; table_id: string; record_id: string | null; event: TriggerKind;
  status: RunStatus; created_at: Date; note: string | null; outcomes: RunOutcome[]; attempt: number; enabled: boolean;
}
const RUN_COLUMNS = `r.id::text as id, r.automation_id, a.name as automation_name, a.table_id, r.record_id::text as record_id, r.event,
  r.status, r.created_at, r.note, r.outcomes, r.attempt, a.enabled`;

/** The app a run belongs to; null for an id that is not a run's. */
export async function appIdOfRun(pool: Pool, runId: string, log: StoreLog = NO_LOG): Promise<string | null> {
  return plainlyAutomations(log, 'read', async () => {
    if (!isRecordId(runId)) return null;
    const { rows } = await pool.query<{ app_id: string }>('select app_id from core.automation_runs where id = $1::bigint', [runId]);
    return rows[0]?.app_id ?? null;
  });
}

const filterRefused = () => new AppError('invalid', RUN_MESSAGES.filter);

/** The page's runs as the log shows them: each record named with one read for each table, the times in the account's zone. */
async function entries(pool: Pool, store: RecordStore, ctx: AccessContext, rows: readonly RunRow[]): Promise<RunEntry[]> {
  if (rows.length === 0) return [];
  const wanted = new Map<string, Set<string>>();
  for (const r of rows) if (r.record_id !== null) wanted.set(r.table_id, (wanted.get(r.table_id) ?? new Set()).add(r.record_id));
  const names = await recordNames(pool, store, ctx, wanted);
  const timeZone = await accountTimeZone(pool, ctx.accountId);
  return rows.map((r) => {
    const clock = wallClock(timeZone, r.created_at);
    const hh = String(Math.floor(clock.minutes / 60)).padStart(2, '0');
    const mm = String(clock.minutes % 60).padStart(2, '0');
    return {
      id: r.id, automationId: r.automation_id, automationName: r.automation_name, tableId: r.table_id,
      record: r.record_id === null ? null : { id: r.record_id, label: names.get(r.table_id)?.get(r.record_id) ?? null },
      event: r.event, status: r.status, at: r.created_at.toISOString(), when: `${clock.day} ${hh}:${mm}`,
      note: r.note, outcomes: r.outcomes, canRunAgain: r.status === 'failed' && r.enabled && !ctx.paused, attempt: r.attempt,
    };
  });
}

/** One run of the context's app as the log shows it; not_found when there is none. */
async function oneRun(pool: Pool, store: RecordStore, ctx: AccessContext, runId: string): Promise<RunEntry> {
  const { rows } = await pool.query<RunRow>(
    `select ${RUN_COLUMNS} from core.automation_runs r join core.automations a on a.id = r.automation_id
      where r.id = $1::bigint and r.app_id = $2`,
    [runId, ctx.appId],
  );
  const [entry] = await entries(pool, store, ctx, rows);
  if (!entry) throw notFound();
  return entry;
}

/**
 * A page of the app's run log, newest first; `query` as the route's query string gave it. `automation`, when given, is
 * the id of an automation of the app; `result` one of `done`, `failed`, `stopped` and `waiting` (queued or running);
 * `before` a run id, the `next` of the page before. Anything else is refused before the log is read. One statement reads
 * one run more than a page, over the index on `(app_id, id desc)`: run ids never repeat, so the order holds between pages
 * however many runs were written in one instant, and `next` is the last run's id only when there are older runs.
 */
export async function listRuns(
  pool: Pool, store: RecordStore, ctx: AccessContext, query: { automation?: unknown; result?: unknown; before?: unknown },
): Promise<RunPage> {
  return plainlyAutomations(store.log, 'read', async () => {
    await requireDesign(ctx, null, 'read');
    const { automation, result, before } = query;
    if (result !== undefined && !(typeof result === 'string' && Object.hasOwn(RESULTS, result))) throw filterRefused();
    if (before !== undefined && !isRecordId(before)) throw filterRefused();
    if (automation !== undefined) {
      if (!isUuid(automation)) throw filterRefused();
      const own = await pool.query('select 1 from core.automations where id = $1 and app_id = $2', [automation, ctx.appId]);
      if (!own.rowCount) throw filterRefused();
    }
    const params: unknown[] = [ctx.appId];
    const where = ['r.app_id = $1'];
    if (automation !== undefined) where.push(`r.automation_id = $${params.push(automation)}`);
    if (result !== undefined) where.push(`r.status = any($${params.push(RESULTS[result as string])}::text[])`);
    if (before !== undefined) where.push(`r.id < $${params.push(before)}::bigint`);
    const { rows } = await pool.query<RunRow>(
      `select ${RUN_COLUMNS} from core.automation_runs r join core.automations a on a.id = r.automation_id
        where ${where.join(' and ')} order by r.id desc limit $${params.push(PAGE + 1)}`,
      params,
    );
    const page = rows.slice(0, PAGE);
    return { runs: await entries(pool, store, ctx, page), next: rows.length > PAGE ? page[PAGE - 1]!.id : null };
  });
}

/** One run as the log has it; not_found when it is gone, is another app's, or the reader does not design its app. */
export async function readRun(pool: Pool, store: RecordStore, ctx: AccessContext, runId: string): Promise<RunEntry> {
  return plainlyAutomations(store.log, 'read', async () => {
    if (!(await authorize(ctx, 'design', null)).allowed) throw notFound();
    if (!isRecordId(runId)) throw notFound();
    return oneRun(pool, store, ctx, runId);
  });
}

/**
 * Sets a failed run to be run again, as it is: what it had done stays done. One statement checks that the run is failed
 * and its automation on, sets it waiting, raises its `attempt` and keeps only its `done` outcomes, so two asks at once
 * queue it once. The worker then skips the actions already done, and runs the automation as it is now: an action changed
 * since keeps its id and is run as changed; one removed is not run. When nothing was set, the run is read to say why.
 * Not found, as `readRun` answers, to anyone who may not design the app.
 * `outbox` is told a run was queued, so this process's worker takes it at once.
 */
export async function runAgain(
  pool: Pool, store: RecordStore, ctx: AccessContext, runId: string, outbox: { queued(): void },
): Promise<RunEntry> {
  return plainlyAutomations(store.log, 'write', async () => {
    requireOpen(ctx, 'design');
    // As reading it: to anyone who may not design the app the run is not there, so no one learns that a save of theirs
    // set an automation off. A designer seeing as a role is refused as every write is.
    if (!(await authorize(ctx, 'design', null)).allowed) throw isSeeingAs(ctx) ? seeingAsRefusal() : notFound();
    if (!isRecordId(runId)) throw notFound();
    const set = await pool.query(
      `update core.automation_runs r
          set status = 'queued', attempt = r.attempt + 1, tries = 0, run_after = now(), note = null, finished_at = null,
              outcomes = coalesce((select jsonb_agg(o order by n) from jsonb_array_elements(r.outcomes) with ordinality as e(o, n)
                                    where o->>'status' = 'done'), '[]'::jsonb)
         from core.automations a
        where r.id = $1::bigint and r.app_id = $2 and a.id = r.automation_id and r.status = 'failed' and a.enabled
       returning r.id`,
      [runId, ctx.appId],
    );
    if (!set.rowCount) {
      const { rows } = await pool.query<{ status: RunStatus; enabled: boolean }>(
        `select r.status, a.enabled from core.automation_runs r join core.automations a on a.id = r.automation_id
          where r.id = $1::bigint and r.app_id = $2`,
        [runId, ctx.appId],
      );
      const run = rows[0];
      if (!run) throw notFound();
      throw new AppError('conflict', run.status === 'failed' ? RUN_MESSAGES.turnOnFirst : RUN_MESSAGES.notFailed);
    }
    outbox.queued();
    return oneRun(pool, store, ctx, runId);
  });
}
