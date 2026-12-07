// How a cell of a file is read as the value of a field: every rule of it, in one place. Each reader gives a value or
// says why it cannot (one of `IMPORT_MESSAGES`' reasons) and never throws. A number stays decimal text from the cell
// to the database and is never put through a JavaScript number, so no digit is lost or changed.
import { isDay } from '@shortline/shared/dates';
import { IMPORT_MESSAGES } from '@shortline/shared/import';
import { type ImportCell, plainText } from './cells.js';

/** A cell read as a field's value, or why it cannot be (one of `IMPORT_MESSAGES`' reasons). `note` says what the check page must say. */
export type Read = { ok: true; value: string | boolean | null; note?: 'monthFirst' | 'rounded' } | { ok: false; reason: string };

/** The most decimal places a number keeps; more are rounded to this many. */
const PLACES = 6;
/** The most digits a number may have before its point (leading zeros not counted). */
const WHOLE_DIGITS = 15;

const value = (v: string | boolean | null, note?: 'monthFirst' | 'rounded'): Read => (note ? { ok: true, value: v, note } : { ok: true, value: v });
const problem = (reason: string): Read => ({ ok: false, reason });
const NOTHING = value(null);

/** Text as it is, without white space at either end; a number its decimal text, a day `YYYY-MM-DD`, yes or no `Yes` or `No`. */
export function readText(cell: ImportCell): Read {
  const text = plainText(cell);
  return text === '' ? NOTHING : value(text);
}

// A number as people type it: a minus (or brackets around it all), one currency sign, ASCII digits grouped by commas in
// threes or not grouped at all, a point, and a percent sign. Only these, so `1,25`, `1.234,56`, `12 345` and `1e5`
// are not numbers.
const CURRENCY = '[$€£¥]';
const MINUS = '[-\u2212]';
const DIGITS = '(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\\.[0-9]*)?|\\.[0-9]+';
const SIGNED = new RegExp(
  `^(?:(?<minus>${MINUS})\\s*(?<before>${CURRENCY})?|(?<first>${CURRENCY})\\s*(?<after>${MINUS})?)?\\s*(?<digits>${DIGITS})\\s*(?<last>${CURRENCY})?\\s*%?$`,
);
const BRACKETED = new RegExp(`^\\(\\s*(?<first>${CURRENCY})?\\s*(?<digits>${DIGITS})\\s*(?<last>${CURRENCY})?\\s*%?\\s*\\)$`);
/** A number cell's own text, as a workbook's reader writes it. */
const CELL_NUMBER = /^(?<minus>-)?(?<digits>[0-9]+(?:\.[0-9]+)?)$/;

/** Digits (commas and a point allowed) as the value they are, rounded to 6 places, or why they cannot be one. */
function decimal(negative: boolean, written: string): Read {
  const [whole = '', fraction = ''] = written.replaceAll(',', '').split('.');
  const int = whole.replace(/^0+/, '') || '0';
  let text: string;
  let note: 'rounded' | undefined;
  if (fraction.length > PLACES) {
    // roundDecimal gives null only when there is nothing to round, which the length above rules out.
    text = roundDecimal(`${negative ? '-' : ''}${int}.${fraction}`, PLACES) ?? int;
    note = 'rounded';
  } else {
    text = fraction === '' ? int : `${int}.${fraction}`;
    if (negative && /[1-9]/.test(text)) text = `-${text}`;
  }
  const digitsBeforePoint = text.replace(/^-/, '').split('.')[0] ?? '';
  if (digitsBeforePoint.length > WHOLE_DIGITS) return problem(IMPORT_MESSAGES.numberTooLong);
  return value(text, note);
}

/**
 * A number from its text: see the patterns above. An apostrophe before a digit or a minus is dropped first (the export
 * writes a long number so). Leading zeros are dropped and an unrounded value otherwise keeps its digits as written
 * (`1,250.50` is `1250.50`); more than 6 decimal places are rounded to 6 by `roundDecimal`, with the note `rounded`;
 * then more than 15 digits before the point is too large a number. A percent sign is dropped, not divided by.
 */
