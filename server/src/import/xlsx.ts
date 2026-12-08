// An Excel workbook (.xlsx) as Excel, LibreOffice, Google Sheets, Numbers and this product's own export write one:
// its sheets' names, and the lines of the one chosen, read as its part inflates. Only the parts needed are read: the
// workbook and its relationships, the shared text, the styles (for which numbers are days), and the chosen sheet.
// Every part is held to a limit while it inflates, and a cell, a line and the whole are bounded as they are read, so a
// crafted file is refused in words before it can take the server's memory. A formula is never worked out: the value
// the spreadsheet kept with it is read.
import { IMPORT_LIMITS, IMPORT_MESSAGES } from '@shortline/shared/import';
import { AppError } from '../errors.js';
import { cellText, type ImportCell, isBlankLine, type ReadPace, refuse, type SheetLine } from './cells.js';
import type { OpenSheet } from './sheet.js';
import { plainDecimal, readDate, roundDecimal } from './values.js';
import { type XmlEvent, XmlScanner } from './xml.js';
import { ZipFile } from './zipRead.js';

/**
 * The limits a workbook is read within. `sheetText` is the most text a sheet's cells may add up to as they are read: a
 * CSV file's text is its bytes, at most 20 MB, but a workbook's cells can name one long shared text as often as they
 * like, so without it a file of a few KB could be read as gigabytes.
 */
export type WorkbookLimits = Record<'maxSheetBytes' | 'maxStringsBytes' | 'maxPartBytes' | 'maxCellChars' | 'maxSheets' | 'sheetText', number>;

/**
 * How a cell format shows a number, where that changes what is read: as a day; as a percent; as a code padded with zeros
 * to `width` digits. Null for any other format, whose cells read the stored number.
 */
export type NumberShown = { t: 'day' } | { t: 'percent' } | { t: 'zeros'; width: number } | null;

/**
 * What a sheet's cells are read with: the shared text (null when the workbook has none), how each cell format shows a
 * number, where its days are counted from, the longest a cell may be, and the most text the sheet's cells may add up to.
 */
export interface WorkbookParts { strings: string[] | null; formats: NumberShown[]; date1904: boolean; maxCellChars: number; maxSheetText: number }

const unreadable = () => refuse(IMPORT_MESSAGES.unreadable);

/** Told a fault of the reader's own (an error that is not a refusal) before the file is answered as one that cannot be read. */
export type ReaderFault = (err: unknown) => void;

/**
 * Anything that went wrong while a file was read, in words: a refusal as it is; anything else is a fault of the
 * reader's own, told to `fault` first, then answered as a file that cannot be read.
 */
function worded(err: unknown, fault?: ReaderFault): AppError {
  if (err instanceof AppError) return err;
  fault?.(err);
  return unreadable();
}

/** The most columns and lines a spreadsheet has. */
const LAST_COLUMN = 16_384;
const LAST_LINE = 1_048_576;
/** The longest sheet name kept: a spreadsheet allows 31 characters, and a name past this is cut. */
const MOST_SHEET_NAME = 255;

/** A sheet's name cut to `MOST_SHEET_NAME` characters, never through a pair. */
function sheetName(name: string): string {
  if (name.length <= MOST_SHEET_NAME) return name;
  const last = name.charCodeAt(MOST_SHEET_NAME - 1);
  return name.slice(0, last >= 0xd800 && last <= 0xdbff ? MOST_SHEET_NAME - 1 : MOST_SHEET_NAME);
}

/** A part's XML events, a batch for each piece of its bytes as they inflate. Bytes that are not UTF-8 are `unreadable`. */
async function* xmlEvents(bytes: AsyncIterable<Uint8Array>, maxText: number): AsyncGenerator<XmlEvent[]> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  /** The decoder's text; only its own failure (bytes that are not UTF-8) is `unreadable`, so no other error is taken for one. */
  const decoded = (piece?: Uint8Array): string => {
    try {
      return piece === undefined ? decoder.decode() : decoder.decode(piece, { stream: true });
    } catch {
      throw unreadable();
    }
  };
  const scanner = new XmlScanner(maxText);
  for await (const piece of bytes) yield scanner.push(decoded(piece));
  yield [...scanner.push(decoded()), ...scanner.end()];
}

