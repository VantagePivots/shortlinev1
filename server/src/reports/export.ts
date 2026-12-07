// A saved report as a file: every record of a list, or the table of a summary, written as CSV or as an Excel workbook.
// The whole file is made in a folder of its own, under the export folder, before any of it is sent, so every failure
// (a report that no longer fits its table, too many records, a summary cut short, a statement cut off, a full disk) is
// answered plainly and a file that is sent is whole. The folder is removed on every path: by the caller once the file
// is sent, and here before any failure is passed on.
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import type { ExportFormat, ValueKind } from '@shortline/shared';
import { cleanFileName, fileKind } from '@shortline/shared/files';
import { fieldValueKind } from '@shortline/shared/filter';
import { todayIn } from '@shortline/shared/forms';
import { REPORT_MESSAGES } from '@shortline/shared/reports';
import type { AccessContext } from '../access/authorize.js';
import { accountTimeZone } from '../accounts/timeZone.js';
import type { Pool } from '../db.js';
import { AppError } from '../errors.js';
import { writeCsv } from '../export/csv.js';
import { listLines, summaryLines, type ExportCell } from '../export/rows.js';
import { writeXlsx } from '../export/xlsx.js';
import type { RecordStore, StoreLog } from '../records/store.js';
import { plainlyReports, scopeOf, storedReport } from './service.js';

/** A report's file, made whole: where it is, the name it is sent under, its size and type, and how to remove it. */
export interface ExportFile { path: string; name: string; size: number; contentType: string; remove(): Promise<void> }

export const EXPORT_FORMATS: readonly ExportFormat[] = ['csv', 'xlsx'];

const CONTENT_TYPES: Record<ExportFormat, string> = { csv: fileKind('csv').contentType, xlsx: fileKind('xlsx').contentType };
const WRITERS: Record<ExportFormat, typeof writeCsv> = { csv: writeCsv, xlsx: writeXlsx };

/** The start of the name of every folder an export is made in, so one left by a server that stopped can be found. */
const FOLDER_PREFIX = 'shortline-export-';

/**
 * A file's name: the report's name with each character a file system refuses (`\ / : * ? " < > |`) made a space and
 * runs of white space made one, cleaned as an attached file's name is (`Report` when nothing is left), then a space,
 * the day and the format's extension.
 */
export function exportFileName(reportName: string, day: string, format: ExportFormat): string {
  const plain = reportName.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ');
  return `${cleanFileName(plain, 'Report')} ${day}.${format}`;
}

/** Removes every folder an export left in `dir` (its name starts `shortline-export-`); nothing else, and nothing for a `dir` that is not there. */
export async function clearExports(dir: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    if ((err as { code?: unknown }).code === 'ENOENT') return;
    throw err;
  }
  await Promise.all(names.filter((n) => n.startsWith(FOLDER_PREFIX)).map((n) => rm(join(dir, n), { recursive: true, force: true })));
}

/**
 * Writes `rows` to a new file at `path` in the format's writer and waits until it is on disk. The stream's `error` is
 * listened for from the moment it is opened; a write that fails rejects with the stream's error, and the stream is
 * closed before this settles either way.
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
    out.destroy();
    await finished(out).catch(() => undefined);
    throw failure ?? err;
  }
}

/** Whether an error is the file system's (it names the call that failed): the folder could not be made, the disk is full. */
const isFileSystemError = (err: unknown): err is { code?: unknown; syscall: string } =>
  typeof err === 'object' && err !== null && typeof (err as { syscall?: unknown }).syscall === 'string';

/** A file system failure as the export answers it: `busy`, logged with its code only. Anything else as it is. */
function answered(err: unknown, log: StoreLog): unknown {
  if (!isFileSystemError(err)) return err;
  log.warn({ pgCode: '', pgMessage: String(err.code ?? '') }, 'reports export answered busy');
  return new AppError('busy', REPORT_MESSAGES.exportUnmade);
}

/**
 * Makes a saved report's file. The report is found and judged as a run is (`storedReport`: another app's report is not
 * found, a reader without `view` is forbidden), and the day in its name is today in the account's time zone. A list is
 * written as its records are read, inside the record store's one read of them (`reportRecords`); a summary is run
 * (`summarise`) and refused when it was cut short, then written from its groups with each grouping's kind worked out as
 * the store works it out. The file is `report.<format>` in a folder of its own made in `opts.dir`.
 */
export async function exportReport(
  pool: Pool, store: RecordStore, ctx: AccessContext, reportId: string, format: ExportFormat, opts: { dir: string; now?: () => Date },
): Promise<ExportFile> {
  const now = opts.now ?? (() => new Date());
  return plainlyReports(store.log, 'read', async () => {
    const { name, body, table } = await storedReport(pool, ctx, reportId);
    const day = todayIn(await accountTimeZone(pool, ctx.accountId), now());
    let folder: string | null = null;
    try {
      await mkdir(opts.dir, { recursive: true });
      folder = await mkdtemp(join(opts.dir, FOLDER_PREFIX));
      const path = join(folder, `report.${format}`);
      if (body.kind === 'list') {
        await store.reportRecords(ctx, table, body, async (records) => {
          const { header, rows } = listLines(records);
          await writeFile(path, format, header, rows);
        });
      } else {
        const result = await store.summarise(ctx, table, body);
        if (result.truncated) throw new AppError('invalid', REPORT_MESSAGES.exportTruncated);
        const scope = { fields: table.fields, tables: await scopeOf(pool, table) };
        const kinds = body.groups.map((g): ValueKind | null => {
          const field = table.fields.find((f) => f.id === g.fieldId);
          return field ? fieldValueKind(field, scope) : null;
        });
        const { header, rows } = summaryLines(body, table, kinds, result);
        await writeFile(path, format, header, rows);
      }
      const { size } = await stat(path);
      const made = folder;
      return {
        path, name: exportFileName(name, day, format), size, contentType: CONTENT_TYPES[format],
        remove: () => rm(made, { recursive: true, force: true }),
      };
    } catch (err) {
      if (folder !== null) await rm(folder, { recursive: true, force: true }).catch(() => undefined);
      throw answered(err, store.log);
    }
  });
}