export function readNumber(cell: ImportCell): Read {
  if (cell === null) return NOTHING;
  if (cell.t === 'number') {
    const m = CELL_NUMBER.exec(cell.v);
    return m?.groups?.digits === undefined ? problem(IMPORT_MESSAGES.notNumber) : decimal(m.groups.minus !== undefined, m.groups.digits);
  }
  if (cell.t !== 'text') return problem(IMPORT_MESSAGES.notNumber);
  let text = plainText(cell);
  if (text === '') return NOTHING;
  if (/^'[0-9\-\u2212]/.test(text)) text = text.slice(1);
  const bracketed = BRACKETED.exec(text)?.groups;
  if (bracketed?.digits !== undefined) {
    if (bracketed.first !== undefined && bracketed.last !== undefined) return problem(IMPORT_MESSAGES.notNumber);
    return decimal(true, bracketed.digits);
  }
  const signed = SIGNED.exec(text)?.groups;
  if (signed?.digits === undefined) return problem(IMPORT_MESSAGES.notNumber);
  const currencies = [signed.before, signed.first, signed.last].filter((c) => c !== undefined).length;
  if (currencies > 1) return problem(IMPORT_MESSAGES.notNumber);
  return decimal(signed.minus !== undefined || signed.after !== undefined, signed.digits);
}

/**
 * Decimal text (`-12.345`, leading zeros allowed) rounded to `places` decimal places, half away from zero, by its digits
 * alone: the result has no zeros at the end of its fraction, no point when the fraction is empty, and no minus when it is
 * zero. Null when it has no more places than that, or is not decimal text, or `places` is not a whole number of 0 or more.
 */
export function roundDecimal(text: string, places: number): string | null {
  if (!Number.isInteger(places) || places < 0) return null;
  const m = /^(-?)([0-9]*)\.([0-9]*)$/.exec(text);
  if (!m) return null;
  const [, minus = '', whole = '', fraction = ''] = m;
  if (whole === '' && fraction === '') return null;
  if (fraction.length <= places) return null;
  let digits = (whole === '' ? '0' : whole) + fraction.slice(0, places);
  if ((fraction[places] ?? '0') >= '5') {
    // Add one to the last kept digit, carrying through the digits before it.
    const out = digits.split('');
    let at = out.length - 1;
    while (at >= 0 && out[at] === '9') {
      out[at] = '0';
      at -= 1;
    }
    if (at < 0) out.unshift('1');
    else out[at] = String(Number(out[at]) + 1);
    digits = out.join('');
  }
  const int = digits.slice(0, digits.length - places).replace(/^0+/, '') || '0';
  const frac = digits.slice(digits.length - places).replace(/0+$/, '');
  const result = frac === '' ? int : `${int}.${frac}`;
  return minus !== '' && /[1-9]/.test(result) ? `-${result}` : result;
}

/** A double as plain decimal text with no exponent, the shortest that names it; null for one that is not finite. */
export function plainDecimal(n: number): string | null {
  if (!Number.isFinite(n)) return null;
  const shortest = String(n);   // the shortest text that names `n`; '0' for -0
  const at = shortest.indexOf('e');
  if (at < 0) return shortest;
  const negative = shortest.startsWith('-');
  const mantissa = shortest.slice(negative ? 1 : 0, at);
  const exponent = Number(shortest.slice(at + 1));
  const [whole = '', fraction = ''] = mantissa.split('.');
  const digits = whole + fraction;
  const point = whole.length + exponent;   // where the point goes, counted in digits from the left
  let text: string;
  if (point <= 0) text = `0.${'0'.repeat(-point)}${digits}`;
  else if (point >= digits.length) text = digits + '0'.repeat(point - digits.length);
  else text = `${digits.slice(0, point)}.${digits.slice(point)}`;
  return negative ? `-${text}` : text;
}

// Dates. A time after a date is dropped and never shifts it: `H:MM` or `HH:MM`, then `:SS` and a fraction if any, then
// AM or PM (after a space or not), then `Z` or a zone `±HH:MM` / `±HHMM`. Anything else after a date is no date.
const TIME = '(?<hour>[0-9]{1,2}):(?<minute>[0-9]{2})(?::(?<second>[0-9]{2})(?:\\.[0-9]+)?)?(?: ?(?<half>[AaPp][Mm]))?(?:Z|[+-](?<zh>[0-9]{2}):?(?<zm>[0-9]{2}))?';
const ISO = new RegExp(`^(?<year>[0-9]{4})(?<sep>[-/])(?<month>[0-9]{2})\\k<sep>(?<day>[0-9]{2})(?:[T ]${TIME})?$`);
const MONTH_FIRST = new RegExp(`^(?<month>[0-9]{1,2})(?<sep>[-/])(?<day>[0-9]{1,2})\\k<sep>(?<year>[0-9]+)(?: ${TIME})?$`);
const DAY_MONTH_YEAR = /^(?<day>[0-9]{1,2})(?: +|-)(?<name>[A-Za-z]+)\.?(?: +|-)(?<year>[0-9]+)$/;
const MONTH_DAY_YEAR = /^(?<name>[A-Za-z]+)\.? +(?<day>[0-9]{1,2}),? +(?<year>[0-9]+)$/;

const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
/** A month by its English name or its first three letters, in any capitals: its number, or undefined. */
const MONTHS = new Map<string, number>(MONTH_NAMES.flatMap((name, i) => [[name, i + 1], [name.slice(0, 3), i + 1]] as [string, number][]));

/** Whether a time's parts are a real time of day. */
function realTime(g: Record<string, string | undefined>): boolean {
  if (g.hour === undefined) return true;
  const hour = Number(g.hour);
  const hoursOk = g.half === undefined ? hour <= 23 : hour >= 1 && hour <= 12;
  const zoneOk = g.zh === undefined || (Number(g.zh) <= 23 && Number(g.zm) <= 59);
  return hoursOk && Number(g.minute) <= 59 && (g.second === undefined || Number(g.second) <= 59) && zoneOk;
}

const dayText = (year: string, month: number, day: number): string =>
  `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

/** A day from its year (four digits wanted), month and day; `note` when it is read. */
function day(year: string, month: number, date: number, note?: 'monthFirst'): Read {
  if (year.length === 2) return problem(IMPORT_MESSAGES.twoDigitYear);
  if (year.length !== 4) return problem(IMPORT_MESSAGES.notDate);
  const text = dayText(year, month, date);
  return isDay(text) ? value(text, note) : problem(IMPORT_MESSAGES.notDate);
}

/**
 * A day from three forms, each with a four-digit year: `YYYY-MM-DD` or `YYYY/MM/DD` (then `T` or a space and a time);
 * month, day, year in digits with `/` or `-` (then a space and a time), always month first, noted `monthFirst`; and a
 * month by its English name or its first three letters, in any capitals, a dot after it allowed. A day cell is its day.
 */
export function readDate(cell: ImportCell): Read {
  if (cell === null) return NOTHING;
  if (cell.t === 'date') return isDay(cell.v) ? value(cell.v) : problem(IMPORT_MESSAGES.notDate);
  if (cell.t !== 'text') return problem(IMPORT_MESSAGES.notDate);
  const text = plainText(cell);
  if (text === '') return NOTHING;
  const iso = ISO.exec(text)?.groups;
  if (iso) {
    if (!realTime(iso)) return problem(IMPORT_MESSAGES.notDate);
    return day(iso.year ?? '', Number(iso.month), Number(iso.day));
  }
  const digits = MONTH_FIRST.exec(text)?.groups;
  if (digits) {
    if (!realTime(digits)) return problem(IMPORT_MESSAGES.notDate);
    const year = digits.year ?? '';
    const first = Number(digits.month);
    const second = Number(digits.day);
    if (year.length === 4 && first > 12 && second <= 12 && isDay(dayText(year, second, first))) return problem(IMPORT_MESSAGES.notMonthFirst);
    return day(year, first, second, 'monthFirst');
  }
  const named = DAY_MONTH_YEAR.exec(text)?.groups ?? MONTH_DAY_YEAR.exec(text)?.groups;
  if (named) {
    const month = MONTHS.get((named.name ?? '').toLowerCase());
    if (month === undefined) return problem(IMPORT_MESSAGES.notDate);
    return day(named.year ?? '', month, Number(named.day));
  }
  return problem(IMPORT_MESSAGES.notDate);
}

const YES = new Set(['yes', 'y', 'true', 'x', '1']);
const NO = new Set(['no', 'n', 'false', '0', '']);

/** Yes or no, ignoring case: `yes`, `y`, `true`, `x`, `1` are yes; `no`, `n`, `false`, `0` and nothing are no. */
export function readCheckbox(cell: ImportCell): Read {
  if (cell === null) return value(false);
  if (cell.t === 'bool') return value(cell.v);
  if (cell.t === 'date') return problem(IMPORT_MESSAGES.notYesNo);
  const text = plainText(cell).toLowerCase();
  if (YES.has(text)) return value(true);
  if (NO.has(text)) return value(false);
  return problem(IMPORT_MESSAGES.notYesNo);
}

/** One of `options`, ignoring case, as the field spells it; nothing is null. A value that is not a choice is never added. */
export function readChoice(cell: ImportCell, options: readonly string[]): Read {
  const text = plainText(cell);
  if (text === '') return NOTHING;
  const key = text.toLowerCase();
  const found = options.find((o) => o.toLowerCase() === key);
  return found === undefined ? problem(IMPORT_MESSAGES.notChoice) : value(found);
}
