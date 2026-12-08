import { IMPORT_LIMITS, IMPORT_MESSAGES, type ImportField } from '@shortline/shared/import';
import type { ImportCell } from '../src/import/cells.js';
import { checkName } from '../src/lib/common.js';
import { MAX_OPTION_LENGTH, MAX_OPTIONS } from '../src/schema/service.js';
import { KindGuess, firstLineIsNames, namedColumns, proposeMatch, proposeNewTable } from '../src/import/guess.js';

const text = (v: string): ImportCell => ({ t: 'text', v });
const guess = (values: (string | ImportCell)[]) => {
  const g = new KindGuess();
  for (const v of values) g.add(typeof v === 'string' ? text(v) : v);
  return g;
};
const field = (name: string, type: ImportField['type'], extra: Partial<ImportField> = {}): ImportField =>
  ({ id: `f_${name.toLowerCase().replaceAll(' ', '_')}`, name, type, required: false, options: null, link: null, ...extra });

test('a column\'s kind is guessed from all its values: a date, a number, a checkbox, a choice list or text', () => {
  expect(guess(['10/3/2025', '2025-10-04', '', '3 Oct 2025']).kind()).toBe('date');
  expect(guess(['1,250.50', '(40)', '$12', '']).kind()).toBe('number');
  expect(guess([{ t: 'number', v: '5' }, { t: 'number', v: '6.5' }]).kind()).toBe('number');
  expect(guess([{ t: 'date', v: '2025-10-03' }, null]).kind()).toBe('date');
  // A ticket or a zip code is text although every character is a digit; 1 and 0 alone are numbers, not ticks.
  expect(guess(['00123', '00124']).kind()).toBe('text');
  expect(guess(['98857', '99344', '98857']).kind()).toBe('number');
  expect(guess(['1', '0', '1', '1']).kind()).toBe('number');
  expect(guess(['yes', 'no', '', 'Y']).kind()).toBe('checkbox');
  expect(guess(['x', '', 'x', '1']).kind()).toBe('checkbox');
  expect(guess([{ t: 'bool', v: true }, { t: 'bool', v: false }]).kind()).toBe('checkbox');
  expect(guess(['Open', 'Done', 'open', 'Waiting', 'Done', 'Open']).kind()).toBe('choice');
  expect(guess(['Open', 'Done', 'open', 'Waiting', 'Done', 'Open']).choices()).toEqual(['Open', 'Done', 'Waiting']);
  expect(guess(['T-1', 'T-2', 'T-3', 'T-4']).kind()).toBe('text');
  expect(guess(Array.from({ length: 40 }, (_, i) => `Crop ${i % 13}`)).kind()).toBe('text');
  expect(guess(Array.from({ length: 40 }, (_, i) => `Crop ${i % 12}`)).kind()).toBe('choice');
  expect(guess(['10/3/2025', 'soon']).kind()).toBe('text');
  expect(guess([]).kind()).toBe('text');
  expect(guess([null, '  ']).kind()).toBe('text');
  expect(guess(Array.from({ length: 101 }, (_, i) => `v${i}`)).choices()).toBeNull();
  expect(guess(Array.from({ length: 100 }, (_, i) => `v${i}`)).choices()).toHaveLength(100);
});

test('a first line of text is names; a number or a day in it means the sheet starts with records; columns without a name get their letter', () => {
  expect(firstLineIsNames([text('Ticket'), text('Date'), null, text('Net (lb)')])).toBe(true);
  expect(firstLineIsNames([text('T-1001'), text('10/3/2025'), text('50120')])).toBe(false);
  expect(firstLineIsNames([text('T-1001'), { t: 'number', v: '5' }])).toBe(false);
  expect(firstLineIsNames([null, text(' ')])).toBe(false);
  expect(namedColumns([text(' Ticket '), null, text('Ticket'), text('ticket'), text('x'.repeat(90))], 6))
    .toEqual(['Ticket', 'Column B', 'Ticket 2', 'ticket 3', 'x'.repeat(80), 'Column F']);
  expect(namedColumns(null, 3)).toEqual(['Column A', 'Column B', 'Column C']);
});

