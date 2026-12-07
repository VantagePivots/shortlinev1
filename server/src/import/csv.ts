// A CSV file read as the export writes one and as other programs do: its bytes become text by what they are, its
// separator is found from its first lines, and its lines are given one at a time. A line or a cell is bounded while it
// is read: a cell past a spreadsheet's own length, or a line past the most columns, refuses the file at once, so a file
// of separators or one giant cell never becomes millions of cells in memory. Nothing is unguarded here: the cells are
// the file's, and `plainText` unguards when a value is read.
import { IMPORT_LIMITS, IMPORT_MESSAGES } from '@shortline/shared/import';
import { AppError } from '../errors.js';
import { type ImportCell, isBlankLine, refuse, type SheetLine } from './cells.js';

/** A CSV file's bytes as text: UTF-8 with or without its mark (the mark dropped); UTF-16 by its mark; Windows-1252 when the bytes are not well-formed UTF-8. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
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

/** One line of cells read from `at`, and where the next line starts. */
interface Read { cells: ImportCell[]; next: number }

/**
 * Reads one line from `at`: cells split by `sep`; a cell that starts with `"` runs to its closing `"`, with `""` read
 * as one quote, and may hold separators and line breaks; what follows its closing quote, up to the next separator or
 * line end, is added to it as it is; a `"` anywhere else is an ordinary character. The line ends at CRLF, LF, CR or the
 * end of the text. An empty cell is null.
 */
function readLine(text: string, at: number, sep: string, ends: RegExp): Read {
  const cells: ImportCell[] = [];
  let pos = at;
  for (;;) {
    let cell = '';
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
    const stop = end === null ? text.length : end.index;
    if (cell.length + (stop - pos) > IMPORT_LIMITS.maxCellChars) throw refuse(IMPORT_MESSAGES.unreadable);
    cell += text.slice(pos, stop);
    if (cells.length >= IMPORT_LIMITS.maxColumns) throw refuse(IMPORT_MESSAGES.tooManyColumns);
    cells.push(cell === '' ? null : { t: 'text', v: cell });
    if (end === null) return { cells, next: text.length };
    const found = end[0];
    if (found === sep) {
      pos = stop + 1;
      continue;
    }
    return { cells, next: stop + (found === '\r' && text[stop + 1] === '\n' ? 2 : 1) };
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
        if (!isBlankLine(line.cells)) counts.push(line.cells.length);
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

/** The lines of a CSV text, each numbered from 1 as a spreadsheet numbers them; a line with nothing in it is not given, and keeps its number. */
export function* readCsv(text: string): Generator<SheetLine> {
  let pos = text.startsWith('\uFEFF') ? 1 : 0;
  const named = sepLine(text, pos);
  const sep = named?.sep ?? findSeparator(text, pos);
  if (named) pos = named.next;
  const ends = cellEnds(sep);
  let line = 0;
  while (pos < text.length) {
    line += 1;
    const read = readLine(text, pos, sep, ends);
    pos = read.next;
    if (!isBlankLine(read.cells)) yield { line, cells: read.cells };
  }
}
