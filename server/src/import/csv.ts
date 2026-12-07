// A CSV file read as the export writes one and as other programs do: its bytes become text by what they are, its
// separator is found from its first lines, and its lines are given one at a time. A line or a cell is bounded while it
// is read: a cell past a spreadsheet's own length, or a cell with text past the most columns, refuses the file at once,
// and empty cells past the most columns are only counted, so a file of separators or one giant cell never becomes
// millions of cells in memory. Nothing is unguarded here: the cells are
// the file's, and `plainText` unguards when a value is read.
import { IMPORT_LIMITS, IMPORT_MESSAGES } from '@shortline/shared/import';
import { AppError } from '../errors.js';
import { type ImportCell, isBlankLine, refuse, type SheetLine } from './cells.js';

/** Bytes in UTF-16 as text; bytes that are not well-formed UTF-16 (an odd length, half of a pair) are a file that cannot be read. */
function utf16(bytes: Uint8Array, encoding: 'utf-16le' | 'utf-16be'): string {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw refuse(IMPORT_MESSAGES.unreadable);
  }
}

/**
 * A CSV file's bytes as text: UTF-8 with or without its mark (the mark dropped); UTF-16 by its mark, refused when it is
 * not well-formed; Windows-1252 when the bytes are not well-formed UTF-8.
 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return utf16(bytes, 'utf-16le');
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return utf16(bytes, 'utf-16be');
  const hasMark = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const body = hasMark ? bytes.subarray(3) : bytes;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
  } catch {
    return new TextDecoder('windows-1252').decode(body);
  }
}

const CANDIDATES = [',', ';', '\t'] as const;
/** How many lines (not empty) the separator is found from. */
const SAMPLE_LINES = 10;

/** One line of cells read from `at`, how many cells it had (empty ones at its end and past the most columns included), and where the next line starts. */
interface Read { cells: ImportCell[]; width: number; next: number }

/**
 * Reads one line from `at`: cells split by `sep`; a cell that starts with `"` runs to its closing `"`, with `""` read
 * as one quote, and may hold separators and line breaks; what follows its closing quote, up to the next separator or
 * line end, is added to it as it is; a `"` anywhere else is an ordinary character. The line ends at CRLF, LF, CR or the
 * end of the text. An empty cell is null, and the empty cells at the end of a line are left off. A cell of nothing or
 * white space past `IMPORT_LIMITS.maxColumns` is counted and not kept; a cell with text there refuses the file.
 */
function readLine(text: string, at: number, sep: string, ends: RegExp): Read {
  const cells: ImportCell[] = [];
  let width = 0;
  let filled = 0;   // cells up to and including the last that is not empty
  let pos = at;
  for (;;) {
    let cell = '';
    let found: string | undefined;
    let stop: number;
    if (text[pos] === sep) {
      // An empty cell, found without a search: a long run of separators is one quick scan.
      stop = pos;
      found = sep;
    } else {
      if (text[pos] === '"') {
        pos += 1;
        for (;;) {
          const quote = text.indexOf('"', pos);
          if (quote < 0) throw refuse(IMPORT_MESSAGES.unreadable);   // a quoted cell never closed
          if (cell.length + (quote - pos) > IMPORT_LIMITS.maxCellChars) throw refuse(IMPORT_MESSAGES.unreadable);
          cell += text.slice(pos, quote);
          if (text[quote + 1] === '"') {
            cell += '"';
            pos = quote + 2;
          } else {
            pos = quote + 1;
            break;
          }
        }
      }
      ends.lastIndex = pos;
      const end = ends.exec(text);
      stop = end === null ? text.length : end.index;
      found = end?.[0];
      if (cell.length + (stop - pos) > IMPORT_LIMITS.maxCellChars) throw refuse(IMPORT_MESSAGES.unreadable);
      cell += text.slice(pos, stop);
    }
    if (width >= IMPORT_LIMITS.maxColumns) {
      // Past the most columns a cell of nothing or of white space only is counted and not kept.
      if (cell.trim() !== '') throw refuse(IMPORT_MESSAGES.tooManyColumns);
    } else if (cell !== '') {
      while (cells.length < width) cells.push(null);
      cells.push({ t: 'text', v: cell });
      filled = cells.length;
    }
    width += 1;
    if (found === sep) {
      pos = stop + 1;
      continue;
    }
    cells.length = filled;
    const next = found === undefined ? text.length : stop + (found === '\r' && text[stop + 1] === '\n' ? 2 : 1);
    return { cells, width, next };
  }
}

