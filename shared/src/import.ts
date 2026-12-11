import type { FieldDef, FieldType } from './types.js';
import { isPlainFieldType } from './formula/fields.js';

export const IMPORT_LIMITS = {
  maxFileBytes: 20_971_520,       // 20 MB, the file as sent
  maxLines: 50_000,               // lines of records in a sheet; the line of names is not counted
  maxColumns: 200,
  sampleLines: 20,                // lines shown before anything is checked
  problemsShown: 100,             // problems listed on the check page; the problem file has every one
  keptPerPerson: 5,               // imports one person has waiting; the oldest goes when a sixth is uploaded
  keptHours: 24,                  // how long an import and its files are kept
  batch: 500,                     // lines read, checked and added at a time; the record store adds at most this many with one call (BULK_BATCH)
  readsAtOnce: 2,                 // files one server process reads at once
  readsPerAccount: 1,             // files one account's people read at once, within readsAtOnce
  readMs: 20_000,                 // the time one reading of a file may use before the file is refused
  maxSheetBytes: 268_435_456,     // a worksheet, inflated (256 MB)
  maxStringsBytes: 33_554_432,    // a workbook's shared text, inflated (32 MB)
  maxPartBytes: 4_194_304,        // each of a workbook's small parts, inflated (4 MB)
  maxCellChars: 32_767,           // one cell, a spreadsheet's own limit
  sheetText: 67_108_864,          // the text a sheet's cells add up to, a shared text counted each time a cell names it (64 MB)
  maxSheets: 100,
  maxChoices: 100,                // a choice list's options, as the designer allows
  maxChoiceChars: 80,             // one choice of a choice list, as the designer allows
  problemsPerLine: 5,             // problems said for one line in the problem file; the rest are counted
  choiceValues: 12,               // a column with at most this many different values, each used twice or more on average, is offered as a choice list
} as const;

export type ImportFormat = 'csv' | 'xlsx';
/** What a CSV file's values are separated by. */
export type CsvSeparator = ',' | ';' | '\t';
export const CSV_SEPARATORS: readonly CsvSeparator[] = [',', ';', '\t'];
/** `importing`: a run has started and not ended; the server answers a second run, a check and a change to the match with 409 while it stands. */
export type ImportState = 'uploaded' | 'checked' | 'importing' | 'imported';
/** The kinds of field a column can be read into; every other kind (and any kind added later) is skipped and said so. */
export type ImportableType = 'text' | 'number' | 'date' | 'checkbox' | 'choice' | 'link';
/** The kinds a column can become in a new table. */
export type NewFieldKind = 'text' | 'number' | 'date' | 'checkbox' | 'choice';
export const NEW_FIELD_KINDS: readonly NewFieldKind[] = ['text', 'number', 'date', 'checkbox', 'choice'];
export const NEW_FIELD_KIND_NAMES: Record<NewFieldKind, string> = { text: 'Text', number: 'Number', date: 'Date', checkbox: 'Checkbox', choice: 'Choice list' };

export const isImportableType = (type: FieldType): type is ImportableType => isPlainFieldType(type) || type === 'link';

/** A field a column can be matched to. For a link: the linked table's name and what its records can be found by, the record's name first (`fieldId` null). */
export interface ImportField {
  id: string; name: string; type: ImportableType; required: boolean; options: string[] | null;
  link: { tableName: string; by: { fieldId: string | null; name: string }[] } | null;
}
/** What was read of the file before anything is checked. `columns` are the first line's cells when it holds names, else `Column A`, `Column B`…; a column with no name gets its letter too. */
export interface ImportSource {
  format: ImportFormat; fileName: string; size: number;
  sheets: string[]; sheet: number;      // a workbook's sheets and the one read; [] and 0 for CSV
  firstLineNames: boolean;
  columns: string[];
  sample: string[][];                   // the first lines of records, a text for each column
  lines: number;                        // lines of records in the sheet
  separator: CsvSeparator | null;       // what a CSV file was read with; null for a workbook
}
/** Where a column's values go: a field, or nowhere (`fieldId` null). For a link field, `by` is the field of the linked table the text names; null is the record's name. */
export interface ColumnMatch { column: number; fieldId: string | null; by: string | null }
/** A column as a field of a new table. */
export interface NewField { column: number; skip: boolean; name: string; kind: NewFieldKind }
export interface NewTable { name: string; fields: NewField[] }

