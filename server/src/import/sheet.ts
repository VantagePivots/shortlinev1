// A file to import, opened the same way whatever it is: the names of its sheets (none for a CSV file) and the lines of
// the one chosen. A stored file is read back whole into memory first; it is at most the import's file limit.
import type { Readable } from 'node:stream';
import { IMPORT_LIMITS, IMPORT_MESSAGES, type ImportFormat } from '@shortline/shared/import';
import { AppError } from '../errors.js';
import { FileMissing, type FileStore } from '../files/store.js';
import { refuse, type SheetLine } from './cells.js';
import { decodeText, readCsv } from './csv.js';
import { openWorkbook } from './xlsx.js';

export interface OpenSheet { sheets: string[]; lines(sheet: number): AsyncGenerator<SheetLine> }

/** A file's bytes opened as what `format` says: a CSV file has no sheets (`[]`) and `lines(0)` is its lines. */
export async function openBytes(bytes: Buffer, format: ImportFormat): Promise<OpenSheet> {
  if (format === 'xlsx') return openWorkbook(bytes);
  const text = decodeText(bytes);
  return {
    sheets: [],
    async *lines(sheet: number): AsyncGenerator<SheetLine> {
      if (sheet !== 0) throw refuse(IMPORT_MESSAGES.sheet);
      yield* readCsv(text);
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

/** A stored import file, read whole into memory (it is at most `IMPORT_LIMITS.maxFileBytes`) and opened; a file that is not there is `not_found` with `IMPORT_MESSAGES.gone`. */
export async function openSheet(files: FileStore, key: string, format: ImportFormat): Promise<OpenSheet> {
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
  return openBytes(await whole(file.stream, IMPORT_LIMITS.maxFileBytes), format);
}