/** Text as a spreadsheet stores it, with `_xHHHH_` read as the character of that code (the reverse of the export's `xmlText`). */
const unescaped = (text: string): string =>
  (text.includes('_x') ? text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))) : text);

/** The elements open at a point of a part, outermost first. */
class Path {
  readonly names: string[] = [];
  /** Follows an event; true when it opens an element (and then `names` ends with that element's parent). */
  step(e: XmlEvent): boolean {
    if (e.t === 'close') this.names.pop();
    return e.t === 'open';
  }
  enter(e: XmlEvent): void {
    if (e.t === 'open' && !e.empty) this.names.push(e.name);
  }
  get parent(): string | undefined {
    return this.names[this.names.length - 1];
  }
}

/** An escape as a spreadsheet writes one: `_x` four hex digits `_`. */
const ESCAPE = /_x([0-9A-Fa-f]{4})_/g;
/** The longest end of a text that may begin an escape the next piece finishes: one character short of an escape. */
const ESCAPE_OPEN = 6;
/**
 * How long a run of a cell's text may be as written, for each character it reads as: an escape is seven characters read
 * as one. The scanner holds a run to this many times the cell's length; the cell's own length is checked as it is read.
 */
const WRITTEN_PER_READ = 7;

/**
 * Text that came so far, read as `unescaped` reads it, and the end not yet read: at most six characters that may begin
 * an escape. Every escape in `raw` is complete, so what is read here is final; a match is tried once at each position
 * and looks at seven characters at most, so this takes time that grows with `raw`'s length.
 */
function unescapedSoFar(raw: string): { read: string; rest: string } {
  let read = '';
  let from = 0;
  ESCAPE.lastIndex = 0;
  for (let m = ESCAPE.exec(raw); m !== null; m = ESCAPE.exec(raw)) {
    read += raw.slice(from, m.index) + String.fromCharCode(parseInt(m[1] ?? '0', 16));
    from = ESCAPE.lastIndex;
  }
  const keep = Math.max(from, raw.length - ESCAPE_OPEN);
  return { read: read + raw.slice(from, keep), rest: raw.slice(keep) };
}

/**
 * The text of every `t` of an `si` or `is` (its own and its runs'), leaving out phonetic runs, bounded by `maxChars`
 * as it will be read (escapes read), while it grows. A `t` inside an open `t` is refused.
 */
class RichText {
  private text: string | null = null;
  /** The open `t`'s text read so far; null when no `t` is open. */
  private t: string | null = null;
  /** The open `t`'s last characters, not yet read: they may begin an escape that goes on in the next text. */
  private tail = '';
  private phonetic = 0;
  constructor(private readonly maxChars: number) {}
  start(): void {
    this.text = '';
    this.phonetic = 0;
  }
  get open(): boolean {
    return this.text !== null;
  }
  event(e: XmlEvent): void {
    if (e.t === 'open') {
      if (e.name === 't' && this.t !== null) throw unreadable();
      if (e.name === 'rPh' || e.name === 'phoneticPr') this.phonetic += e.empty ? 0 : 1;
      else if (e.name === 't' && this.phonetic === 0) {
        this.t = e.empty ? null : '';
        this.tail = '';
      }
    } else if (e.t === 'close') {
      if (e.name === 'rPh' || e.name === 'phoneticPr') this.phonetic = Math.max(0, this.phonetic - 1);
      else if (e.name === 't' && this.t !== null) {
        // The tail is shorter than an escape, so it reads as it is.
        this.text = (this.text ?? '') + this.t + this.tail;
        this.t = null;
        this.tail = '';
        if (this.text.length > this.maxChars) throw unreadable();
      }
    } else if (this.t !== null) {
      const { read, rest } = unescapedSoFar(this.tail + e.text);
      this.t += read;
      this.tail = rest;
      if ((this.text?.length ?? 0) + this.t.length > this.maxChars) throw unreadable();
    }
  }
  finish(): string {
    const text = this.text ?? '';
    this.text = null;
    this.t = null;
    this.tail = '';
    return text;
  }
}