/** One thing wrong with one line. `column` is the file's column name and `text` the cell's text, when one cell is at fault (`text` is null for an empty cell, never ''); with no cell at fault `column` is the field's name, or null; `message` is whole without them. */
export interface ImportProblem { line: number; column: string | null; text: string | null; message: string }
export interface ImportCheck {
  ready: number; problemLines: number;
  first: ImportProblem[];               // at most IMPORT_LIMITS.problemsShown
  monthFirst: boolean;                  // a date such as 03/04/2025 was read, month first
  rounded: number;                      // numbers that had more than 6 decimal places
  /** How many more records the account has room for, present only when `ready` is more than that: the file would not fit. */
  room?: number;
  /** How many of the table's automations are on and can be set off by a record added (when added, or on coming to meet their conditions), as they are now. */
  automationCount: number;
  /** Their names, in the app's order, for a person who may design the app; [] for anyone else. */
  automations: string[];
}
export interface ImportResult { added: number; tableId: string; tableName: string }

export type ImportTarget =
  | { kind: 'table'; tableId: string; tableName: string; fields: ImportField[]; cannot: { name: string; why: string }[] }
  | { kind: 'new' };

/** An import as every one of its routes answers it. `match` is for a table (proposed after an upload or a change of source, then as last checked); `newTable` for a new one. */
export interface ImportView {
  id: string; appId: string; state: ImportState;
  sourceVersion: number;                // raised each time the file is read again with another sheet, first-line choice or separator
  target: ImportTarget; source: ImportSource;
  match: ColumnMatch[] | null; newTable: NewTable | null;
  check: ImportCheck | null; result: ImportResult | null;
  /** For a finished import whose check left a file of the lines with problems: until when that file can be downloaded, as the account's local day and time (`2026-12-09 14:05`); null otherwise. */
  problemsKeptUntil: string | null;
}

/** `PUT /api/imports/:id/source`: `separator` only for a CSV file, and the one found when left out; `sourceVersion` the reading of the file the page holds. */
export interface ImportSourceInput { sheet: number; firstLineNames: boolean; separator?: CsvSeparator; sourceVersion: number }
/** `POST /api/imports/:id/check`: `match` for a table, `newTable` for a new one, made for this reading of the file. */
export type ImportCheckInput = ({ match: ColumnMatch[] } | { newTable: NewTable }) & { sourceVersion: number };
/** `POST /api/imports/:id/run`: the number of ready lines the person was shown, and the reading of the file it was checked for. */
export interface ImportRunInput { ready: number; sourceVersion: number }

/** The columns the problem file adds before the file's own; a column of either name is never matched to a field. */
export const PROBLEM_COLUMNS = { line: 'Line in file', problem: 'What to fix' } as const;
/** How a link column's text finds its record when it names the record itself: the first of `ImportField.link.by`, with `fieldId` null. */
export const BY_RECORD_NAME = 'Its name';

const n = (count: number): string => count.toLocaleString('en-US');
const plural = (count: number, one: string, many: string): string => `${n(count)} ${count === 1 ? one : many}`;
/** A cell's text as a message repeats it: a line break shown as a space, cut to 40 characters as a reader counts them (an accented letter or an emoji of several parts is one), with … when it was longer. */
export function echoCell(text: string): string {
  const flat = text.replace(/\r\n|[\r\n\u2028\u2029]/g, ' ');
  const chars = typeof Intl.Segmenter === 'function'
    ? Array.from(new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(flat), (s) => s.segment)
    : Array.from(flat);
  return chars.length > 40 ? `${chars.slice(0, 40).join('')}…` : flat;
}