/** What ends a cell: the separator (any character a `sep=` line may name, written by its code) or a line break. */
const cellEnds = (sep: string): RegExp => new RegExp(`[\\u${sep.charCodeAt(0).toString(16).padStart(4, '0')}\\r\\n]`, 'g');

/**
 * The separator the first lines (not empty) use: for each of comma, semicolon and tab, the most frequent number of
 * cells among the first ten lines; a separator qualifies when that number is more than one and more than half of those
 * lines have it. The one that does so on the most lines wins, the comma before the others among equals, then the
 * semicolon; the comma when none qualifies. A line that cannot be read with a separator ends that separator's count.
 */
function findSeparator(text: string, at: number): string {
  let best: { sep: string; lines: number } | null = null;
  for (const sep of CANDIDATES) {
    const counts: number[] = [];
    const ends = cellEnds(sep);
    let pos = at;
    try {
      while (pos < text.length && counts.length < SAMPLE_LINES) {
        const line = readLine(text, pos, sep, ends);
        pos = line.next;
        if (!isBlankLine(line.cells)) counts.push(line.width);
      }
    } catch (err) {
      // A line this separator cannot read (too many cells, one too long, a quote never closed) is not counted.
      if (!(err instanceof AppError)) throw err;
    }
    const often = new Map<number, number>();
    for (const n of counts) often.set(n, (often.get(n) ?? 0) + 1);
    let mode = 0;
    let lines = 0;
    for (const [n, times] of often) if (times > lines) [mode, lines] = [n, times];
    if (mode > 1 && lines * 2 > counts.length && (best === null || lines > best.lines)) best = { sep, lines };
  }
  return best?.sep ?? ',';
}

/** A first line `sep=<character>` (as a spreadsheet writes it): the separator and where the sheet starts, or null. */
function sepLine(text: string, at: number): { sep: string; next: number } | null {
  const m = /^sep=([^"\r\n])(\r\n|\r|\n|$)/.exec(text.slice(at, at + 8));
  return m?.[1] === undefined ? null : { sep: m[1], next: at + m[0].length };
}

/** Where a CSV text's sheet starts and the separator its cells are split by: the one a `sep=` line names, else the one its first lines use. */
function layout(text: string): { sep: string; start: number } {
  const at = text.startsWith('\uFEFF') ? 1 : 0;
  const named = sepLine(text, at);
  return named ? { sep: named.sep, start: named.next } : { sep: findSeparator(text, at), start: at };
}

/**
 * The separator a CSV text's cells are split by, as `readCsv` finds it. A caller reading the file's numbers passes
 * `commaGroups: false` when it is a semicolon: there a comma is a decimal comma.
 */
export const csvSeparator = (text: string): string => layout(text).sep;

/** The lines of a CSV text, each numbered from 1 as a spreadsheet numbers them; a line with nothing in it is not given, and keeps its number. */
export function* readCsv(text: string): Generator<SheetLine> {
  const { sep, start } = layout(text);
  let pos = start;
  const ends = cellEnds(sep);
  let line = 0;
  while (pos < text.length) {
    line += 1;
    const read = readLine(text, pos, sep, ends);
    pos = read.next;
    if (!isBlankLine(read.cells)) yield { line, cells: read.cells };
  }
}
