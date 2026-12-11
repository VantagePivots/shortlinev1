// A saved report as a file: every record of a list, or the table of a summary, written as CSV or as an Excel workbook.
// The whole file is made in a folder of its own, under the export folder, before any of it is sent, so every failure
// (a report that no longer fits its table, too many records, a summary cut short, a statement cut off, a full disk) is
// answered plainly and a file that is sent is whole. The folder is removed on every path: by the caller once the file
// is sent, and here before any failure is passed on.
import { createWriteStream, promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import type { ExportFormat, ReportBody, TableDef, ValueKind } from '@tabulary/shared';
import { cleanFileName, fileKind } from '@tabulary/shared/files';
import { fieldValueKind } from '@tabulary/shared/filter';
import { todayIn } from '@tabulary/shared/forms';
import { REPORT_MESSAGES } from '@tabulary/shared/reports';
import type { AccessContext } from '../access/authorize.js';
import { accountTimeZone } from '../accounts/timeZone.js';
import type { Pool } from '../db.js';
import { AppError } from '../errors.js';
import { writeCsv } from '../export/csv.js';
import { listLines, summaryLines, type ExportCell } from '../export/rows.js';
import { writeXlsx } from '../export/xlsx.js';
import type { ChosenRecords, RecordStore, StoreLog } from '../records/store.js';
import type { ReportFilters } from '@tabulary/shared/report-filters';
import { pageFilters, plainlyReports, scopeOf, storedReport, tableList } from './service.js';

/** A report's file, made whole: where it is, the name it is sent under, its size and type, and how to remove it. */
export interface ExportFile { path: string; name: string; size: number; contentType: string; remove(): Promise<void> }

export const EXPORT_FORMATS: readonly ExportFormat[] = ['csv', 'xlsx'];

const CONTENT_TYPES: Record<ExportFormat, string> = { csv: fileKind('csv').contentType, xlsx: fileKind('xlsx').contentType };
const WRITERS: Record<ExportFormat, typeof writeCsv> = { csv: writeCsv, xlsx: writeXlsx };

/** The start of the name of every folder an export is made in, so one left by a server that stopped can be found. */
const FOLDER_PREFIX = 'tabulary-export-';

/**
 * A file's name: the report's name with each character a file system refuses (`\ / : * ? " < > |`) made a space and
 * runs of white space made one, cleaned as an attached file's name is (`Report` when nothing is left), then a space,
 * the day and the format's extension.
 */
export function exportFileName(reportName: string, day: string, format: ExportFormat): string {
  const plain = reportName.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ');
  return `${cleanFileName(plain, 'Report')} ${day}.${format}`;
}

/** How old a folder an export left must be before a start-up clears it: an export takes seconds, so one this old is no live one's. */
export const STALE_EXPORT_MS = 3_600_000;

/** What `clearExports` is told: how old a folder must be, the clock, and where an entry it could not clear is told of. */
export interface ClearOptions { olderThanMs?: number; now?: () => Date; log?: (code: string, name: string) => void }

/**
 * Removes the folders exports left in `dir`: those whose name starts `tabulary-export-` and that last changed more than
 * `olderThanMs` (`STALE_EXPORT_MS`) ago, so another server making a file in the same directory keeps its own. An entry
 * is judged by itself, not by what it points to, so a link of that name is removed whether or not its target is there.
 * Nothing else is touched. Each entry is cleared on its own: one that cannot be read or removed is passed to `log` with
 * its error's code and the rest go on. It never rejects: a `dir` that is not there is nothing to clear, one that cannot
 * be read is logged under its own path, and a `log` that throws is passed over.
 */
export async function clearExports(dir: string, opts: ClearOptions = {}): Promise<void> {
  const olderThanMs = opts.olderThanMs ?? STALE_EXPORT_MS;
  const now = (opts.now ?? (() => new Date()))().getTime();
  const log = (code: string, name: string): void => {
    try {
      opts.log?.(code, name);
    } catch {
      // Clearing goes on whatever the log does.
    }
  };
  const codeOf = (err: unknown): string => String((err as { code?: unknown } | null)?.code ?? 'unknown');
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch (err) {
    if (codeOf(err) !== 'ENOENT') log(codeOf(err), dir);
    return;
  }
  await Promise.all(names.filter((n) => n.startsWith(FOLDER_PREFIX)).map(async (n) => {
    const path = join(dir, n);
    try {
      const { mtimeMs } = await fs.lstat(path);
      if (now - mtimeMs <= olderThanMs) return;
      await fs.rm(path, { recursive: true, force: true });
    } catch (err) {
      log(codeOf(err), n);
    }
  }));
}

/**
 * Writes `rows` to a new file at `path` in the format's writer and waits until it is on disk. The stream's `error` is
 * listened for from the moment it is opened; a write that fails rejects with the stream's error, rows that fail reject
 * with their own, and the stream is closed before this settles either way.
 */
async function writeFile(path: string, format: ExportFormat, header: string[], rows: AsyncIterable<ExportCell[]> | Iterable<ExportCell[]>): Promise<void> {
  const out: Writable = createWriteStream(path, { flags: 'wx' });
  let failure: Error | null = null;
  out.on('error', (err: Error) => {
    failure ??= err;
  });
  try {
    await WRITERS[format](header, rows, out);
  } catch (err) {
    // What failed first: the stream, or the rows (an abandoned request among them). A write refused once the stream is
    // being destroyed here is no cause.
    const cause = failure ?? err;
    out.destroy();
    await finished(out).catch(() => undefined);
    throw cause;
  }
}

/**
 * Whether an error is the file system's (it names the call that failed): the folder could not be made, the disk is
 * full. A lost database connection names one too, and lands here as well: it answers the same `busy`, which a retry can
 * fix, and its code is in the log line.
 */
const isFileSystemError = (err: unknown): err is { code?: unknown; syscall: string } =>
  typeof err === 'object' && err !== null && typeof (err as { syscall?: unknown }).syscall === 'string';

/** A file that could not be made, written or opened, as an export answers it: `busy`, logged with its code only. */
export function exportUnmade(err: unknown, log: StoreLog): AppError {
  log.warn({ pgCode: '', pgMessage: String((err as { code?: unknown } | null)?.code ?? '') }, 'reports export answered busy');
  return new AppError('busy', REPORT_MESSAGES.exportUnmade);
}

/** A file system failure as the export answers it (`exportUnmade`); anything else as it is. */
const answered = (err: unknown, log: StoreLog): unknown => (isFileSystemError(err) ? exportUnmade(err, log) : err);

/** Removes a folder an export made, after a failure; a removal that fails is logged with its code, and the next start clears it. */
async function removeAfterFailure(folder: string, log: StoreLog): Promise<void> {
  try {
    await fs.rm(folder, { recursive: true, force: true });
  } catch (err) {
    log.warn({ pgCode: '', pgMessage: String((err as { code?: unknown } | null)?.code ?? '') }, 'reports export folder not removed');
  }
}

/**
 * The report a file is made of: found and judged as a run is (`storedReport`: another app's report, and one the caller
 * may not run, is not found; a reader without `view` is forbidden), and then refused `ROLE_MESSAGES.cantExport` when the
 * caller's role may not export the table's reports. The caller answers database errors (`plainlyReports`).
 */
export async function exportable(pool: Pool, store: RecordStore, ctx: AccessContext, reportId: string): Promise<{ name: string; body: ReportBody; table: TableDef }> {
  const found = await storedReport(pool, ctx, reportId);
  await store.decide(ctx, found.table, 'export');
  return found;
}

/** A report found and judged by `exportable`. */
export type Exportable = Awaited<ReturnType<typeof exportable>>;

/**
 * Makes a saved report's file. The report is found and judged as `exportable` says (or is `opts.found`, which the
 * caller has just had from `exportable` for this context and id), and the day in its name is today
 * in the account's time zone; `opts.filters` are the page's own filters, which narrow the file as they narrow the page.
 * `opts.chosen`: only these records (each one the caller sees) of a list, as the page's own ticked rows. A list is written as its records are read, inside the record store's one read of them
 * (`reportRecords`); a summary is run (`summarise`) and refused when it was cut short, then written from its groups
 * with each grouping's kind worked out as the store works it out. The file is `report.<format>` in a folder of its own made in `opts.dir`.
 *
 * Once `opts.signal` is aborted (its request was abandoned) the export stops at the next step it can: a list before
 * its next batch of records, a summary once it has been run; it then throws the signal's reason, its read is rolled
 * back and its folder removed as for any failure.
 */
export async function exportReport(
  pool: Pool, store: RecordStore, ctx: AccessContext, reportId: string, format: ExportFormat,
  opts: { dir: string; now?: () => Date; signal?: AbortSignal; found?: Exportable; filters?: ReportFilters; chosen?: readonly string[] },
): Promise<ExportFile> {
  return plainlyReports(store.log, 'read', async () => {
    const found = opts.found ?? await exportable(pool, store, ctx, reportId);
    if (opts.chosen !== undefined) {
      if (found.body.kind !== 'list') throw new AppError('invalid', REPORT_MESSAGES.kind);
      await store.requireInSight(ctx, found.table, opts.chosen);
    }
    return makeFile(pool, store, ctx, found, format, { ...opts, chosen: opts.chosen && { ids: opts.chosen } });
  });
}

/**
 * The chosen records of a table as a file, with the fields as given (all of them, in the table's order, when not) in the
 * order of the ids: made by the machinery a list report's file is, from a list that is not saved. The caller must be
 * allowed to export the table, and see every record named.
 */
export async function exportRecords(
  pool: Pool, store: RecordStore, ctx: AccessContext, table: TableDef, format: ExportFormat, ids: readonly string[], columns: unknown,
  opts: { dir: string; now?: () => Date; signal?: AbortSignal },
): Promise<ExportFile> {
  return plainlyReports(store.log, 'read', async () => {
    await store.decide(ctx, table, 'export');
    await store.requireInSight(ctx, table, ids);
    const body = tableList(table, columns);
    return makeFile(pool, store, ctx, { name: table.name, body, table }, format, { ...opts, chosen: { ids, inOrder: true, wide: true } });
  });
}

/** The file of a report body found and judged: see `exportReport`. */
async function makeFile(
  pool: Pool, store: RecordStore, ctx: AccessContext, found: Exportable, format: ExportFormat,
  opts: { dir: string; now?: () => Date; signal?: AbortSignal; filters?: ReportFilters; chosen?: ChosenRecords },
): Promise<ExportFile> {
  const now = opts.now ?? (() => new Date());
  const { signal } = opts;
  const { name, body, table } = found;
  const day = todayIn(await accountTimeZone(pool, ctx.accountId), now());
  // The page's own filters narrow the file as they narrow the page; a file carries no title to say so in.
  const { extra } = await pageFilters(pool, store, ctx, table, opts.filters ?? { date: null, picks: [] });
  let folder: string | null = null;
  try {
    signal?.throwIfAborted();
    await fs.mkdir(opts.dir, { recursive: true });
    folder = await fs.mkdtemp(join(opts.dir, FOLDER_PREFIX));
    const path = join(folder, `report.${format}`);
    if (body.kind === 'list') {
      await store.reportRecords(ctx, table, body, async (records) => {
        const { header, rows } = listLines(records);
        await writeFile(path, format, header, rows);
      }, { signal, extra, chosen: opts.chosen });
    } else {
      const result = await store.summarise(ctx, table, body, extra);
      signal?.throwIfAborted();
      if (result.truncated) throw new AppError('invalid', REPORT_MESSAGES.exportTruncated);
      const scope = { fields: table.fields, tables: await scopeOf(pool, table) };
      const kinds = body.groups.map((g): ValueKind | null => {
        const field = table.fields.find((f) => f.id === g.fieldId);
        return field ? fieldValueKind(field, scope) : null;
      });
      const { header, rows } = summaryLines(body, table, kinds, result);
      await writeFile(path, format, header, rows);
    }
    const { size } = await fs.stat(path);
    const made = folder;
    return {
      path, name: exportFileName(name, day, format), size, contentType: CONTENT_TYPES[format],
      remove: () => fs.rm(made, { recursive: true, force: true }),
    };
  } catch (err) {
    if (folder !== null) await removeAfterFailure(folder, store.log);
    throw answered(err, store.log);
  }
}
