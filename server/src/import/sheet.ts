// A file to import, opened the same way whatever it is: the names of its sheets (none for a CSV file), what a CSV
// file's values are separated by, and the lines of the sheet chosen. A stored file is read back whole into memory
// first; it is at most the import's file limit.
import type { Readable } from 'node:stream';
import { CSV_SEPARATORS, type CsvSeparator, IMPORT_LIMITS, IMPORT_MESSAGES, type ImportFormat } from '@shortline/shared/import';
import { AppError } from '../errors.js';
import { FileMissing, type FileStore } from '../files/store.js';
import { type ReadPace, refuse, type SheetLine, UNTIMED } from './cells.js';
import { decodeText, openCsv } from './csv.js';
import { openWorkbook, type ReaderFault } from './xlsx.js';

/**
 * `separator`: what a CSV file's values are separated by, when it is one of `CSV_SEPARATORS`; null for a workbook, and
 * for a file whose `sep=` line names another character. Whoever reads the file's numbers passes
 * `commaGroups: separator !== ';'`.
 */
export interface OpenSheet { sheets: string[]; separator: CsvSeparator | null; lines(sheet: number): AsyncGenerator<SheetLine> }

const isSeparator = (sep: string): sep is CsvSeparator => (CSV_SEPARATORS as readonly string[]).includes(sep);

/**
 * A file's bytes opened as what `format` says: a CSV file has no sheets (`[]`) and `lines(0)` is its lines, split by
 * `separator` when it is given, else by the one the file says or uses. `separator` is not read for a workbook. Either
 * way the lines give other requests a turn as they are read: a workbook's between the pieces of its sheet as they
 * inflate, a CSV file's after each slice of lines (`CSV_SLICE_LINES`, `CSV_SLICE_CHARS`). `fault` is told an error of
 * the workbook reader's own before the file is answered as one that cannot be read. `pace` is how the readers wait on
 * anything but their own work (`ReadPace`).
 */
export async function openBytes(bytes: Buffer, format: ImportFormat, separator?: CsvSeparator, fault?: ReaderFault, pace?: ReadPace): Promise<OpenSheet> {
  if (format === 'xlsx') return openWorkbook(bytes, IMPORT_LIMITS, fault, pace);
  const csv = openCsv(decodeText(bytes), separator);
  return {
    sheets: [],
    separator: isSeparator(csv.separator) ? csv.separator : null,
    async *lines(sheet: number): AsyncGenerator<SheetLine> {
      if (sheet !== 0) throw refuse(IMPORT_MESSAGES.sheet);
      yield* csv.linesGivingWay(pace);
    },
  };
}

/** A stream's bytes whole, refused as a file that cannot be read when there are more than `most`. */
async function whole(stream: Readable, most: number): Promise<Buffer> {
  const pieces: Buffer[] = [];
  let size = 0;
  try {
    for await (const piece of stream as AsyncIterable<Buffer>) {
      size += piece.length;
      if (size > most) throw refuse(IMPORT_MESSAGES.unreadable);
      pieces.push(piece);
    }
  } finally {
    stream.destroy();
  }
  return Buffer.concat(pieces, size);
}

/** A stored file's bytes, whole; one that is not there is `not_found` with `IMPORT_MESSAGES.gone`. */
async function stored(files: FileStore, key: string): Promise<Buffer> {
  let file;
  try {
    file = await files.get(key);
  } catch (err) {
    if (err instanceof FileMissing) throw new AppError('not_found', IMPORT_MESSAGES.gone);
    throw err;
  }
  if (file.size > IMPORT_LIMITS.maxFileBytes) {
    file.stream.destroy();
    throw refuse(IMPORT_MESSAGES.unreadable);
  }
  return whole(file.stream, IMPORT_LIMITS.maxFileBytes);
}

/**
 * A stored import file, read whole into memory (it is at most `IMPORT_LIMITS.maxFileBytes`), fetched through `pace`,
 * and opened as `openBytes` opens it; a file that is not there is `not_found` with `IMPORT_MESSAGES.gone`.
 */
export async function openSheet(
  files: FileStore, key: string, format: ImportFormat, separator?: CsvSeparator, fault?: ReaderFault, pace: ReadPace = UNTIMED,
): Promise<OpenSheet> {
  const bytes = await pace.away(() => stored(files, key));
  return openBytes(bytes, format, separator, fault, pace);
}