test('columns are matched to fields by name whatever the capitals, spaces and punctuation, each field once; then a lone date, number or checkbox column to the lone field of its kind', () => {
  const fields = [field('Ticket', 'text'), field('Date', 'date'), field('Farm unit', 'link'), field('Truck', 'link'), field('Gross', 'number'), field('Tare', 'number'),
    field('Notes', 'text'), field('Paid', 'checkbox'), field('What to fix', 'text')];
  const columns = ['What to fix', 'Line in file', 'Ticket #', 'DATE', 'Farm Unit', 'truck', 'Gross', 'tare', 'Net', 'Settled', 'gross'];
  const kinds = ['text', 'number', 'text', 'date', 'choice', 'choice', 'number', 'number', 'number', 'checkbox', 'number'] as const;
  expect(proposeMatch(columns, kinds, fields).map((m) => [columns[m.column], m.fieldId, m.by])).toEqual([
    ['What to fix', null, null], ['Line in file', null, null], ['Ticket #', 'f_ticket', null], ['DATE', 'f_date', null], ['Farm Unit', 'f_farm_unit', null],
    ['truck', 'f_truck', null], ['Gross', 'f_gross', null], ['tare', 'f_tare', null], ['Net', null, null], ['Settled', 'f_paid', null], ['gross', null, null]]);
  // Two date columns for one date field left: neither is guessed.
  expect(proposeMatch(['Hauled', 'Paid on'], ['date', 'date'], [field('Date', 'date')]).map((m) => m.fieldId)).toEqual([null, null]);
  expect(proposeMatch(['Hauled', 'Weight'], ['date', 'number'], [field('Date', 'date'), field('Gross', 'number'), field('Tare', 'number')]).map((m) => m.fieldId)).toEqual(['f_date', null]);
  expect(proposeMatch([], [], fields)).toEqual([]);
});

test('a unit in brackets at the end of a name is set aside when columns are matched by name, on both sides, and never makes a wrong guess', () => {
  const ids = (columns: string[], fields: ImportField[]) => proposeMatch(columns, columns.map(() => 'text' as const), fields).map((m) => m.fieldId);
  const gross = field('Gross (lb)', 'number');
  expect(ids(['Gross'], [gross])).toEqual(['f_gross_(lb)']);
  expect(ids(['gross (LB)'], [gross])).toEqual(['f_gross_(lb)']);
  // Another unit is still the same quantity by name: proposed, and the person can change it.
  expect(ids(['Gross (kg)'], [gross])).toEqual(['f_gross_(lb)']);
  expect(ids(['Net hauled'], [field('Net hauled (lb)', 'number')])).toEqual(['f_net_hauled_(lb)']);
  expect(ids(['Area'], [field('Area (acres)', 'number')])).toEqual(['f_area_(acres)']);
  // Two fields the column would match without their units: none is proposed.
  expect(ids(['Weight'], [field('Weight (lb)', 'number'), field('Weight (kg)', 'number')])).toEqual([null]);
  // A field named exactly as the column wins over one that matches only without its unit, whichever comes first, in any column order.
  expect(ids(['Gross'], [gross, field('Gross', 'number')])).toEqual(['f_gross']);
  expect(ids(['Gross (lb)'], [field('Gross', 'number'), gross])).toEqual(['f_gross_(lb)']);
  expect(ids(['Gross', 'Gross (lb)'], [gross])).toEqual([null, 'f_gross_(lb)']);
  // Nothing is left of a name that is all brackets, so it is compared whole; one trailing part only; brackets inside a name stay.
  expect(ids(['Net (lb)'], [field('(lb)', 'number')])).toEqual([null]);
  expect(ids(['(lb)'], [field('(lb)', 'number')])).toEqual(['f_(lb)']);
  expect(ids(['Gross'], [field('Gross ()', 'number')])).toEqual(['f_gross_()']);
  expect(ids(['Tare (scale 2)'], [field('Tare (scale 2) (lb)', 'number')])).toEqual(['f_tare_(scale_2)_(lb)']);
  expect(ids(['Tare'], [field('Tare (scale 2) (lb)', 'number')])).toEqual([null]);
  expect(ids(['Tank level'], [field('Tank (front) level', 'number')])).toEqual([null]);
  expect(ids(['Tank front level'], [field('Tank (front) level', 'number')])).toEqual(['f_tank_(front)_level']);
});

