// The one place bytes are ever deleted. A file's row leaves core.files first (a save, a record, field, table, app or
// account delete, or the expiry below), and the trigger queues its bytes in the same transaction; the sweep removes them
// only once that commit is in the queue. An upload's claim is on the same queue, due long after any upload has ended.
import { FILE_LIMITS } from '@shortline/shared/files';
import type { Pool } from 'pg';
import { withTransaction } from '../db.js';
import { pgCode } from '../lib/common.js';
import { storeError } from '../records/store.js';
import { fileKey, thumbKey } from '../tenant/names.js';
import type { FilesLog } from './meta.js';
import type { FileStore } from './store.js';

export const SWEEP_EVERY_MS = 600_000;       // ten minutes

/** How many queue rows one transaction takes, holds while their bytes are deleted, and removes. */
const BATCH = 200;

export interface SweepResult { expired: number; removed: number; failed: number }

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * One pass: pending files past their time leave core.files; then every due row of the queue has its blobs deleted and is
 * removed.
 *
 * The expiry is one statement asking for `record_id is null`, as a save's attach does: whichever locks a file's row second
 * sees the other's commit, so a file is never both attached and expired.
 *
 * Queue rows are taken a batch at a time, `for update skip locked`, and removed in the transaction that holds them, and
 * only once their bytes are gone. So an upload recording its file either finds its claim (the sweep has not taken it)
 * or finds it gone (the sweep removed it, bytes and all) and is refused; a cleanup that reads its claim `for update`
 * waits for the batch. A row whose bytes could not be deleted stays, released when its batch ends, and is not taken again
 * in this pass. Only rows due when the pass began are taken, so a pass ends however fast new rows arrive.
 *
 * Nothing here is made for a request, so no account is bound: each key is built from the queue row's own account, which
 * may no longer exist. A database error ends the pass (logged); the next pass carries on from the queue.
 */
export async function sweepOnce(pool: Pool, files: FileStore, log: FilesLog): Promise<SweepResult> {
  const result: SweepResult = { expired: 0, removed: 0, failed: 0 };
  try {
    // The pass's start comes back as Postgres's own text: a Date would drop the microseconds, and the rows this
    // statement queued (due at that very time) would then not count as due.
    const { rows: [expiry] } = await pool.query<{ expired: number; began: string }>(
      `with gone as (delete from core.files where record_id is null and created_at < now() - make_interval(hours => $1::int) returning 1)
       select (select count(*) from gone)::int as expired, now()::text as began`, [FILE_LIMITS.pendingHours],
    );
    result.expired = expiry!.expired;
    const failed: string[] = [];
    for (let taken = BATCH; taken === BATCH;) {
      taken = await withTransaction(pool, async (c) => {
        const { rows } = await c.query<{ file_id: string; account_id: string }>(
          `select file_id, account_id from core.file_removals
           where not_before <= $1::timestamptz and file_id <> all($2::uuid[])
           order by not_before, file_id limit ${BATCH}
           for update skip locked`, [expiry!.began, failed],
        );
        const gone: string[] = [];
        for (const row of rows) {
          let problem: unknown = null;
          for (const key of [fileKey(row.account_id, row.file_id), thumbKey(row.account_id, row.file_id)]) {
            try {
              await files.delete(key);
            } catch (err) {
              problem ??= err;
            }
          }
          if (problem === null) {
            gone.push(row.file_id);
          } else {
            failed.push(row.file_id);
            const code = pgCode(problem);
            log.error({ fileId: row.file_id, reason: reasonOf(problem), ...(typeof code === 'string' ? { code } : {}) },
              'file blob not removed');
          }
        }
        if (gone.length > 0) await c.query('delete from core.file_removals where file_id = any($1::uuid[])', [gone]);
        result.removed += gone.length;
        result.failed += rows.length - gone.length;
        return rows.length;
      });
    }
    return result;
  } catch (err) {
    const answer = storeError(err, log, 'file sweep');
    if (answer === err) log.warn({ pgCode: pgCode(err) ?? '', pgMessage: reasonOf(err) }, 'file sweep failed');
    throw answer;
  }
}

/** Runs `run` now and then every `everyMs`, never two at a time, whatever a run throws. `stop` ends it and waits for a run in progress. */
export function startSweeper(run: () => Promise<unknown>, everyMs = SWEEP_EVERY_MS): { stop(): Promise<void> } {
  let running: Promise<void> | null = null;
  let stopped = false;
  const tick = (): void => {
    if (stopped || running) return;
    const current = (async () => {
      try {
        await run();
      } catch {
        // A run reports its own failures; the next one starts on time all the same.
      }
    })();
    running = current;
    // Cleared only once it is set, even when the run threw before it began.
    void current.then(() => {
      if (running === current) running = null;
    });
  };
  const timer = setInterval(tick, everyMs);
  // A sweep is never a reason for the process to stay up.
  timer.unref();
  tick();
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}