/** The workbook's shared text: one string for each `si`. */
export async function sharedStrings(xml: AsyncIterable<Uint8Array>, maxCellChars: number): Promise<string[]> {
  const strings: string[] = [];
  const rich = new RichText(maxCellChars);
  for await (const events of xmlEvents(xml, WRITTEN_PER_READ * maxCellChars)) {
    for (const e of events) {
      if (e.t === 'open' && e.name === 'si') {
        rich.start();
        if (e.empty) strings.push(rich.finish());
      } else if (e.t === 'close' && e.name === 'si') {
        strings.push(rich.finish());
      } else if (rich.open) {
        rich.event(e);
      }
    }
  }
  return strings;
}

/** The longest number format a spreadsheet allows; a longer code is not one it wrote, and shows no day. */
const MOST_FORMAT = 255;

/** Built-in number formats that show a day: 14 to 22, 27 to 36, 45, 47 and 50 to 58 (46 is a length of time). */
const BUILT_IN_DAYS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

/**
 * Whether a custom number format shows a day: with its quoted text, its backslash-escaped characters, its `_x` and
 * `*x` pairs and its bracketed parts (`[Red]`, `[$-409]`) taken out, it holds `y`, `d`, `m`, `h` or `s` and no
 * `General`. A code with `[h]`, `[mm]` or `[ss]` (any case, any count) is a length of time, not a day.
 */
export function isDayFormat(code: string): boolean {
  if (code.length > MOST_FORMAT) return false;
  let length = false;
  const left = code.replace(/"[^"]*"?|\\.|[_*].|\[[^\]]*\]?/g, (part) => {
    if (/^\[(h+|m+|s+)\]$/i.test(part)) length = true;
    return '';
  });
  return !length && !/general/i.test(left) && /[ydmhs]/i.test(left);
}

/** Built-in number formats that show a percent: `0%` and `0.00%`. */
const BUILT_IN_PERCENTS = new Set([9, 10]);
const DAY: NumberShown = { t: 'day' };
const PERCENT: NumberShown = { t: 'percent' };

/**
 * How a custom number format shows a number: a day's (`isDayFormat`); a percent, when it holds a `%` outside quoted
 * text, backslash escapes, `_x` and `*x` pairs and brackets; zeros only (`00000`, two or more), a code padded with
 * zeros; null for any other.
 */
