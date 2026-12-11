import { expect, test } from 'vitest';
import { FILE_LIMITS } from '../src/files.js';
import {
  BY_RECORD_NAME, CSV_SEPARATORS, IMPORT_LIMITS, SEPARATOR_TEXT, NEW_FIELD_KINDS, NEW_FIELD_KIND_NAMES, IMPORT_MESSAGES, PROBLEM_COLUMNS, addedText, cannotText, checkedText, columnName, echoCell, firstProblemsText, importButtonText,
  automationsText, cellTooLong, importableFields, isImportableType, linesText, linkProblem, matchKey, problemText, moreProblemsText, requiredUnmatchedText, roundedText,
} from '../src/import.js';
import type { FieldDef, FieldType } from '../src/types.js';

test('the limits are stated once, and an import is kept exactly as long as an uploaded file waits', () => {
  expect(IMPORT_LIMITS).toEqual({
    maxFileBytes: 20_971_520, maxLines: 50_000, maxColumns: 200, sampleLines: 20, problemsShown: 100, keptPerPerson: 5, keptHours: 24, batch: 500,
    readsAtOnce: 2, readsPerAccount: 1, readMs: 20_000, maxSheetBytes: 268_435_456, maxStringsBytes: 33_554_432, maxPartBytes: 4_194_304, maxCellChars: 32_767, sheetText: 67_108_864, maxSheets: 100, maxChoices: 100, maxChoiceChars: 80,
    problemsPerLine: 5, choiceValues: 12 });
  expect(IMPORT_LIMITS.sheetText).toBe(64 * 1_048_576);
  expect(IMPORT_LIMITS.keptHours).toBe(FILE_LIMITS.pendingHours);
  expect(IMPORT_LIMITS.maxFileBytes).toBeLessThan(FILE_LIMITS.maxFileBytes);
});

test('a problem reads as the cell at fault and what is wrong with it; a long cell is cut; a problem with no cell names its field', () => {
  expect(problemText({ line: 17, column: 'Date', text: '13/45/2025', message: IMPORT_MESSAGES.notDate })).toBe('Date "13/45/2025" is not a date');
  expect(problemText({ line: 301, column: 'Farm Unit', text: 'North 4O', message: linkProblem(0, 'Farm Units') })).toBe('Farm Unit "North 4O" matches no record in Farm Units');
  expect(linkProblem(2, 'Trucks')).toBe('matches 2 records in Trucks');
  expect(problemText({ line: 2, column: 'Gross', text: null, message: 'This field is required' })).toBe('Gross: This field is required');
  expect(problemText({ line: 2, column: null, text: null, message: 'x' })).toBe('x');
  expect(echoCell('x'.repeat(41))).toBe(`${'x'.repeat(40)}…`);
  expect(echoCell('\u{1F69C}'.repeat(40))).toBe('\u{1F69C}'.repeat(40));
});

test('counts are worded for one and for many, grouped in threes', () => {
  expect(checkedText({ ready: 3988, problemLines: 12 })).toBe('3,988 lines are ready and 12 have problems.');
  expect(checkedText({ ready: 1, problemLines: 1 })).toBe('1 line is ready and 1 has problems.');
  expect(checkedText({ ready: 4000, problemLines: 0 })).toBe('4,000 lines are ready.');
  expect(checkedText({ ready: 0, problemLines: 3 })).toBe('0 lines are ready and 3 have problems.');
  expect(importButtonText(3988)).toBe('Import the 3,988 ready records');
  expect(importButtonText(1)).toBe('Import the 1 ready record');
  expect(addedText({ added: 3988, tableId: 't', tableName: 'Loads' })).toBe('3,988 records were added to Loads.');
  expect(addedText({ added: 1, tableId: 't', tableName: 'Loads' })).toBe('1 record was added to Loads.');
  expect(firstProblemsText(100, 212)).toBe('Showing the first 100 problems. The file of problem lines has all 212 lines.');
  expect(roundedText(1)).toBe('1 number had more than 6 decimal places and was rounded to 6.');
  expect(roundedText(3)).toBe('3 numbers had more than 6 decimal places and were rounded to 6.');
  expect(automationsText(1, ['Add a load to its farm unit\'s inventory'])).toBe('Importing these lines can set off 1 automation: Add a load to its farm unit\'s inventory.');
  expect(automationsText(2, ['Add net to inventory', 'Tell the office'])).toBe('Importing these lines can set off 2 automations: Add net to inventory, Tell the office.');
  expect(automationsText(1, [])).toBe('Importing these lines can set off 1 automation.');
  expect(automationsText(3, [])).toBe('Importing these lines can set off 3 automations.');
  expect(requiredUnmatchedText(['Farm unit', 'Truck'])).toBe('Farm unit, Truck are required and have no column, so every line will have a problem.');
  expect(requiredUnmatchedText(['Truck'])).toBe('Truck is required and has no column, so every line will have a problem.');
  expect(cannotText('Net', IMPORT_MESSAGES.calculated)).toBe("Net can't be imported into: it is calculated.");
});

