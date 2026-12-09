import type { AttachmentValue, FileCounts } from '@shortline/shared';
import { FILE_LIMITS, STORAGE_FULL, STORE_UNAVAILABLE } from '@shortline/shared/files';
import type { Pool } from 'pg';
import { withTransaction } from '../db.js';
import { AppError } from '../errors.js';
import { isForeignKeyViolation, isUuid, notFound, pgCode } from '../lib/common.js';
import { storeError, type StoreLog } from '../records/store.js';
import type { Queryable } from '../schema/load.js';
import { fileKey, thumbKey } from '../tenant/names.js';
import type { FileStore } from './store.js';

/**
 * Where the file code reports: database errors it answers plainly (as the record store does), and blobs it could not
 * remove or store (with the system's error code when there is one).
 */
export interface FilesLog extends StoreLog {
  /** A database error, or, with the file id, a cleanup step that failed and was left to the sweep. */
  warn(details: { pgCode: string; pgMessage: string; fileId?: string }, message: string): void;
  error(details: { fileId: string; reason: string; code?: string }, message: string): void;
}

/**
 * An upload's claim was gone when its file was to be recorded: the sweep took it (and the bytes stored by then), so
 * nothing was recorded. Answered as the store being unavailable; sending the file again goes through.
 */
export class ClaimGone extends AppError {
  constructor() {
    super('busy', STORE_UNAVAILABLE);
    this.name = 'ClaimGone';
  }
}

export interface NewFile {
  id: string; accountId: string; tableId: string; fieldId: string; uploadedBy: string;
  name: string; contentType: string; size: number; sha256: string; hasThumb: boolean;
}

/** How many files are attached to the table's records, in all and by field: one statement, bound by account and table. Pending files are not counted. */
export async function fileCounts(q: Queryable, accountId: string, tableId: string): Promise<FileCounts> {
  const { rows } = await q.query<{ field_id: string; n: number }>(
    `select field_id, count(*)::int as n from core.files
     where account_id = $1 and table_id = $2 and record_id is not null group by field_id`, [accountId, tableId],
  );
  const byField: Record<string, number> = {};
  let total = 0;
  for (const r of rows) {
    byField[r.field_id] = r.n;
    total += r.n;
  }
  return { total, byField };
}

/**
 * The table of a file of this account; null for an id that is not a uuid, names nothing, or is another account's. One
 * statement, bound by the account, so another account's file is never looked at further. Errors are the caller's.
 */
export async function tableIdOfFile(pool: Pool, accountId: string, fileId: string): Promise<string | null> {
  if (!isUuid(fileId)) return null;
  const { rows } = await pool.query<{ table_id: string }>(
    'select table_id from core.files where id = $1 and account_id = $2', [fileId, accountId],
  );
  return rows[0]?.table_id ?? null;
}

/**
 * How long before its due time a claim stops being recordable. The sweep only touches a claim once it is due, and a
 * sweep that removed the bytes but failed to commit leaves the claim back as it was, bytes gone; so recording only a
 * claim at least this far from due means no claim the sweep could have touched is ever recorded. Far above the
 * statement timeout and the time any upload transaction takes; far below FILE_LIMITS.pendingHours.
 */
const CLAIM_MARGIN_MINUTES = 60;

/** How many bytes the account's files hold, attached and pending together. */
export async function accountFileBytes(q: Queryable, accountId: string): Promise<number> {
  const { rows } = await q.query<{ bytes: string }>(
    'select coalesce(sum(size_bytes), 0)::bigint as bytes from core.files where account_id = $1', [accountId],
  );
  return Number(rows[0]!.bytes);
}

/**
 * Commits the claim for an upload's file id, before any of its bytes are stored: a removal that falls due once the
 * file has had its time to be recorded. Recording the file drops the claim; a crash before that leaves the claim for
 * the sweep to act on, which removes whatever bytes were stored.
 */
export async function claimUpload(pool: Pool, accountId: string, fileId: string, log: FilesLog): Promise<void> {
  try {
    await pool.query(
      `insert into core.file_removals (file_id, account_id, not_before)
       values ($1, $2, now() + make_interval(hours => $3::int))`, [fileId, accountId, FILE_LIMITS.pendingHours],
    );
  } catch (err) {
    throw storeError(err, log, 'files');
  }
}

/**
 * Records an uploaded file as pending (on no record yet) and drops its claim, in one transaction, within the account's
 * quota. The account's row is locked first, so uploads finishing together are counted one after another; the lock is
 * `for no key update`, which does not hold up statements that only reference the account. After it, this takes only
 * what its insert's foreign keys take, and then deletes its claim. The field must be an attachment field of the table, in
 * an app of the account. With `claimed` (an upload claimed the id first), the claim must still be there: when it is
 * gone, nothing is recorded and this is ClaimGone. A claim another transaction holds is waited for, and what that
 * transaction did with it decides.
 */
