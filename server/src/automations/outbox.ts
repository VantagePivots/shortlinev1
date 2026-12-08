// The runs a record write sets off, written into core.automation_runs inside the write's own transaction, so a run is
// queued exactly when its record is saved.
import { AUTOMATION_LIMITS, RUN_MESSAGES } from '@shortline/shared/automations';
import type { Pool, PoolClient } from '../db.js';
import type { Fired, Watched, WriteCause, WriteEvent, WriteWatcher } from '../records/watch.js';

const isTextList = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');

export class Outbox implements WriteWatcher {
  /** Called by `queued()`: the worker's `nudge`, once a worker is there. */
  onQueued: () => void = () => undefined;

  constructor(private readonly pool: Pool) {}

  async forTable(tableId: string): Promise<Watched[]> {
    const { rows } = await this.pool.query<{ id: string; name: string; trigger_kind: WriteEvent; field_ids: unknown; filter: unknown }>(
      `select id, name, trigger_kind, definition->'trigger'->'fieldIds' as field_ids, definition->'filter' as filter
         from core.automations where table_id = $1 and enabled and trigger_kind in ('added', 'changed', 'reaches') order by position, id`,
      [tableId],
    );
    return rows.map((r) => ({ id: r.id, name: r.name, kind: r.trigger_kind, fieldIds: isTextList(r.field_ids) ? r.field_ids : [], filter: r.filter }));
  }

  /**
   * One statement. The automations are held `for key share`, so one being deleted is waited for and then left out, and
   * none can be deleted before the write commits; a run is inserted for each that is still there and on, in the order
   * given. A run past `AUTOMATION_LIMITS.maxDepth` is written already stopped, with why, so it is in the log and never runs.
   */
  async enqueue(c: PoolClient, appId: string, fired: Fired[]): Promise<number> {
    if (fired.length === 0) return 0;
    const { rows } = await c.query<{ status: string }>(
      `with live as (select id from core.automations where id = any($1::uuid[]) and enabled for key share)
       insert into core.automation_runs (automation_id, app_id, record_id, event, judged, depth, cause_run_id, status, note, finished_at)
       select f.automation_id, $2, f.record_id, f.event, f.judged, f.depth, f.cause_run_id,
              case when f.depth > $9 then 'stopped' else 'queued' end,
              case when f.depth > $9 then $10 end, case when f.depth > $9 then now() end
         from unnest($3::uuid[], $4::bigint[], $5::text[], $6::boolean[], $7::int[], $8::bigint[]) with ordinality
              as f(automation_id, record_id, event, judged, depth, cause_run_id, n)
         join live on live.id = f.automation_id
        order by f.n
       returning status`,
      [
        [...new Set(fired.map((f) => f.automationId))], appId,
        fired.map((f) => f.automationId), fired.map((f) => f.recordId), fired.map((f) => f.event), fired.map((f) => f.judged),
        fired.map((f) => f.depth), fired.map((f) => f.causeRunId), AUTOMATION_LIMITS.maxDepth, RUN_MESSAGES.tooDeep,
      ],
    );
    return rows.filter((r) => r.status === 'queued').length;
  }

  queued(): void {
    this.onQueued();
  }

  async applied(cause: WriteCause): Promise<{ tableId: string; recordId: string } | null> {
    const { rows } = await this.pool.query<{ table_id: string; record_id: string }>(
      'select table_id, record_id::text as record_id from core.automation_effects where run_id = $1 and action_id = $2 and part = 0',
      [cause.runId, cause.actionId],
    );
    const row = rows[0];
    return row ? { tableId: row.table_id, recordId: row.record_id } : null;
  }

  /** Its primary key is what makes a write once only: a second delivery of the action meets it and is rolled back. */
  async noteEffect(c: PoolClient, cause: WriteCause, wrote: { tableId: string; recordId: string }): Promise<void> {
    await c.query('insert into core.automation_effects (run_id, action_id, part, table_id, record_id) values ($1, $2, 0, $3, $4)',
      [cause.runId, cause.actionId, wrote.tableId, wrote.recordId]);
  }
}