export function shownAs(code: string): NumberShown {
  if (isDayFormat(code)) return DAY;
  if (code.length > MOST_FORMAT) return null;
  if (code.replace(/"[^"]*"?|\\.|[_*].|\[[^\]]*\]?/g, '').includes('%')) return PERCENT;
  if (/^0{2,}$/.test(code)) return { t: 'zeros', width: code.length };
  return null;
}

/** How each cell format of `cellXfs`, in order, shows a number. Only `numFmt`s of `styleSheet/numFmts` are read, each worked out once as it is met. */
async function cellFormats(xml: AsyncIterable<Uint8Array>, maxText: number): Promise<NumberShown[]> {
  const formats = new Map<number, NumberShown>();
  const ids: number[] = [];
  const path = new Path();
  for await (const events of xmlEvents(xml, maxText)) {
    for (const e of events) {
      if (path.step(e) && e.t === 'open' && path.names.length === 2) {
        const id = Number(e.attrs.numFmtId ?? '0');
        if (path.parent === 'numFmts' && e.name === 'numFmt') formats.set(id, shownAs(e.attrs.formatCode ?? ''));
        if (path.parent === 'cellXfs' && e.name === 'xf') ids.push(id);
      }
      path.enter(e);
    }
  }
  const builtIn = (id: number): NumberShown => (BUILT_IN_DAYS.has(id) ? DAY : BUILT_IN_PERCENTS.has(id) ? PERCENT : null);
  return ids.map((id) => (formats.has(id) ? formats.get(id) ?? null : builtIn(id)));
}

/** Decimal text (as `plainDecimal` gives it) a hundred times larger, by moving its point two places: `0.145` is `14.5`. */
function hundredfold(text: string): string {
  const negative = text.startsWith('-');
  const [whole = '', fraction = ''] = (negative ? text.slice(1) : text).split('.');
  const digits = fraction.padEnd(2, '0');
  const int = (whole + digits.slice(0, 2)).replace(/^0+/, '') || '0';
  let frac = digits.slice(2);
  let last = frac.length;
  while (last > 0 && frac[last - 1] === '0') last -= 1;
  frac = frac.slice(0, last);
  const result = frac === '' ? int : `${int}.${frac}`;
  return negative && result !== '0' ? `-${result}` : result;
}

/** Decimal text as a zero-padded format shows it: rounded to a whole number, half away from zero, its digits padded with zeros to `width`, its sign kept. */
function zeroPadded(text: string, width: number): string {
  const whole = roundDecimal(text, 0) ?? text;
  const negative = whole.startsWith('-');
  const digits = (negative ? whole.slice(1) : whole).padStart(width, '0');
  return negative ? `-${digits}` : digits;
}

const DAY_MS = 86_400_000;
const LAST_DAY = Date.UTC(9999, 11, 31);

/**
 * The day a serial number names in a day's format: its whole part counted from 1899-12-30, or from 1904-01-01 in a
 * workbook that counts from 1904. Null for one that names no day rightly: before 1900-03-01 (a spreadsheet counts a
 * 29 February 1900 that never was), 0 in a 1904 workbook (a time of day alone among them), a negative one, and one on
 * or after 10000-01-01.
 */
function serialDay(n: number, date1904: boolean): string | null {
  const whole = Math.floor(n);
  if (whole < (date1904 ? 1 : 61)) return null;
  const ms = (date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)) + whole * DAY_MS;
  return ms > LAST_DAY ? null : new Date(ms).toISOString().slice(0, 10);
}

/**
 * A cell's number as a spreadsheet writes it: decimal digits with a sign, a point and an exponent; nothing else (no
 * hex, no `Infinity`). No two neighbouring quantifiers take the same characters, so it reads a cell in time that grows
 * with the cell's length.
 */
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}(T|$)/;

/**
 * A NUL, or half of a pair (a surrogate with no partner), as an escape (`_x0000_`, `_xD800_`) or a shared text can
 * write them; the XML reader refuses the same characters written as `&#0;` or `&#xD800;`, and bytes that are not
 * UTF-8. Each position is looked at once.
 */
const NOT_TEXT = /\0|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** A cell of text, nothing for none; a text holding `NOT_TEXT` is `unreadable`, wherever it came from. */
function textCell(text: string): ImportCell {
  if (text === '') return null;
  if (NOT_TEXT.test(text)) throw unreadable();
  return { t: 'text', v: text };
}