export const IMPORT_MESSAGES = {
  kind: 'Choose a .csv or .xlsx file. An .xls, Numbers or Google Sheets file must be saved as .xlsx or CSV first.',
  tooLarge: `That file is larger than ${IMPORT_LIMITS.maxFileBytes / 1_048_576} MB. Split it into smaller files, or save it as CSV.`,
  empty: 'That file is empty. Choose a file that holds your records.',
  noFile: 'Choose a file to import',
  unreadable: "That file can't be read as a spreadsheet. Save it again as .xlsx or CSV and try again.",
  protected: 'That file is an older Excel workbook (.xls) or is protected by a password. Save it as .xlsx without a password and choose it again.',
  tooMuchText: 'That workbook holds more text than can be read. Save the sheet as CSV and import that.',
  tooManyLines: `That sheet has more than ${n(IMPORT_LIMITS.maxLines)} lines. Split it into smaller files.`,
  tooManyColumns: `That sheet has more than ${n(IMPORT_LIMITS.maxColumns)} columns. Remove the columns you don't need and try again.`,
  noLines: 'There are no lines to import there. Check that the file holds your records, or choose another sheet if it has more than one.',
  noSheetLines: 'This workbook has no lines in any sheet.',
  sheet: 'Choose one of the sheets of this workbook',
  busy: 'Other files are being read right now. Try again in a moment.',
  tooSlow: 'This file takes too long to read. Save it as CSV, or split it into smaller files.',
  gone: 'This import is no longer kept. If it was finished, its records are already in the table; upload the file again only if it was not.',
  finished: 'This import is finished. Upload a file to import again.',
  match: 'Match each column to a field or skip it',
  matchField: 'Choose a field of this table that takes a value',
  matchOnce: 'A field can take one column only',
  matchBy: 'Choose what the text in this column names',
  nothingMatched: 'Match at least one column to a field',
  newName: 'Give each field a name of its own',
  newKind: 'Choose text, number, date, checkbox or choice list',
  newNothing: 'Keep at least one column as a field',
  tooManyChoices: `This column has more than ${IMPORT_LIMITS.maxChoices} different values, so it can't be a choice list. Make it text.`,
  notChecked: 'Check the file before importing it',
  noneReady: 'No line of this file is ready to import. Fix the file or the matching and check it again.',
  changed: 'Things have changed since the check, so nothing was added. Check the file again.',
  monthFirst: 'Dates written like 03/04/2025 are read month first: March 4, 2025.',
  calculated: 'it is calculated',
  numbered: 'it is numbered automatically',
  files: "files can't be imported",
  otherKind: "this kind of field can't be imported into",
  readOnly: "you can't change this field",
  notNumber: 'is not a number',
  numberTooLong: 'is too large a number',
  notDate: 'is not a date',
  twoDigitYear: 'is not a date: write the year with four digits',
  notMonthFirst: 'is not a date: dates are read month first',
  notYesNo: 'is not yes or no',
  notChoice: 'is not one of the choices',
  importedTable: 'Imported table',     // a new table's name when the file's name leaves nothing usable
  sourceChanged: 'The file was read again since this page was opened. Look over the matches and press Check again.',
  checkedSince: 'This file was checked again since, perhaps in another tab. Look over the matches and press Check again.',
  importing: 'This import is being added right now. Wait for it to finish.',
  separator: 'Choose commas, semicolons or tabs',
  choiceTooLong: `A value in this column is longer than ${IMPORT_LIMITS.maxChoiceChars} characters, so it can't be a choice list. Make it text.`,
  outOfSight: "Your role would not let you see this record once it was added, so it can't be imported",
  noChoices: 'This column has no values to make choices from. Choose another kind for it, or leave it out.',
  problemsTooLarge: 'There are too many lines with problems to put in one file. Match the columns so that fewer lines have problems, or split the file into smaller files.',
  notFindable: "its records can't be found by a name you can see",
  sheetText: `This sheet holds more text than can be imported at once (${IMPORT_LIMITS.sheetText / 1_048_576} MB). Split it into smaller files.`,
} as const;

/** How a CSV file was read, in words. */
export const SEPARATOR_TEXT: Record<CsvSeparator, string> = {
  ',': 'Values in this file are separated by commas.',
  ';': 'Values in this file are separated by semicolons.',
  '\t': 'Values in this file are separated by tabs.',
};

/** A new table's name already taken in its app, as the designer says it: `A table named "Deliveries" already exists`. */
export const tableNameTaken = (name: string): string => `A table named "${name}" already exists`;

/** A CSV cell longer than a spreadsheet's cell holds, on the line it starts on: `Line 1,234 has a cell longer than 32,767 characters. Shorten that cell and try again.` */
export const cellTooLong = (line: number): string =>
  `Line ${n(line)} has a cell longer than ${n(IMPORT_LIMITS.maxCellChars)} characters. Shorten that cell and try again.`;

/** `matches no record in Farm Units`; `matches 3 records in Farm Units`. */
export const linkProblem = (matches: number, tableName: string): string =>
  (matches === 0 ? `matches no record in ${tableName}` : `matches ${plural(matches, 'record', 'records')} in ${tableName}`);