export async function addPendingFile(
  pool: Pool, file: NewFile, quotaBytes: number, log: FilesLog, opts: { claimed?: boolean; full?: string } = {},
): Promise<AttachmentValue> {
  try {
    return await withTransaction(pool, async (client) => {
      const account = await client.query('select 1 from core.accounts where id = $1 for no key update', [file.accountId]);
      if (account.rowCount === 0) throw notFound();
      if ((await accountFileBytes(client, file.accountId)) + file.size > quotaBytes) throw new AppError('invalid', opts.full ?? STORAGE_FULL);
      const added = await client.query(
        `insert into core.files (id, account_id, table_id, field_id, name, content_type, size_bytes, sha256, has_thumb, uploaded_by)
         select $1, a.account_id, t.id, f.id, $5, $6, $7, $8, $9, $10
         from core.fields f join core.tables t on t.id = f.table_id join core.apps a on a.id = t.app_id
         where f.id = $4 and f.type = 'attachment' and t.id = $3 and a.account_id = $2
           and exists (select 1 from core.users u where u.id = $10 and u.account_id = $2)`,
        [file.id, file.accountId, file.tableId, file.fieldId, file.name, file.contentType, file.size, file.sha256, file.hasThumb,
          file.uploadedBy],
      );
      if (added.rowCount === 0) throw notFound();
      const claim = opts.claimed
        ? await client.query(
          `delete from core.file_removals
           where file_id = $1 and account_id = $2 and not_before > now() + make_interval(mins => $3::int)`,
          [file.id, file.accountId, CLAIM_MARGIN_MINUTES])
        : await client.query('delete from core.file_removals where file_id = $1 and account_id = $2', [file.id, file.accountId]);
      if (opts.claimed && claim.rowCount === 0) throw new ClaimGone();
      return { id: file.id, name: file.name, size: file.size, contentType: file.contentType, hasThumb: file.hasThumb };
    });
  } catch (err) {
    // The field, the table or the person went while the file uploaded.
    if (isForeignKeyViolation(err)) throw notFound();
    throw storeError(err, log, 'files');
  }
}

/** What an error says, for a log line. */
export const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A log line's details of a file that something failed on: its id, why, and the system's error code when there is one. */
export function failureDetails(fileId: string, err: unknown): { fileId: string; reason: string; code?: string } {
  const code = pgCode(err);
  return { fileId, reason: reasonOf(err), ...(typeof code === 'string' ? { code } : {}) };
}

/**
 * Deletes a file's bytes and its preview: the only code that removes bytes. Tries both whatever happens to the first;
 * the first failure, or null when both are gone (a key that held nothing counts as gone). A rejection with no reason
 * (null or undefined) is a failure all the same, given as an `Error`.
 */
export async function removeBlobs(files: FileStore, accountId: string, fileId: string): Promise<unknown> {
  let failed: unknown = null;
  for (const key of [fileKey(accountId, fileId), thumbKey(accountId, fileId)]) {
    try {
      await files.delete(key);
    } catch (err) {
      failed ??= err ?? new Error('The store rejected a delete without an error');
    }
  }
  return failed;
}

/** Reports bytes that could not be removed: the file id, why, and the system's error code when there is one. */
export function reportBlobNotRemoved(log: FilesLog, fileId: string, err: unknown): void {
  log.error(failureDetails(fileId, err), 'file blob not removed');
}

/**
 * Puts a file's bytes on the removal queue, due now: for bytes stored under an id that has neither a row nor a claim,
 * which no sweep would otherwise find. A row already queued for the id is made due now. Never throws; a failure is logged
 * with the file id, whose bytes are then left behind.
 */
export async function queueRemoval(pool: Pool, accountId: string, fileId: string, log: FilesLog): Promise<void> {
  try {
    await pool.query(
      `insert into core.file_removals (file_id, account_id) values ($1, $2)
       on conflict (file_id) do update set not_before = now()`, [fileId, accountId],
    );
  } catch (err) {
    try {
      // One line, naming the file whose bytes are left behind; storeError's own line would only repeat it.
      log.warn({ fileId, pgCode: pgCode(err) ?? '', pgMessage: reasonOf(err) }, 'file removal not queued');
    } catch {
      // Nothing further can be reported.
    }
  }
}

/**
 * Cleans up after an upload that failed: removes the file's bytes and its preview, then its claim. Only while the
 * claim is there: the claim and the file's row are swapped in one transaction, so a missing claim means the file was
 * recorded and its bytes stay. The claim is read `for update`, so a recording whose commit is still in doubt (its
 * answer was lost) is waited for: committed, the claim is gone and nothing is removed; rolled back, the claim is there.
 * Never throws. A blob that cannot be removed makes the claim due now, for the next sweep, and is reported; whatever
 * else fails is logged, and the claim stays until it falls due.
 */
export async function abandonUpload(pool: Pool, files: FileStore, accountId: string, fileId: string, log: FilesLog): Promise<void> {
  if (!isUuid(fileId)) return;
  const left = (err: unknown): void => {
    try {
      log.warn({ fileId, pgCode: pgCode(err) ?? '', pgMessage: reasonOf(err) }, 'file cleanup left to the sweep');
    } catch {
      // Nothing further can be reported; the claim stays for the sweep.
    }
  };
  const statement = async (sql: string): Promise<number | null> => {
    try {
      return (await pool.query(sql, [fileId, accountId])).rowCount;
    } catch (err) {
      storeError(err, log, 'files');
      left(err);
      return null;
    }
  };
  try {
    if (!(await statement('select 1 from core.file_removals where file_id = $1 and account_id = $2 for update'))) return;
    const failed = await removeBlobs(files, accountId, fileId);
    if (failed !== null) {
      reportBlobNotRemoved(log, fileId, failed);
      await statement('update core.file_removals set not_before = now() where file_id = $1 and account_id = $2');
      return;
    }
    await statement('delete from core.file_removals where file_id = $1 and account_id = $2');
  } catch (err) {
    left(err);
  }
}