/** A cell's value from its type (`t`), its format (`s`), its value (`v`) and its inline text (`is`). */
function cellValue(type: string, style: string | undefined, v: string | null, inline: string | null, book: WorkbookParts): ImportCell {
  if (inline !== null && (type === 'inlineStr' || v === null)) return textCell(inline);
  if (v === null || v.trim() === '') return null;
  switch (type) {
    case 's': {
      const at = v.trim();
      const text = /^\d+$/.test(at) ? book.strings?.[Number(at)] : undefined;
      if (text === undefined) throw unreadable();
      return textCell(text);
    }
    case 'str':
    case 'inlineStr':
      return textCell(unescaped(v));
    case 'e':
      return textCell(v);
    case 'b': {
      const yes = v.trim().toLowerCase();
      if (yes === '1' || yes === 'true') return { t: 'bool', v: true };
      if (yes === '0' || yes === 'false') return { t: 'bool', v: false };
      return textCell(v);
    }
    case 'd': {
      const read = ISO_DAY.test(v.trim()) ? readDate({ t: 'text', v: v.trim() }) : null;
      return read?.ok && typeof read.value === 'string' ? { t: 'date', v: read.value } : textCell(v);
    }
    default: {
      const n = NUMBER.test(v) ? Number(v) : NaN;
      const text = plainDecimal(n);
      if (text === null) return textCell(v);
      const shown = style !== undefined && /^\d+$/.test(style) ? book.formats[Number(style)] ?? null : null;
      if (shown?.t === 'day') {
        const day = serialDay(n, book.date1904);
        if (day !== null) return { t: 'date', v: day };
      }
      if (shown?.t === 'percent') return { t: 'number', v: hundredfold(text) };
      if (shown?.t === 'zeros') return { t: 'text', v: zeroPadded(text, shown.width) };
      return { t: 'number', v: text };
    }
  }
}

/** A column's index (A is 0) from the letters of a cell's reference, or null when it has none; past the last column it is `LAST_COLUMN`. */
function columnOf(ref: string): number | null {
  let col = 0;
  let i = 0;
  for (; i < ref.length; i += 1) {
    const c = ref.charCodeAt(i) | 0x20;
    if (c < 97 || c > 122) break;
    col = Math.min(col * 26 + (c - 96), LAST_COLUMN + 1);
  }
  return i === 0 ? null : col - 1;
}

/**
 * The lines of a sheet's XML as it comes, one at each `</row>`: its number as the spreadsheet shows it and its cells
 * by column, with nothing at the end of a line left off. A line of nothing is not given. A cell with a value in a
 * column past `IMPORT_LIMITS.maxColumns` is `tooManyColumns` at once, and one of white space only is passed over and
 * not counted (a shared text there is judged once, not each time a cell names it); a column or line no spreadsheet has, a cell
 * longer than `maxCellChars` and a shared text that is not there are `unreadable`. The text of the cells is added up as
 * each is read (as `cellText` gives it, a shared text each time a cell names it); past `maxSheetText` the sheet is
 * `IMPORT_MESSAGES.sheetText` at once, before the line that passed it is given.
 */
