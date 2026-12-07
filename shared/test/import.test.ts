import { expect, test } from 'vitest';
import { FILE_LIMITS } from '../src/files.js';
import {
  IMPORT_LIMITS, IMPORT_MESSAGES, PROBLEM_COLUMNS, addedText, cannotText, checkedText, columnName, echoCell, firstProblemsText, importButtonText,
  importableFields, isImportableType, linkProblem, matchKey, problemText, requiredUnmatchedText, roundedText,
} from '../src/import.js';
import type { FieldDef, FieldType } from '../src/types.js';

test('the limits are stated once, and an import is kept exactly as long as an uploaded file waits', () => {
  expect(IMPORT_LIMITS).toEqual({
    maxFileBytes: 20_971_520, maxLines: 50_000, maxColumns: 200, sampleLines: 20, problemsShown: 100, keptPerPerson: 5, keptHours: 24, batch: 500,
    readsAtOnce: 2, maxSheetBytes: 268_435_456, maxStringsBytes: 33_554_432, maxPartBytes: 4_194_304, maxCellChars: 32_767, maxSheets: 100, choiceValues: 12 });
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