test('a new table is offered under the file\'s name, a field for each column with its guessed kind, names made usable and different', () => {
  expect(proposeNewTable('Deliveries 2025.xlsx', ['Ticket', 'Date', 'Ticket', '', 'What to fix'], ['text', 'date', 'number', 'choice', 'text'])).toEqual({
    name: 'Deliveries 2025',
    fields: [
      { column: 0, skip: false, name: 'Ticket', kind: 'text' }, { column: 1, skip: false, name: 'Date', kind: 'date' }, { column: 2, skip: false, name: 'Ticket 2', kind: 'number' },
      { column: 3, skip: false, name: 'Column D', kind: 'choice' }, { column: 4, skip: true, name: 'What to fix', kind: 'text' }] });
  expect(proposeNewTable('.csv', ['a'], ['text']).name).toBe('Imported table');
  expect(proposeNewTable(`${'x'.repeat(120)}.csv`, ['a'], ['text']).name).toBe('x'.repeat(80));
});

test('names from a first line are names a person could type: line breaks and control characters cleaned, cut so that a numbered one still fits, each passing the designer\'s rule', () => {
  expect(namedColumns([text('Net\n(lb)'), text('a\u0007b')], 2)).toEqual(['Net (lb)', 'ab']);
  expect(namedColumns([text('x'.repeat(90)), text('x'.repeat(90))], 2)).toEqual(['x'.repeat(80), `${'x'.repeat(78)} 2`]);
  expect(namedColumns([text(`${'x'.repeat(79)}\u{1F69C}`)], 1)).toEqual(['x'.repeat(79)]);
  expect(namedColumns([text('\t\u0001'), text("'=Total"), text('Gross\r\n\t(lb)'), text('a\ud800b')], 4)).toEqual(['Column A', '=Total', 'Gross (lb)', 'ab']);
  const nasty = ['Ticket', 'ticket', 'TICKET', '\u0000', 'é'.repeat(85), 'é'.repeat(85), 'Column B', '', '\udc00', ' a\u2028b '];
  const table = proposeNewTable('loads\u0007 2025\n.csv', nasty, nasty.map(() => 'text'));
  expect(table.name).toBe('loads 2025');
  expect(checkName(table.name, 'Table')).toEqual({ name: table.name });
  const names = table.fields.map((f) => f.name);
  expect(names).toEqual(['Ticket', 'ticket 2', 'TICKET 3', 'Column D', 'é'.repeat(80), `${'é'.repeat(78)} 2`, 'Column B', 'Column H', 'Column I', 'a b']);
  for (const n of names) expect(checkName(n, 'Field')).toEqual({ name: n });
  expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(names.length);
});

test('a choice list is guessed only from values the designer would take; values are counted as the designer compares them', () => {
  expect(guess(['Open', 'OPEN', 'open', 'Done', 'done', 'DONE']).choices()).toEqual(['Open', 'Done']);
  expect(guess([' Open ', 'Open', "'-x", '-x']).choices()).toEqual(['Open', '-x']);
  const long = 'L'.repeat(81);
  expect(guess([long, long, 'a', 'a']).kind()).toBe('text');
  expect(guess(['L'.repeat(80), 'L'.repeat(80), 'a', 'a']).kind()).toBe('choice');
  // A column of many values keeps no more than it needs to say so.
  const many = guess(Array.from({ length: 50_000 }, (_, i) => `v${i}`));
  expect([many.choices(), many.kind()]).toEqual([null, 'text']);
  expect(guess(["'00123", "'00124"]).kind()).toBe('text');
  expect(guess(['0', '0.5', '0']).kind()).toBe('number');
  expect(guess(['10/3/25', '10/4/25']).kind()).toBe('text');
});

