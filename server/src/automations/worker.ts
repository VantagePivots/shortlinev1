// What takes the runs a record write or a tick queued and runs them, one at a time in a process, oldest first. A run is
// taken in one statement of its own, so nothing is held while its actions run; any number of processes may each run a
// worker, and no run is taken by two of them at once.
import type { RunOutcome, TriggerKind } from '@shortline/shared';
import { AUTOMATION_LIMITS } from '@shortline/shared/automations';
import type { Pool } from '../db.js';
import { reasonOf } from '../files/meta.js';
import { pgCode } from '../lib/common.js';
import type { Mailer } from '../mail/mailer.js';
import type { RecordStore, StoreLog } from '../records/store.js';
import { runClaimed } from './run.js';

export interface RunLog extends StoreLog {
  /** Also an email not sent: by its run and action, and whether it was refused or not answered in time; never its address. */
  warn(details: { pgCode: string; pgMessage: string } | { runId: string; actionId: string; reason: 'refused' | 'timeout' }, message: string): void;
  error(details: { runId: string; err: unknown }, message: string): void;
}
/** `mailTimeoutMs` is how long a mail provider is given to answer (`AUTOMATION_LIMITS.mailTimeoutSeconds` unless given). */
export interface WorkerDeps { pool: Pool; store: RecordStore; mailer: Mailer; log: RunLog; now?: () => Date; mailTimeoutMs?: number }
/** A run as the worker takes it: `outcomes` are those an earlier try wrote. */
export interface ClaimedRun {
  id: string; automationId: string; recordId: string | null; event: TriggerKind; dueKey: string | null; depth: number;
  /** How often the worker has taken it since it was last queued, this time included. */
  tries: number;
  /** 1 when first queued; one more each time it is run again. */
  attempt: number;
  judged: boolean; outcomes: RunOutcome[];
}

const POLL_MS = 5_000;

/**
 * Takes the oldest run that is waiting and due, or was left running more than `AUTOMATION_LIMITS.claimMinutes` ago; null
 * when there is none. What an earlier try's actions did stays with the run; what failed is dropped as it is taken, since
 * each action reached writes its outcome anew.
 */
export async function claimNext(pool: Pool): Promise<ClaimedRun | null> {
  const { rows } = await pool.query<{
    id: string; automation_id: string; record_id: string | null; event: TriggerKind; due_key: string | null; depth: number;
    tries: number; attempt: number; judged: boolean; outcomes: RunOutcome[];
  }>(
    `update core.automation_runs set status = 'running', claimed_at = now(), tries = tries + 1,
            outcomes = coalesce((select jsonb_agg(o order by n) from jsonb_array_elements(outcomes) with ordinality as e(o, n)
                                  where o->>'status' = 'done'), '[]'::jsonb)
      where id = (select id from core.automation_runs
                   where (status = 'queued' and run_after <= now())
                      or (status = 'running' and claimed_at < now() - make_interval(mins => $1))
                   order by id limit 1 for update skip locked)
     returning id::text as id, automation_id, record_id::text as record_id, event, due_key, depth, tries, attempt, judged, outcomes`,
    [AUTOMATION_LIMITS.claimMinutes],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id, automationId: r.automation_id, recordId: r.record_id, event: r.event, dueKey: r.due_key, depth: r.depth,
    tries: r.tries, attempt: r.attempt, judged: r.judged, outcomes: r.outcomes,
  };
}

/**
 * Runs runs one after another. Every pass, however it was started (the poll, `nudge`, `drain`), is the one promise the
 * worker holds, so a process runs one run at a time, and `stop()` waits for it. A pass never rejects: a failure to take a
 * run (the database is not there) ends the pass and is logged once, and the next poll tries again; what goes wrong in a
 * run is that run's result (`runClaimed`).
 */
export class Worker {
  private pass: Promise<number> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Set while `stop` waits: the pass ends once the run in hand has its result. */
  private halting = false;
  /** A nudge came while a pass was going: the pass looks once more before it ends, so a run queued as it ends is not left for the poll. */
  private nudged = false;

  constructor(private readonly deps: WorkerDeps) {}

  /** Whether `start` was called and `stop` was not. */
  get started(): boolean {
    return this.timer !== null;
  }

  /** Takes and runs runs one after another until none is left to take; answers how many it ran. A call while a pass is going joins that pass. */
  drain(): Promise<number> {
    if (this.pass) return this.pass;
    const pass = this.loop().finally(() => {
      this.pass = null;
      // A nudge between the pass's last look and its end starts the next pass.
      if (this.nudged) {
        this.nudged = false;
        this.nudge();
      }
    });
    this.pass = pass;
    return pass;
  }

  /** Takes and runs one run; false when there was none to take. `drain` is a loop of it. */
  async runNext(): Promise<boolean> {
    const run = await claimNext(this.deps.pool);
    if (!run) return false;
    await runClaimed(this.deps, run);
    return true;
  }

  /** A run was queued in this process: a pass starts now, unless one is going or the worker is not started. */
  nudge(): void {
    if (!this.started) return;
    if (this.pass) this.nudged = true;
    else void this.drain();
  }

  /**
   * A pass every `pollMs` (5,000 unless given), for runs another process queued and runs waiting to be tried again, and
   * one at once, for the runs waiting when it starts. The timer never keeps the process up.
   */
  start(pollMs = POLL_MS): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.nudge(), pollMs);
    this.timer.unref();
    this.nudge();
  }

  /** No pass starts by itself any more; resolves once the run in progress, if any, has its result written. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const pass = this.pass;
    if (!pass) return;
    this.halting = true;
    try {
      await pass;
    } finally {
      this.halting = false;
    }
  }

  private async loop(): Promise<number> {
    let ran = 0;
    while (!this.halting) {
      // A nudge from here on may be for a run this look does not see.
      this.nudged = false;
      let took: boolean;
      try {
        took = await this.runNext();
      } catch (err) {
        this.deps.log.warn({ pgCode: pgCode(err) ?? '', pgMessage: reasonOf(err) }, 'automation worker could not take a run');
        break;
      }
      if (took) ran += 1;
      else if (!this.nudged) break;
    }
    return ran;
  }
}
