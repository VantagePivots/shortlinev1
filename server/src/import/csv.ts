// A CSV file read as the export writes one and as other programs do: its bytes become text by what they are, its
// separator is found from its first lines, and its lines are given one at a time. A line or a cell is bounded while it
// is read: a cell past a spreadsheet's own length, or a cell with text past the most columns, refuses the file at once,
// and empty cells past the most columns are only counted, so a file of separators or one giant cell never becomes
// millions of cells in memory. Nothing is unguarded here: the cells are
// the file's, and `plainText` unguards when a value is read.
import { cellTooLong, type CsvSeparator, IMPORT_LIMITS, IMPORT_MESSAGES } from '@shortline/shared/import';
import { AppError } from '../errors.js';
import { unguarded } from '../export/csv.js';
import { type ImportCell, isBlankLine, type ReadPace, refuse, type SheetLine, UNTIMED } from './cells.js';

/** Bytes in UTF-16 as text; bytes that are not well-formed UTF-16 (an odd length, half of a pair) are a file that cannot be read. */
function utf16(bytes: Uint8Array, encoding: 'utf-16le' | 'utf-16be'): string {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw refuse(IMPORT_MESSAGES.unreadable);
  }
}

/** The bytes as text, by what they are (below). */
function decoded(bytes: Uint8Array): string {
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

/**
 * A CSV file's bytes as text: UTF-8 with or without its mark (the mark dropped); UTF-16 by its mark, refused when it is
 * not well-formed; Windows-1252 when the bytes are not well-formed UTF-8. Text that holds a NUL (UTF-16 can carry one)
 * is a file that cannot be read, as a workbook's `&#0;` is.
 */
export function decodeText(bytes: Uint8Array): string {
  const text = decoded(bytes);
  if (text.includes('\0')) throw refuse(IMPORT_MESSAGES.unreadable);
  return text;
}

/** A cell past `IMPORT_LIMITS.maxCellChars`, found by `readLine`; worded with its line by whoever knows the line. */
class LongCell extends AppError {
  constructor() {
    super('invalid', IMPORT_MESSAGES.unreadable);
  }
}

const CANDIDATES = [',', ';', '\t'] as const;
/** How many lines (not empty) the separator is found from. */
const SAMPLE_LINES = 10;
/** How far into the text (in characters) a line may start and still be sampled for the separator: blank lines, however many, cost no more than this. */
const SAMPLE_CHARS = 1_048_576;

/**
 * One line of cells read from `at`, how many cells it had (empty ones at its end and past the most columns included),
 * where the next line starts, and which of the characters `readLine` was asked to watch for a cell not quoted holds
 * (a tab only inside it: one at its ends is white space).
 */
interface Read { cells: ImportCell[]; width: number; next: number; watched: Set<string> }

const SPACE = 0x20;
const TAB = 0x09;
const LF = 0x0a;
const CR = 0x0d;

/** Where the line after a blank one starting at `pos` starts (a blank line is CRLF, LF or CR alone), or -1 when the line at `pos` is not blank. */
function pastBlankLine(text: string, pos: number): number {
  const c = text.charCodeAt(pos);
  if (c === LF) return pos + 1;
  if (c === CR) return text.charCodeAt(pos + 1) === LF ? pos + 2 : pos + 1;
  return -1;
}

/**
 * The longest a cell starting at `at` may be: `IMPORT_LIMITS.maxCellChars`, and one more when it starts with the
 * apostrophe the export's guard puts before text a spreadsheet would run (`guarded`), since that apostrophe is not the
 * cell's text: the longest cell a spreadsheet holds, written to a problem file and so guarded, reads back.
 */
function guardedMost(text: string, at: number): number {
  const head = text.slice(at, at + 2);
  return IMPORT_LIMITS.maxCellChars + (unguarded(head) === head ? 0 : 1);
}

/**
 * Reads one line from `at`: cells split by `sep`; a cell that starts with `"` runs to its closing `"`, with `""` read
 * as one quote, and may hold separators and line breaks; what follows its closing quote, up to the next separator or
 * line end, is added to it as it is; a `"` anywhere else is an ordinary character. The line ends at CRLF, LF, CR or the
 * end of the text. An empty cell is null, and the empty cells at the end of a line are left off. A cell of nothing or
 * white space past `IMPORT_LIMITS.maxColumns` is counted and not kept; a cell with text there refuses the file. A cell
 * longer than `IMPORT_LIMITS.maxCellChars` is `LongCell`, found before more of it than that is kept; but for a cell the
 * export's guard wrote (`guardedMost`), which may be one character longer.
 */
function readLine(text: string, at: number, sep: string, ends: RegExp, watch: readonly string[] = []): Read {
  const cells: ImportCell[] = [];
  let width = 0;
  let filled = 0;   // cells up to and including the last that is not empty
  const watched = new Set<string>();
  const sepCode = sep.charCodeAt(0);
  let pos = at;
  for (;;) {
    let cell = '';
    let found: string | undefined;
    let stop: number;
    if (width >= IMPORT_LIMITS.maxColumns) {
      // Past the most columns, separators, spaces and tabs are passed over by their character codes, counting the
      // cells they end, without a search: a 20 MB line of them is one quick scan.
      for (;;) {
        const c = text.charCodeAt(pos);
        if (c === sepCode) width += 1;
        else if (c !== SPACE && c !== TAB) break;
        pos += 1;
      }
    }
    const after = text[pos];
    if (pos >= text.length || after === sep || after === '\r' || after === '\n') {
      // An empty cell, found by its next character.
      stop = pos;
      found = after;
    } else {
      const quoted = text[pos] === '"';
      if (quoted) pos += 1;
      const most = guardedMost(text, pos);
      if (quoted) {
        for (;;) {
          const quote = text.indexOf('"', pos);
          if (quote < 0) throw refuse(IMPORT_MESSAGES.unreadable);   // a quoted cell never closed
          if (cell.length + (quote - pos) > most) throw new LongCell();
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
      if (cell.length + (stop - pos) > most) throw new LongCell();
      cell += text.slice(pos, stop);
      if (!quoted && watch.length > 0) {
        // A tab at a cell's end is white space around it, not a separator left inside it.
        const inside = cell.trim();
        for (const w of watch) if ((w === '\t' ? inside : cell).includes(w)) watched.add(w);
      }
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
    return { cells, width, next, watched };
  }
}

/** What ends a cell: the separator (any character a `sep=` line may name, written by its code) or a line break. */
const cellEnds = (sep: string): RegExp => new RegExp(`[\\u${sep.charCodeAt(0).toString(16).padStart(4, '0')}\\r\\n]`, 'g');

/** A character that is not white space or a candidate separator: the first one starts the first line that holds anything. */
const NOT_SEPARATOR = /[^,;\s]/g;

/**
 * Where the line that holds the first character other than white space and candidate separators starts (the text's
 * end when there is none). Lines before it hold no record under any separator, so they are not sampled and do not
 * count toward `SAMPLE_CHARS`. One search for one character class: each character is looked at once.
 */
function firstFilledLine(text: string, at: number): number {
  NOT_SEPARATOR.lastIndex = at;
  const found = NOT_SEPARATOR.exec(text);
  if (found === null) return text.length;
  const lf = text.lastIndexOf('\n', found.index);
  const cr = text.lastIndexOf('\r', found.index);
  return Math.max(at, Math.max(lf, cr) + 1);
}

/**
 * The separator the first lines (not empty) use: for each of comma, semicolon and tab, the most frequent number of
 * cells among the first ten lines that start within `SAMPLE_CHARS` characters of the first line holding anything but
 * white space and separators; a separator qualifies when that number is more than one and more than half of those
 * lines have it. The one that does so on the most lines wins. Among equals:
 * - first the comma or the semicolon is chosen: the comma, except that the semicolon wins over the comma when a cell
 *   the comma splits off (not quoted) holds a semicolon: `T1;12,5;0,15` is three cells either way, and only the
 *   semicolon leaves no separator inside a cell;
 * - then the tab wins over that one only when a cell it splits off (not quoted) holds a tab inside it, and the tab gives
 *   at least as many cells: `a<tab>b;c` is two cells either way, and only the tab leaves its own separator out of the
 *   cells. A tab in a quoted cell, or at a cell's end, says nothing; nor does one in a cell of a separator that lost.
 * The comma when none qualifies. A line that cannot be read with a separator ends that separator's count.
 */
function findSeparator(text: string, from: number): string {
  const at = firstFilledLine(text, from);
  const found: { sep: string; lines: number; mode: number }[] = [];
  let semicolonInCommaCells = false;
  // The separators whose cells (not quoted) hold a tab inside them.
  const tabInCells = new Set<string>();
  for (const sep of CANDIDATES) {
    const counts: number[] = [];
    const ends = cellEnds(sep);
    let pos = at;
    try {
      while (pos < text.length && pos - at < SAMPLE_CHARS && counts.length < SAMPLE_LINES) {
        const blank = pastBlankLine(text, pos);
        if (blank >= 0) {
          pos = blank;
          continue;
        }
        const line = readLine(text, pos, sep, ends, sep === ',' ? [';', '\t'] : sep === ';' ? ['\t'] : []);
        pos = line.next;
        if (isBlankLine(line.cells)) continue;
        counts.push(line.width);
        if (line.watched.has(';')) semicolonInCommaCells = true;
        if (line.watched.has('\t')) tabInCells.add(sep);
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
    if (mode > 1 && lines * 2 > counts.length) found.push({ sep, lines, mode });
  }
  const most = Math.max(0, ...found.map((f) => f.lines));
  const tied = found.filter((f) => f.lines === most);
  // The comma or the semicolon that wins among them, by their own rule; then the tab, only against that one.
  const others = tied.filter((f) => f.sep !== '\t');
  const commaOrSemicolon = others.length === 2 && semicolonInCommaCells ? others[1] : others[0];
  const tab = tied.find((f) => f.sep === '\t');
  if (tab && (commaOrSemicolon === undefined || (tabInCells.has(commaOrSemicolon.sep) && tab.mode >= commaOrSemicolon.mode))) return '\t';
  return commaOrSemicolon?.sep ?? ',';
}

/** A first line `sep=<character>` (as a spreadsheet writes it): the separator and where the sheet starts, or null. */
function sepLine(text: string, at: number): { sep: string; next: number } | null {
  const m = /^sep=([^"\r\n])(\r\n|\r|\n|$)/.exec(text.slice(at, at + 8));
  return m?.[1] === undefined ? null : { sep: m[1], next: at + m[0].length };
}

/**
 * Where a CSV text's sheet starts and the separator its cells are split by: `given` when there is one, else the one a
 * `sep=` line names, else the one its first lines use. A `sep=` line is passed over either way.
 */
function layout(text: string, given?: CsvSeparator): { sep: string; start: number } {
  const at = text.startsWith('\uFEFF') ? 1 : 0;
  const named = sepLine(text, at);
  const start = named ? named.next : at;
  return { sep: given ?? named?.sep ?? findSeparator(text, at), start };
}

/**
 * How many lines (blank ones included) a reading that gives way reads before it lets other requests have a turn: the
 * whole server is one event loop, and a file of 20 MB read in one go holds it for seconds.
 */
export const CSV_SLICE_LINES = 1_000;
/** How much text (in characters) it reads before it gives way, whatever the number of lines: a few wide lines are a slice. */
export const CSV_SLICE_CHARS = 262_144;

/** Where a reading of the lines may give other requests a turn. */
const GIVE_WAY = Symbol('give way');

/**
 * The lines of a CSV text from `start`, and `GIVE_WAY` after each `CSV_SLICE_LINES` lines read (blank ones included)
 * or `CSV_SLICE_CHARS` characters, whichever comes first.
 */
function* scan(text: string, sep: string, start: number): Generator<SheetLine | typeof GIVE_WAY> {
  let pos = start;
  const ends = cellEnds(sep);
  let line = 0;
  let sliceLines = 0;
  let sliceFrom = start;
  while (pos < text.length) {
    if (sliceLines >= CSV_SLICE_LINES || pos - sliceFrom >= CSV_SLICE_CHARS) {
      yield GIVE_WAY;
      sliceLines = 0;
      sliceFrom = pos;
    }
    line += 1;
    sliceLines += 1;
    const blank = pastBlankLine(text, pos);
    if (blank >= 0) {
      pos = blank;   // a blank line, passed over without reading it as cells
      continue;
    }
    let read: Read;
    try {
      read = readLine(text, pos, sep, ends);
    } catch (err) {
      if (err instanceof LongCell) throw refuse(cellTooLong(line));
      throw err;
    }
    pos = read.next;
    if (!isBlankLine(read.cells)) yield { line, cells: read.cells };
  }
}

/** A turn of the event loop for everything else that is waiting. */
const giveWay = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A CSV text opened: the separator its cells are split by, found once, and its lines. */
export interface OpenCsv {
  /**
   * The separator: the one asked for, else the one a `sep=` line names (any character), else the one its first lines use
   * (one of `CSV_SEPARATORS`). A caller reading the file's numbers passes `commaGroups: false` when it is a semicolon:
   * there a comma is a decimal comma.
   */
  separator: string;
  /**
   * The lines of the text, each numbered from 1 as a spreadsheet numbers them; a line with nothing in it is not given,
   * and keeps its number. All in one turn of the event loop: for a text already in hand that is not a person's upload
   * (the export's own file read back).
   */
  lines(): Generator<SheetLine>;
  /**
   * The same lines, giving other requests a turn after each slice of lines read (`CSV_SLICE_LINES`, `CSV_SLICE_CHARS`):
   * how an import reads a file. Each turn is taken through `pace`, so a reading timed by its own work counts each slice
   * read, blank lines included, and not the turn given away.
   */
  linesGivingWay(pace?: ReadPace): AsyncGenerator<SheetLine>;
}

/** A CSV text opened once: its separator found, or the one given, and its lines to read as often as wanted. */
export function openCsv(text: string, separator?: CsvSeparator): OpenCsv {
  const { sep, start } = layout(text, separator);
  return {
    separator: sep,
    *lines(): Generator<SheetLine> {
      for (const read of scan(text, sep, start)) if (read !== GIVE_WAY) yield read;
    },
    async *linesGivingWay(pace: ReadPace = UNTIMED): AsyncGenerator<SheetLine> {
      for (const read of scan(text, sep, start)) {
        if (read === GIVE_WAY) await pace.away(giveWay);
        else yield read;
      }
    },
  };
}

/** The lines of a CSV text, each numbered from 1 as a spreadsheet numbers them; a line with nothing in it is not given, and keeps its number. All in one turn, as `OpenCsv.lines`. */
export function readCsv(text: string): Generator<SheetLine> {
  return openCsv(text).lines();
}
