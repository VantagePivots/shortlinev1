// The one place bytes are ever deleted. A file's row leaves core.files first (a save, a record, field, table, app or
// account delete, or the expiry below), and the trigger queues its bytes in the same transaction; the sweep removes them
// only once that commit is in the queue. An upload's claim is on the same queue, due long after any upload has ended.
// An import's rows past their time are deleted here too; their files are on the queue already, by their claims, which
// fall due as the rows go.
import { FILE_LIMITS } from '@shortline/shared/files';
import { IMPORT_LIMITS } from '@shortline/shared/import';
import type { Pool } from 'pg';
import { withTransaction } from '../db.js';
import { pgCode } from '../lib/common.js';
import { importLock } from '../import/service.js';
import { storeError } from '../records/store.js';
import { type FilesLog, reasonOf, removeBlobs, reportBlobNotRemoved } from './meta.js';
import type { FileStore } from './store.js';

export const SWEEP_EVERY_MS = 600_000;       // ten minutes

/** How many queue rows one transaction takes, holds while their bytes are deleted, and removes. */
const BATCH = 200;

export interface SweepResult { expired: number; removed: number; failed: number }

/** Where a pass has got to in the queue: the last row it looked at, in the order it walks. */
interface Cursor { notBefore: string; fileId: string }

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
 * waits for the batch. A row whose bytes could not be deleted stays, released when its batch ends. The pass walks the queue
 * in `(not_before, file_id)` order, each batch starting after the last row the one before looked at, so no row is looked
 * at twice in a pass and a pass over many failing rows costs no more than one over rows that go. Only rows due when the
 * pass began are taken, so a pass ends however fast new rows arrive. With `signal`, the pass stops before the next batch
 * once it is aborted; every batch commits on its own, so nothing is lost.
 *
 * Last, unless the pass was stopped, imports no longer kept are deleted. One still marked as being added is deleted only
 * when its run's lock can be taken, which means the run is gone; one whose run is at work is left for a later pass, and
 * not waited for. Their files go by their claims, made due as the rows are deleted (a problem file's would otherwise
 * fall due a day after its check), so the next pass removes their bytes.
 *
 * Nothing here is made for a request, so no account is bound: each key is built from the queue row's own account, which
 * may no longer exist. A database error ends the pass (logged); the next pass carries on from the queue.
 */
export async function sweepOnce(
  pool: Pool, files: FileStore, log: FilesLog, opts: { signal?: AbortSignal } = {},
): Promise<SweepResult> {
  const result: SweepResult = { expired: 0, removed: 0, failed: 0 };
  try {
    // The pass's start comes back as Postgres's own text: a Date would drop the microseconds, and the rows this
    // statement queued (due at that very time) would then not count as due.
    const { rows: [expiry] } = await pool.query<{ expired: number; began: string }>(
      `with gone as (delete from core.files where record_id is null and created_at < now() - make_interval(hours => $1::int) returning 1)
       select (select count(*) from gone)::int as expired, now()::text as began`, [FILE_LIMITS.pendingHours],
    );
    result.expired = expiry!.expired;
    // Before the first row of the queue: every due row comes after it.
    let after: Cursor = { notBefore: '-infinity', fileId: '00000000-0000-0000-0000-000000000000' };
    for (let taken = BATCH; taken === BATCH && !opts.signal?.aborted;) {
      taken = await withTransaction(pool, async (c) => {
        // The index on (not_before, file_id) starts each batch's scan just after the cursor. The due time comes back as
        // text under another name, so it keeps its microseconds and the order by still sorts the column itself.
        const { rows } = await c.query<{ file_id: string; account_id: string; at: string }>(
          `select file_id, account_id, not_before::text as at from core.file_removals
           where (not_before, file_id) > ($2::timestamptz, $3::uuid) and not_before <= $1::timestamptz
           order by not_before, file_id limit ${BATCH}
           for update skip locked`, [expiry!.began, after.notBefore, after.fileId],
        );
        const gone: string[] = [];
        for (const row of rows) {
          const failed = await removeBlobs(files, row.account_id, row.file_id);
          if (failed === null) gone.push(row.file_id);
          else reportBlobNotRemoved(log, row.file_id, failed);
        }
        if (gone.length > 0) await c.query('delete from core.file_removals where file_id = any($1::uuid[])', [gone]);
        const last = rows[rows.length - 1];
        if (last) after = { notBefore: last.at, fileId: last.file_id };
        result.removed += gone.length;
        result.failed += rows.length - gone.length;
        return rows.length;
      });
    }
    if (!opts.signal?.aborted) {
      // The lock is the one a run holds (`importLock`), keyed on the text before the id and the id. In the same statement
      // the claims of the deleted imports' files (their own and their problem file) fall due now, so the next pass
      // removes their bytes: a problem file's claim would otherwise fall due only a day after its check.
      await pool.query(
        `with gone as (
           delete from core.imports i where i.created_at < now() - make_interval(hours => $1::int)
           and (i.state <> 'importing' or pg_try_advisory_xact_lock(hashtextextended($2 || i.id::text, 0)))
           returning i.id, i.account_id, i.problems_file_id)
         update core.file_removals r set not_before = least(r.not_before, now())
         from gone where r.account_id = gone.account_id and (r.file_id = gone.id or r.file_id = gone.problems_file_id)`,
        [IMPORT_LIMITS.keptHours, importLock('')],
      );
    }
    return result;
  } catch (err) {
    const answer = storeError(err, log, 'file sweep');
    if (answer === err) log.warn({ pgCode: pgCode(err) ?? '', pgMessage: reasonOf(err) }, 'file sweep failed');
    throw answer;
  }
}

/**
 * Runs `run` now and then every `everyMs`, never two at a time, whatever a run throws. `stop` ends it: it aborts the
 * signal each run is given and waits for a run in progress.
 */
export function startSweeper(run: (signal: AbortSignal) => Promise<unknown>, everyMs = SWEEP_EVERY_MS): { stop(): Promise<void> } {
  const stopping = new AbortController();
  let running: Promise<void> | null = null;
  const tick = (): void => {
    if (stopping.signal.aborted || running) return;
    const current = (async () => {
      try {
        await run(stopping.signal);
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
      stopping.abort();
      clearInterval(timer);
      await running;
    },
  };
}