/** A problem as one line: `Date "13/45/2025" is not a date`; with no cell, `Gross: This field is required`. */
export function problemText(p: ImportProblem): string {
  if (p.column === null) return p.message;
  return p.text === null ? `${p.column}: ${p.message}` : `${p.column} "${echoCell(p.text)}" ${p.message}`;
}

/** After a line's first `IMPORT_LIMITS.problemsPerLine` problems in the problem file: `and 3 more`. */
export const moreProblemsText = (count: number): string => `and ${n(count)} more`;
export const linesText = (lines: number): string => plural(lines, 'line', 'lines');
/** `3,988 lines are ready and 12 have problems.` */
export function checkedText(c: Pick<ImportCheck, 'ready' | 'problemLines'>): string {
  const ready = `${plural(c.ready, 'line is', 'lines are')} ready`;
  if (c.problemLines === 0) return `${ready}.`;
  return `${ready} and ${n(c.problemLines)} ${c.problemLines === 1 ? 'has' : 'have'} problems.`;
}
/** Only shown when there are more problems than `IMPORT_LIMITS.problemsShown`, so `shown` and `lines` are both more than one. */
export const firstProblemsText = (shown: number, lines: number): string =>
  `Showing the first ${n(shown)} problems. The file of problem lines has all ${n(lines)} lines.`;
export const roundedText = (count: number): string =>
  `${plural(count, 'number', 'numbers')} had more than 6 decimal places and ${count === 1 ? 'was' : 'were'} rounded to 6.`;
/** On the check page when records added to the table can set off its automations: named to a person who designs the app, counted to anyone else. */
export const automationsText = (count: number, names: readonly string[]): string =>
  `Importing these lines can set off ${plural(count, 'automation', 'automations')}${names.length > 0 ? `: ${names.join(', ')}` : ''}.`;
export const importButtonText = (ready: number): string => `Import the ${plural(ready, 'ready record', 'ready records')}`;
export const addedText = (r: ImportResult): string => `${plural(r.added, 'record was', 'records were')} added to ${r.tableName}.`;
/** Under the fields of a table that take no column. */
export const cannotText = (name: string, why: string): string => `${name} can't be imported into: ${why}.`;
/** Beside Check when a required field has no column: every line would have a problem. */
export const requiredUnmatchedText = (names: readonly string[]): string =>
  `${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} required and ${names.length === 1 ? 'has' : 'have'} no column, so every line will have a problem.`;

/** `Column A`, `Column B` … `Column AA`: a column's name when the file gives none. A number that is not a whole number of 0 or more is read as 0. */
export function columnName(index: number): string {
  let i = (Number.isInteger(index) && index >= 0 ? index : 0) + 1;
  let letters = '';
  while (i > 0) {
    const at = (i - 1) % 26;
    letters = String.fromCharCode(65 + at) + letters;
    i = (i - 1 - at) / 26;
  }
  return `Column ${letters}`;
}

/** A name as two names are compared when columns are matched to fields: letters and digits only, in lower case. A name made only of signs gives '' : an empty key is never a match, not even to another empty key. */
export const matchKey = (name: string): string => name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** The fields of a table a column can be matched to, and why each of the others cannot, given the fields the person may not see or change. */
export function importableFields(
  fields: readonly FieldDef[], hidden: ReadonlySet<string>, readOnly: ReadonlySet<string>,
): { can: FieldDef[]; cannot: { name: string; why: string }[] } {
  const can: FieldDef[] = [];
  const cannot: { name: string; why: string }[] = [];
  for (const f of [...fields].sort((a, b) => a.position - b.position)) {
    if (hidden.has(f.id)) continue;
    if (f.type === 'lookup' || f.type === 'rollup' || f.type === 'formula') cannot.push({ name: f.name, why: IMPORT_MESSAGES.calculated });
    else if (f.type === 'autonumber') cannot.push({ name: f.name, why: IMPORT_MESSAGES.numbered });
    else if (f.type === 'attachment') cannot.push({ name: f.name, why: IMPORT_MESSAGES.files });
    else if (!isImportableType(f.type)) cannot.push({ name: f.name, why: IMPORT_MESSAGES.otherKind });
    else if (readOnly.has(f.id)) cannot.push({ name: f.name, why: IMPORT_MESSAGES.readOnly });
    else can.push(f);
  }
  return { can, cannot };
}