export async function* sheetLines(xml: AsyncIterable<Uint8Array>, book: WorkbookParts): AsyncGenerator<SheetLine> {
  let inData = false;
  let line = 0;
  let cells: ImportCell[] | null = null;
  let col = -1;
  let cell: { type: string; style: string | undefined; outside: boolean } | null = null;
  let v: string | null = null;
  let inV = false;
  let inline: string | null = null;
  let text = 0;   // the characters of the cells read so far
  const rich = new RichText(book.maxCellChars);
  /** Whether a shared text is white space only, by its number: worked out once, however many cells name it. */
  const blankShared = new Map<number, boolean>();

  /**
   * Whether a cell past the most columns names a shared text of white space only, judged without reading that text
   * again: so such cells, however many and however long their text, cost no more than their own bytes.
   */
  const namesBlankShared = (): boolean => {
    if (cell?.type !== 's' || inline !== null || v === null) return false;
    const at = v.trim();
    if (!/^\d+$/.test(at)) return false;
    const n = Number(at);
    let blank = blankShared.get(n);
    if (blank === undefined) {
      const text = book.strings?.[n];
      if (text === undefined) return false;
      blank = text.trim() === '';
      blankShared.set(n, blank);
    }
    return blank;
  };

  const finishCell = (): void => {
    if (cell === null || cells === null) return;
    const past = col >= IMPORT_LIMITS.maxColumns;
    const read = past && namesBlankShared() ? null : cellValue(cell.type, cell.style, v, inline, book);
    // Past the most columns a text of white space only is nothing, as in a CSV file; any other value refuses the file.
    const value = past && read?.t === 'text' && read.v.trim() === '' ? null : read;
    if (value !== null && col >= IMPORT_LIMITS.maxColumns) throw refuse(IMPORT_MESSAGES.tooManyColumns);
    if (cell.outside) throw unreadable();
    if (value !== null) {
      text += cellText(value).length;
      if (text > book.maxSheetText) throw refuse(IMPORT_MESSAGES.sheetText);
      while (cells.length < col) cells.push(null);
      cells[col] = value;
    }
    cell = null;
  };

  for await (const events of xmlEvents(xml, WRITTEN_PER_READ * book.maxCellChars)) {
    for (const e of events) {
      if (!inData) {
        if (e.t === 'open' && e.name === 'sheetData' && !e.empty) inData = true;
        continue;
      }
      if (rich.open) {
        if (e.t === 'close' && e.name === 'is') inline = rich.finish();
        else rich.event(e);
        continue;
      }
      if (e.t === 'text') {
        if (inV && v !== null) {
          v += e.text;
          if (v.length > book.maxCellChars) throw unreadable();
        }
        continue;
      }
      if (e.t === 'open') {
        if (e.name === 'row') {
          if (cells !== null) throw unreadable();   // a line inside a line
          const r = e.attrs.r;
          if (r !== undefined && /^\d+$/.test(r)) {
            line = r.length > 8 ? Infinity : Number(r);
            if (line < 1 || line > LAST_LINE) throw unreadable();
          } else {
            line += 1;
            if (line > LAST_LINE) throw unreadable();
          }
          cells = e.empty ? null : [];
          col = -1;
        } else if (e.name === 'c' && cells !== null) {
          if (cell !== null) throw unreadable();   // a cell inside a cell
          col = (e.attrs.r === undefined ? null : columnOf(e.attrs.r)) ?? col + 1;
          cell = { type: e.attrs.t ?? 'n', style: e.attrs.s, outside: col >= LAST_COLUMN };
          v = null;
          inline = null;
          if (e.empty) finishCell();
        } else if (e.name === 'v' && cell !== null) {
          v = '';
          inV = !e.empty;
        } else if (e.name === 'is' && cell !== null) {
          rich.start();
          if (e.empty) inline = rich.finish();
        }
        continue;
      }
      if (e.name === 'v') inV = false;
      else if (e.name === 'c') finishCell();
      else if (e.name === 'row' && cells !== null) {
        while (cells.length > 0 && cells[cells.length - 1] === null) cells.pop();
        const done = cells;
        cells = null;
        if (!isBlankLine(done)) yield { line, cells: done };
      } else if (e.name === 'sheetData') {
        inData = false;
      }
    }
  }
}

interface Relationship { type: string; target: string }
interface SheetEntry { name: string; part: string; hidden: boolean }

/** A relationship's target as a part's name: under `xl/`, or from the top when it starts with `/`; null when it climbs out. */
function partName(target: string): string | null {
  const segments: string[] = [];
  for (const seg of (target.startsWith('/') ? target : `xl/${target}`).split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (segments.pop() === undefined) return null;
    } else {
      segments.push(seg);
    }
  }
  return segments.join('/');
}