test('a column with no name is named by its letter, and names are compared by their letters and digits alone', () => {
  expect([0, 1, 25, 26, 27, 199].map(columnName)).toEqual(['Column A', 'Column B', 'Column Z', 'Column AA', 'Column AB', 'Column GR']);
  for (const name of ['Farm Unit', 'farm unit', ' FARM_UNIT ', 'Farm-unit:', 'ＦarmUnit']) expect(matchKey(name)).toBe('farmunit');
  expect(matchKey('Net (lb)')).toBe('netlb');
  expect(matchKey('Café')).toBe('café');
  expect(matchKey('Line in file')).toBe(matchKey(PROBLEM_COLUMNS.line));
});

test('plain fields and links take a column; calculated fields, files, read-only fields and any kind not known here are named with their reason; hidden fields are not named at all', () => {
  const field = (id: string, type: string, position: number): FieldDef =>
    ({ id, tableId: 't', name: id, type: type as FieldType, required: false, position, options: null, config: null });
  const fields = [field('Photo', 'attachment', 9), field('Ticket', 'text', 0), field('Unit', 'link', 1), field('Net', 'formula', 2), field('Loads', 'rollup', 3),
    field('Plate', 'lookup', 4), field('Secret', 'number', 5), field('Locked', 'date', 6), field('Driver', 'user', 7), field('Paid', 'checkbox', 8)];
  const { can, cannot } = importableFields(fields, new Set(['Secret']), new Set(['Locked']));
  expect(can.map((f) => f.id)).toEqual(['Ticket', 'Unit', 'Paid']);
  expect(cannot).toEqual([
    { name: 'Net', why: 'it is calculated' }, { name: 'Loads', why: 'it is calculated' }, { name: 'Plate', why: 'it is calculated' },
    { name: 'Locked', why: "you can't change this field" }, { name: 'Driver', why: "this kind of field can't be imported into" },
    { name: 'Photo', why: "files can't be imported" }]);
  expect(['text', 'number', 'date', 'checkbox', 'choice', 'link', 'lookup', 'rollup', 'formula', 'attachment', 'user'].filter((t) => isImportableType(t as FieldType)))
    .toEqual(['text', 'number', 'date', 'checkbox', 'choice', 'link']);
});

test('every message a person sees is worded here', () => {
  expect(IMPORT_MESSAGES).toEqual({
    kind: 'Choose a .csv or .xlsx file. An .xls, Numbers or Google Sheets file must be saved as .xlsx or CSV first.',
    tooLarge: 'That file is larger than 20 MB. Split it into smaller files, or save it as CSV.',
    empty: 'That file is empty. Choose a file that holds your records.',
    noFile: 'Choose a file to import',
    unreadable: "That file can't be read as a spreadsheet. Save it again as .xlsx or CSV and try again.",
    protected: 'That file is an older Excel workbook (.xls) or is protected by a password. Save it as .xlsx without a password and choose it again.',
    tooMuchText: 'That workbook holds more text than can be read. Save the sheet as CSV and import that.',
    tooManyLines: 'That sheet has more than 50,000 lines. Split it into smaller files.',
    tooManyColumns: "That sheet has more than 200 columns. Remove the columns you don't need and try again.",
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
    tooManyChoices: "This column has more than 100 different values, so it can't be a choice list. Make it text.",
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
    importedTable: 'Imported table',
    sourceChanged: 'The file was read again since this page was opened. Look over the matches and press Check again.',
    checkedSince: 'This file was checked again since, perhaps in another tab. Look over the matches and press Check again.',
    importing: 'This import is being added right now. Wait for it to finish.',
    separator: 'Choose commas, semicolons or tabs',
    choiceTooLong: "A value in this column is longer than 80 characters, so it can't be a choice list. Make it text.",
    outOfSight: "Your role would not let you see this record once it was added, so it can't be imported",
    noChoices: 'This column has no values to make choices from. Choose another kind for it, or leave it out.',
    problemsTooLarge: 'There are too many lines with problems to put in one file. Match the columns so that fewer lines have problems, or split the file into smaller files.',
    notFindable: "its records can't be found by a name you can see",
    sheetText: 'This sheet holds more text than can be imported at once (64 MB). Split it into smaller files.',
  });
  expect(PROBLEM_COLUMNS).toEqual({ line: 'Line in file', problem: 'What to fix' });
  expect(BY_RECORD_NAME).toBe('Its name');
  expect(NEW_FIELD_KINDS).toEqual(['text', 'number', 'date', 'checkbox', 'choice']);
  expect(NEW_FIELD_KIND_NAMES).toEqual({ text: 'Text', number: 'Number', date: 'Date', checkbox: 'Checkbox', choice: 'Choice list' });
});