test('a first line is names only when every cell it has is text that is not a number or a date', () => {
  expect(firstLineIsNames([text('Ticket'), text('2025')])).toBe(false);
  expect(firstLineIsNames([text('Ticket'), { t: 'bool', v: true }])).toBe(false);
  expect(firstLineIsNames([text('Ticket'), { t: 'date', v: '2025-10-03' }])).toBe(false);
  expect(firstLineIsNames([text('Paid'), text('Yes'), text('Notes')])).toBe(true);
  expect(firstLineIsNames([])).toBe(false);
});

test('no column is matched by an empty key, by a problem file\'s column, or to a field of a kind this code does not know', () => {
  expect(proposeMatch(['###', '???'], ['text', 'text'], [field('#', 'text'), field('?', 'text')]).map((m) => m.fieldId)).toEqual([null, null]);
  expect(proposeMatch(['line in file', 'WHAT TO FIX'], ['number', 'text'], [field('Line in file', 'number'), field('What to fix', 'text')]).map((m) => m.fieldId))
    .toEqual([null, null]);
  const person = field('Driver', 'user' as ImportField['type']);
  expect(proposeMatch(['Driver', 'Hauled'], ['text', 'date'], [person, field('Date', 'date')]).map((m) => m.fieldId)).toEqual([null, 'f_date']);
  expect(proposeMatch(['Ticket'], [], [field('Ticket', 'text')])).toEqual([{ column: 0, fieldId: 'f_ticket', by: null }]);
  expect(proposeMatch(['Farm', 'Hauled'], ['text', 'date'], [field('Farm', 'link', { link: { tableName: 'Farms', by: [{ fieldId: null, name: 'Its name' }] } })]))
    .toEqual([{ column: 0, fieldId: 'f_farm', by: null }, { column: 1, fieldId: null, by: null }]);
  // A link whose records' name is hidden from the importer offers no `Its name`: its text is proposed as naming the first way it offers.
  expect(proposeMatch(['Farm'], ['text'], [field('Farm', 'link', { link: { tableName: 'Farms', by: [{ fieldId: 'f_code', name: 'Code' }, { fieldId: 'f_name', name: 'Name' }] } })]))
    .toEqual([{ column: 0, fieldId: 'f_farm', by: 'f_code' }]);
  expect(proposeNewTable('a.csv', ['x', 'y'], ['text', 'user' as 'text']).fields.map((f) => f.kind)).toEqual(['text', 'text']);
});

test('the guess keeps the designer\'s own limits for a choice list, and names a table with nothing usable in the shared words', () => {
  expect(MAX_OPTIONS).toBe(IMPORT_LIMITS.maxChoices);
  expect(MAX_OPTION_LENGTH).toBe(IMPORT_LIMITS.maxChoiceChars);
  const long = 'L'.repeat(MAX_OPTION_LENGTH + 1);
  expect(guess([long, long, 'a', 'a']).kind()).toBe('text');
  expect(proposeNewTable('\u0007.csv', ['a'], ['text']).name).toBe(IMPORT_MESSAGES.importedTable);
});

test('where commas are not grouping, a number with a comma is not a number to the guess or to the first line', () => {
  const values = ['12,345', '1,250', '7,5'];
  const g = new KindGuess({ commaGroups: false });
  for (const v of values) g.add(text(v));
  expect([guess(['12,345', '1,250']).kind(), g.kind()]).toEqual(['number', 'text']);
  expect([firstLineIsNames([text('Net'), text('12,345')]), firstLineIsNames([text('Net'), text('12,345')], { commaGroups: false })]).toEqual([false, true]);
});