async function open(bytes: Buffer, limits: WorkbookLimits, fault: ReaderFault | undefined, pace: ReadPace | undefined): Promise<OpenSheet> {
  const zip = ZipFile.open(bytes);
  const small = (name: string) => zip.read(name, limits.maxPartBytes, unreadable, pace);

  // The workbook: its sheets in order, and the day it counts from.
  const listed: { name: string; id: string; hidden: boolean }[] = [];
  let date1904 = false;
  const path = new Path();
  for await (const events of xmlEvents(small('xl/workbook.xml'), limits.maxCellChars)) {
    for (const e of events) {
      if (path.step(e) && e.t === 'open') {
        if (e.name === 'sheet' && path.parent === 'sheets') {
          if (listed.length >= limits.maxSheets) throw unreadable();
          const state = e.attrs.state ?? 'visible';
          listed.push({ name: sheetName(e.attrs.name ?? ''), id: e.attrs.id ?? '', hidden: state === 'hidden' || state === 'veryHidden' });
        } else if (e.name === 'workbookPr') {
          date1904 = /^(1|true)$/i.test((e.attrs.date1904 ?? '').trim());
        }
      }
      path.enter(e);
    }
  }

  // Its relationships: which part each sheet is, and where the shared text and the styles are.
  const rels = new Map<string, Relationship>();
  for await (const events of xmlEvents(small('xl/_rels/workbook.xml.rels'), limits.maxCellChars)) {
    for (const e of events) {
      if (e.t !== 'open' || e.name !== 'Relationship' || e.attrs.TargetMode === 'External') continue;
      const id = e.attrs.Id;
      if (id !== undefined && !rels.has(id)) rels.set(id, { type: e.attrs.Type ?? '', target: e.attrs.Target ?? '' });
    }
  }
  const partOf = (rel: Relationship): string => {
    const name = partName(rel.target);
    if (name === null || !zip.has(name)) throw unreadable();
    return name;
  };

  // Only worksheets are listed (a chart sheet holds no lines); the hidden ones after the others.
  const sheets: SheetEntry[] = [];
  for (const s of listed) {
    const rel = rels.get(s.id);
    if (rel === undefined) throw unreadable();
    if (rel.type.endsWith('/worksheet')) sheets.push({ name: s.name, part: partOf(rel), hidden: s.hidden });
  }
  if (sheets.length === 0) throw unreadable();
  const ordered = [...sheets.filter((s) => !s.hidden), ...sheets.filter((s) => s.hidden)];

  const byType = (end: string): Relationship | undefined => [...rels.values()].find((r) => r.type.endsWith(end));
  const stringsRel = byType('/sharedStrings');
  const stylesRel = byType('/styles');
  const book: WorkbookParts = {
    strings: stringsRel === undefined ? null
      : await sharedStrings(zip.read(partOf(stringsRel), limits.maxStringsBytes, () => refuse(IMPORT_MESSAGES.tooMuchText), pace), limits.maxCellChars),
    formats: stylesRel === undefined ? [] : await cellFormats(small(partOf(stylesRel)), limits.maxCellChars),
    date1904,
    maxCellChars: limits.maxCellChars,
    maxSheetText: limits.sheetText,
  };

  return {
    sheets: ordered.map((s) => s.name),
    separator: null,
    async *lines(sheet: number): AsyncGenerator<SheetLine> {
      const chosen = Number.isInteger(sheet) ? ordered[sheet] : undefined;
      if (chosen === undefined) throw refuse(IMPORT_MESSAGES.sheet);
      try {
        yield* sheetLines(zip.read(chosen.part, limits.maxSheetBytes, () => refuse(IMPORT_MESSAGES.tooManyLines), pace), book);
      } catch (err) {
        throw worded(err, fault);
      }
    },
  };
}

/**
 * A workbook's sheet names, and the lines of one of them read as the sheet inflates. `limits` is `IMPORT_LIMITS` unless
 * a test gives smaller ones. `fault` is told any error of the reader's own, while the workbook is opened or a sheet
 * read, before it is answered as a file that cannot be read. `pace` is how the reader waits for each inflated piece.
 */
export async function openWorkbook(bytes: Buffer, limits: WorkbookLimits = IMPORT_LIMITS, fault?: ReaderFault, pace?: ReadPace): Promise<OpenSheet> {
  try {
    return await open(bytes, limits, fault, pace);
  } catch (err) {
    throw worded(err, fault);
  }
}