test('the sentences that name a limit carry the limit', () => {
  expect(IMPORT_MESSAGES.tooLarge).toContain(`${IMPORT_LIMITS.maxFileBytes / 1024 / 1024} MB`);
  expect(IMPORT_MESSAGES.tooManyLines).toContain(IMPORT_LIMITS.maxLines.toLocaleString('en-US'));
  expect(IMPORT_MESSAGES.tooManyColumns).toContain(`more than ${IMPORT_LIMITS.maxColumns} columns`);
  expect(IMPORT_MESSAGES.tooManyChoices).toContain(`more than ${IMPORT_LIMITS.maxChoices} different values`);
  expect(IMPORT_MESSAGES.choiceTooLong).toContain(`longer than ${IMPORT_LIMITS.maxChoiceChars} characters`);
  expect(IMPORT_MESSAGES.sheetText).toContain(`(${IMPORT_LIMITS.sheetText / 1_048_576} MB)`);
  expect(cellTooLong(1)).toContain(`longer than ${IMPORT_LIMITS.maxCellChars.toLocaleString('en-US')} characters`);
});

test('wording functions at their edges', () => {
  expect(linesText(1)).toBe('1 line');
  expect(linesText(4000)).toBe('4,000 lines');
  expect(linkProblem(0, 'T')).toBe('matches no record in T');
  expect(linkProblem(1, 'T')).toBe('matches 1 record in T');
  expect(linkProblem(2, 'T')).toBe('matches 2 records in T');
  expect(linkProblem(1200, 'T')).toBe('matches 1,200 records in T');
  expect(cellTooLong(4)).toBe('Line 4 has a cell longer than 32,767 characters. Shorten that cell and try again.');
  expect(cellTooLong(1_234)).toBe('Line 1,234 has a cell longer than 32,767 characters. Shorten that cell and try again.');
  expect(firstProblemsText(100, 1212)).toBe('Showing the first 100 problems. The file of problem lines has all 1,212 lines.');
  expect([0, 25, 26, 199].map(columnName)).toEqual(['Column A', 'Column Z', 'Column AA', 'Column GR']);
  expect([-1, 1.5, Number.NaN].map(columnName)).toEqual(['Column A', 'Column A', 'Column A']);
});

test('a name of signs only has an empty key; a long cell is cut by what a reader sees, and a line break is a space', () => {
  expect(matchKey('---')).toBe('');
  const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
  expect(echoCell(family.repeat(40))).toBe(family.repeat(40));
  expect(echoCell(`${'e\u0301'.repeat(41)}`)).toBe(`${'e\u0301'.repeat(40)}…`);
  expect(echoCell('North\r\n4\nO\u2028x')).toBe('North 4 O x');
  expect(problemText({ line: 1, column: 'Notes', text: 'a\nb', message: 'is not a number' })).toBe('Notes "a b" is not a number');
});

test('a CSV file is read with commas, semicolons or tabs, and each is said in words', () => {
  expect(CSV_SEPARATORS).toEqual([',', ';', '\t']);
  expect(SEPARATOR_TEXT).toEqual({
    ',': 'Values in this file are separated by commas.',
    ';': 'Values in this file are separated by semicolons.',
    '\t': 'Values in this file are separated by tabs.',
  });
  expect(Object.keys(SEPARATOR_TEXT).sort()).toEqual([...CSV_SEPARATORS].sort());
});

test('the problems of a line past the ones said are counted, grouped in threes', () => {
  expect(moreProblemsText(1)).toBe('and 1 more');
  expect(moreProblemsText(3)).toBe('and 3 more');
  expect(moreProblemsText(1200)).toBe('and 1,200 more');
});
