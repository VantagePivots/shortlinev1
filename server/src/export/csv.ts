// A report's lines as a CSV file: UTF-8 with a byte-order mark (so a spreadsheet reads its accents), a comma between
// cells and CRLF after every line. Text a spreadsheet would run as a formula is written with an apostrophe before it.
import type { Writable } from 'node:stream';
import type { ExportCell } from './rows.js';
import { Sink } from './sink.js';

const BYTE_ORDER_MARK = '﻿';
/** Lines are written a chunk at a time: at most this many, or once the chunk is this long. */
const CHUNK_LINES = 100;
const CHUNK_LENGTH = 65_536;

/** Text a spreadsheet must show and never run: an apostrophe is put before text whose first character is `=`, `+`, `-`, `@`, a tab or a carriage return. */
export function guarded(text: string): string {
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

/** The reverse of `guarded`: text that starts with an apostrophe and then a character `guarded` guards is that text without the apostrophe. */
export function unguarded(text: string): string {
  return /^'[=+\-@\t\r]/.test(text) ? text.slice(1) : text;
}

/**
 * A cell as CSV: nothing for `empty`; text guarded, then quoted with its quotes doubled when it holds a comma, a quote
 * or a line break; a number too long for a spreadsheet as its digits after an apostrophe, so it stays text; a number
 * or a day as its text.
 */
export function csvCell(cell: ExportCell): string {
  switch (cell.t) {
    case 'empty': return '';
    case 'text': {
      const text = guarded(cell.v);
      return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    }
    case 'digits': return `'${cell.v}`;
    default: return cell.v;
  }
}

const line = (cells: readonly ExportCell[]): string => `${cells.map(csvCell).join(',')}\r\n`;

/** Writes the header and each line of `rows` to `out` as they come, then ends `out` and waits until it has finished. */
export async function writeCsv(header: string[], rows: AsyncIterable<ExportCell[]> | Iterable<ExportCell[]>, out: Writable): Promise<void> {
  const sink = new Sink(out);
  await sink.write(BYTE_ORDER_MARK + line(header.map((v): ExportCell => ({ t: 'text', v }))));
  let chunk = '';
  let lines = 0;
  for await (const row of rows) {
    chunk += line(row);
    lines += 1;
    if (lines >= CHUNK_LINES || chunk.length >= CHUNK_LENGTH) {
      await sink.write(chunk);
      chunk = '';
      lines = 0;
    }
  }
  if (chunk !== '') await sink.write(chunk);
  await sink.end();
}
