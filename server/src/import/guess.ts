// What a file's columns are most likely to be: the kind of field each would best be in a new table, the names its
// first line gives them, and the field of a table each most likely goes into. Only a proposal: the person sees it and
// changes what is wrong before anything is checked.
import {
  type ColumnMatch, columnName, IMPORT_LIMITS, IMPORT_MESSAGES, type ImportField, isImportableType, matchKey, type NewField, NEW_FIELD_KINDS, type NewFieldKind, type NewTable,
  PROBLEM_COLUMNS,
} from '@shortline/shared/import';
import { LONE_SURROGATE } from '@shortline/shared/files';
import { type ImportCell, plainText } from './cells.js';
import { MAX_OPTION_LENGTH } from '../schema/service.js';
import { type NumberOptions, readCheckbox, readDate, readNumber } from './values.js';

/** The longest name of a table or field the designer allows, in UTF-16 units (`checkName`'s limit; the tests check every proposed name with it). */
const MAX_NAME = 80;

/** Whether a read gave a value (not a problem, not nothing). */
const reads = (r: { ok: boolean; value?: unknown }): boolean => r.ok && r.value !== null;

/** Fed a column's cells, what kind of field the column would best be. */
export class KindGuess {
  private cells = 0;
  private allDates = true;
  private allNumbers = true;
  private allYesNo = true;
  private aWord = false;
  private longValue = false;
  /** Each different value by `toLowerCase()`, with its first spelling; dropped once there are more than `maxChoices`. */
  private values: Map<string, string> | null = new Map();
  private readonly numbers: NumberOptions;

  /** `numbers` says how the file writes numbers: `commaGroups: false` for a CSV file whose separator is a semicolon. */
  constructor(numbers: NumberOptions = {}) {
    this.numbers = numbers;
  }

  add(cell: ImportCell): void {
    const text = plainText(cell);
    if (text === '') return;
    this.cells += 1;
    if (this.allDates && !reads(readDate(cell))) this.allDates = false;
    if (this.allNumbers && (!reads(readNumber(cell, this.numbers)) || (cell?.t === 'text' && /^'?0[0-9]/.test(text)))) this.allNumbers = false;
    if (this.allYesNo) {
      if (!readCheckbox(cell).ok) this.allYesNo = false;
      else if (text !== '1' && text !== '0') this.aWord = true;
    }
    if (text.length > MAX_OPTION_LENGTH) this.longValue = true;
    if (this.values) {
      const key = text.toLowerCase();
      if (!this.values.has(key)) {
        if (this.values.size >= IMPORT_LIMITS.maxChoices) this.values = null;
        else this.values.set(key, text);
      }
    }
  }

  /**
   * In this order, from the cells that are not empty: `date` when every one reads as a date; `number` when every one
   * reads as a number and none is text that starts with 0 and another digit (a ticket or a zip code); `checkbox` when
   * every one reads as yes or no and one at least is a word, not 1 or 0; `choice` when there are at most
   * `IMPORT_LIMITS.choiceValues` different values, at least twice as many cells as values, and none longer than a
   * choice may be; else `text`. A column with no cells is `text`.
   */
  kind(): NewFieldKind {
    if (this.cells === 0) return 'text';
    if (this.allDates) return 'date';
    if (this.allNumbers) return 'number';
    if (this.allYesNo && this.aWord) return 'checkbox';
    const different = this.values?.size ?? Infinity;
    if (!this.longValue && different <= IMPORT_LIMITS.choiceValues && this.cells >= 2 * different) return 'choice';
    return 'text';
  }

  /** The column's different values in the order met, each in its first spelling, alike ignoring case; null once there are more than `IMPORT_LIMITS.maxChoices`. */
  choices(): string[] | null {
    return this.values === null ? null : [...this.values.values()];
  }
}

/** Whether a sheet's first line reads as names: a cell at least that is not empty, and every such cell is text that reads as neither a number nor a date. */
export function firstLineIsNames(first: readonly ImportCell[], numbers: NumberOptions = {}): boolean {
  let names = 0;
  for (const cell of first) {
    if (plainText(cell) === '') continue;
    if (cell?.t !== 'text' || reads(readNumber(cell, numbers)) || reads(readDate(cell))) return false;
    names += 1;
  }
  return names > 0;
}

const HALF_PAIR = new RegExp(LONE_SURROGATE.source, 'g');

/** At most `length` UTF-16 units of `text`, never half of a pair, without white space at the end. */
function cut(text: string, length: number): string {
  if (text.length <= length) return text;
  const end = /[\uD800-\uDBFF]/.test(text[length - 1] ?? '') ? length - 1 : length;
  return text.slice(0, end).trimEnd();
}

/**
 * A name a person could have typed: every run of white space and control characters made one space, other control
 * characters and half pairs removed, without white space at either end, cut to 80 UTF-16 units.
 */
function usableName(text: string): string {
  const flat = text.replace(HALF_PAIR, '').replace(/[\s\p{Cc}]+/gu, (run) => (/\s/.test(run) ? ' ' : '')).trim();
  return cut(flat, MAX_NAME);
}

/**
 * A name for each of `width` columns: the first line's cell (its `plainText`, made usable) when it has text, else
 * `Column A`…; a name met before, ignoring case, gets ` 2`, ` 3`…, cut further so that it stays within 80 characters.
 */
export function namedColumns(first: readonly ImportCell[] | null, width: number): string[] {
  const names: string[] = [];
  const taken = new Set<string>();
  for (let i = 0; i < width; i += 1) {
    const base = usableName(plainText(first?.[i] ?? null)) || columnName(i);
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${cut(base, MAX_NAME - ` ${n}`.length)} ${n}`;
    taken.add(name.toLowerCase());
    names.push(name);
  }
  return names;
}

const PROBLEM_KEYS = new Set([matchKey(PROBLEM_COLUMNS.line), matchKey(PROBLEM_COLUMNS.problem)]);
const isProblemColumn = (name: string): boolean => PROBLEM_KEYS.has(matchKey(name));
/** The kinds a column is matched to a field by alone, when it is the one such column and there is one such field. */
const BY_KIND: readonly NewFieldKind[] = ['number', 'date', 'checkbox'];

/**
 * A name's key with one unit in round brackets at its end set aside (`Gross (lb)` as `Gross`), when something is left
 * before it; any other name's key as it is. Only for proposing a match: the name stored and shown is the whole one.
 */
function unitlessKey(name: string): string {
  const trimmed = name.trimEnd();
  const open = trimmed.lastIndexOf('(');
  if (!trimmed.endsWith(')') || open < 0 || trimmed.indexOf(')', open) !== trimmed.length - 1) return matchKey(name);
  const before = matchKey(trimmed.slice(0, open));
  return before === '' ? matchKey(name) : before;
}

/**
 * For each column, the field it most likely goes into, or none: first by name (`matchKey`, never an empty key), each
 * field once, a problem file's two columns never; then, for a column still without one, by name with a unit in brackets
 * at the end set aside on either side or both (`Gross`, `Gross (lb)`, `Gross (kg)`), only when exactly one free field
 * is left that way; then a number, date or checkbox column to the one field of its kind still free, when it is also
 * the one such column still free. A link's text is proposed as naming the first way the link offers: the record itself,
 * unless its name is hidden from the importer.
 */
export function proposeMatch(columns: readonly string[], kinds: readonly NewFieldKind[], fields: readonly ImportField[]): ColumnMatch[] {
  // A kind of field added later takes no column until `isImportableType` says it can.
  const usable = fields.filter((f) => isImportableType(f.type));
  const taken = new Set<string>();
  const named = columns.map((name) => matchKey(name) !== '' && !isProblemColumn(name));
  const matched: (string | null)[] = columns.map((name, i) => {
    if (!named[i]) return null;
    const key = matchKey(name);
    const f = usable.find((x) => !taken.has(x.id) && matchKey(x.name) === key);
    if (!f) return null;
    taken.add(f.id);
    return f.id;
  });
  // Every whole name has had its chance first, so a unit set aside never takes a field another column names exactly.
  columns.forEach((name, i) => {
    if (!named[i] || matched[i] !== null) return;
    const keys = [matchKey(name), unitlessKey(name)];
    const found = usable.filter((x) => !taken.has(x.id) && [matchKey(x.name), unitlessKey(x.name)].some((k) => keys.includes(k)));
    if (found.length !== 1) return;
    matched[i] = found[0]!.id;
    taken.add(found[0]!.id);
  });
  for (const kind of BY_KIND) {
    const freeColumns = columns.flatMap((name, i) => (matched[i] === null && kinds[i] === kind && !isProblemColumn(name) ? [i] : []));
    const freeFields = usable.filter((f) => f.type === kind && !taken.has(f.id));
    const [column] = freeColumns;
    const [f] = freeFields;
    if (freeColumns.length === 1 && freeFields.length === 1 && column !== undefined && f) {
      matched[column] = f.id;
      taken.add(f.id);
    }
  }
  const byId = new Map(usable.map((f) => [f.id, f]));
  return matched.map((fieldId, column) => ({ column, fieldId, by: (fieldId === null ? null : byId.get(fieldId)?.link?.by[0]?.fieldId) ?? null }));
}

/**
 * A new table as first offered: named by the file's name without its extension (`Imported table` when nothing usable
 * is left), a field for each column by its name (made usable and different) and guessed kind, a problem file's two
 * columns skipped.
 */
export function proposeNewTable(fileName: string, columns: readonly string[], kinds: readonly NewFieldKind[]): NewTable {
  const dot = fileName.lastIndexOf('.');
  const name = usableName(dot < 0 ? fileName : fileName.slice(0, dot)) || IMPORT_MESSAGES.importedTable;
  const names = namedColumns(columns.map((c): ImportCell => ({ t: 'text', v: c })), columns.length);
  const fields = columns.map((column, i): NewField => {
    const kind = kinds[i];
    return { column: i, skip: isProblemColumn(column), name: names[i] ?? columnName(i), kind: kind !== undefined && NEW_FIELD_KINDS.includes(kind) ? kind : 'text' };
  });
  return { name, fields };
}
