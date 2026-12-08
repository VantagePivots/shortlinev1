import type { FieldDef, SummaryParts, SummaryResult, TableDef } from '@shortline/shared';
import { cellOf, listLines, numberCell, summaryLines, trimNumber, type ExportCell, type ExportRecord } from '../src/export/rows.js';

const text = (v: string): ExportCell => ({ t: 'text', v });
const number = (v: string): ExportCell => ({ t: 'number', v });
const EMPTY: ExportCell = { t: 'empty' };

test('a value becomes a cell by the kind of value its field holds', () => {
  expect([cellOf('Corn', 'text'), cellOf('', 'text'), cellOf(null, 'text'), cellOf('Open', 'choice')]).toEqual([text('Corn'), EMPTY, EMPTY, text('Open')]);
  expect([cellOf(true, 'checkbox'), cellOf(false, 'checkbox'), cellOf(null, 'checkbox')]).toEqual([text('Yes'), text('No'), EMPTY]);
  expect([cellOf({ id: '7', label: 'North 40' }, 'link'), cellOf(null, 'link')]).toEqual([text('North 40'), EMPTY]);
  expect([cellOf('2026-12-01', 'date'), cellOf('10000-01-01', 'date'), cellOf(null, 'date')]).toEqual([{ t: 'date', v: '2026-12-01' }, text('10000-01-01'), EMPTY]);
  const file = (name: string) => ({ id: 'f', name, size: 1, contentType: 'image/jpeg', hasThumb: true });
  expect([cellOf([file('ticket 1.jpg'), file('=cmd.pdf')], 'attachment'), cellOf([], 'attachment')]).toEqual([text('ticket 1.jpg; =cmd.pdf'), EMPTY]);
});

test('a number is written as the decimal text it is; one of more than 15 significant digits is written as its digits, so none is lost', () => {
  expect(['1250.500000', '30000.000000', '0.000000', '-0.100000', '1250', '0.000001'].map(trimNumber)).toEqual(['1250.5', '30000', '0', '-0.1', '1250', '0.000001']);
  expect([numberCell('1250.500000'), numberCell('-0.000001'), numberCell(null), numberCell('')]).toEqual([number('1250.5'), number('-0.000001'), EMPTY, EMPTY]);
  // Fifteen digits are a number; sixteen are not, wherever the point is. Zeros before the first digit that counts do not count.
  expect([numberCell('999999999999999'), numberCell('123456789012345.000000'), numberCell('0.000123456789012345')].map((c) => c.t)).toEqual(['number', 'number', 'number']);
  expect([numberCell('1234567890123456'), numberCell('999999999999999.999999'), numberCell('-44000000530810539.62'), numberCell('1234567890.123456')])
    .toEqual([{ t: 'digits', v: '1234567890123456' }, { t: 'digits', v: '999999999999999.999999' }, { t: 'digits', v: '-44000000530810539.62' }, { t: 'digits', v: '1234567890.123456' }]);
  expect(cellOf('1250.500000', 'number')).toEqual(number('1250.5'));
});

test('trailing zeros come off in one pass from the end, however many there are: no pattern is run over the text, and each character at its end is looked at once', () => {
  const zeros = '0'.repeat(32_000);
  // A minus, a digit, a point and 32,000 zeros; the same with a last digit that is not a zero; and a negative zero.
  const inputs = [`-1.${zeros}`, `-1.${zeros}1`, `-0.${zeros}`];
  const patterns = vi.spyOn(RegExp.prototype, 'exec');
  const looks = vi.spyOn(String.prototype, 'charCodeAt');
  let results: string[];
  let patternCalls: number;
  let lookCalls: number;
  try {
    results = inputs.map(trimNumber);
  } finally {
    patternCalls = patterns.mock.calls.length;
    lookCalls = looks.mock.calls.length;
    patterns.mockRestore();
    looks.mockRestore();
  }
  expect(results.map((r) => (r.length > 20 ? `${r.slice(0, 4)}…${r.slice(-2)} (${r.length})` : r)))
    .toEqual(['-1', `-1.0…01 (${zeros.length + 4})`, '0']);
  expect(patternCalls).toBe(0);
  // Each zero and the point of the first and third, and the last digit of the second, at most twice over.
  expect(lookCalls).toBeLessThanOrEqual(2 * (2 * zeros.length + 5));
  expect(['1250.500000', '30000.000000', '0.000000', '-0.100000', '1250', '0.000001', '0.', '-0.0', '100', '-.0', '.000'].map(trimNumber))
    .toEqual(['1250.5', '30000', '0', '-0.1', '1250', '0.000001', '0', '0', '100', '-', '']);
});

test('a person\'s cell is their name, and a summary grouped by a person writes the names', () => {
  const dana = '0b9d2c3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
  expect([cellOf({ id: dana, label: 'Dana Reyes' }, 'user'), cellOf({ id: dana, label: '=HYPERLINK("x")' }, 'user'), cellOf(null, 'user')])
    .toEqual([text('Dana Reyes'), text('=HYPERLINK("x")'), EMPTY]);
  const table: TableDef = { id: 't', appId: 'a', name: 'Work Orders', labelFieldId: null, fields: [field('who', 'Assigned To', 'user')] };
  const report: SummaryParts = { kind: 'summary', groups: [{ fieldId: 'who', bucket: null, dir: 'asc' }], values: [] };
  const result: SummaryResult = { kind: 'summary', truncated: false, total: { count: 3, values: [] }, groups: [
    { value: dana, label: 'Dana Reyes', count: 2, values: [], groups: null },
    { value: null, label: '(empty)', count: 1, values: [], groups: null },
  ] };
  expect(summaryLines(report, table, ['user'], result)).toEqual({
    header: ['Assigned To', 'Count'], rows: [[text('Dana Reyes'), number('2')], [EMPTY, number('1')]] });
});

const field = (id: string, name: string, type: FieldDef['type']): FieldDef => ({ id, tableId: 't', name, type, required: false, position: 0, options: null, config: null });

test('a list is its fields\' names, then one line for each record in the order the batches come in', async () => {
  const fields = [field('unit', 'Farm unit', 'link'), field('ticket', 'Ticket', 'text'), field('net', 'Net', 'number'), field('photo', 'Ticket photo', 'attachment')];
  const record = (id: string, values: ExportRecord['values']): ExportRecord => ({ id, values });
  const lines = listLines({ fields, kinds: ['link', 'text', 'number', 'attachment'], async* batches() {
    yield [record('1', { unit: { id: '7', label: 'North 40' }, ticket: 'T-1', net: '50000.100000', photo: [{ id: 'a', name: 'ticket.jpg', size: 1, contentType: 'image/jpeg', hasThumb: true }] })];
    yield [record('2', { unit: null, ticket: null, net: null, photo: [] })];
  } });
  const rows: ExportCell[][] = [];
  for await (const row of lines.rows) rows.push(row);
  expect([lines.header, rows]).toEqual([['Farm unit', 'Ticket', 'Net', 'Ticket photo'],
    [[text('North 40'), text('T-1'), number('50000.1'), text('ticket.jpg')], [EMPTY, EMPTY, EMPTY, EMPTY]]]);
});

test('a summary is its table: a column for each grouping, Count, each value by its words; one line for each innermost group and no grand total', () => {
  const table: TableDef = { id: 't', appId: 'a', name: 'Loads', labelFieldId: null, fields: [field('unit', 'Farm unit', 'link'), field('date', 'Date', 'date'), field('net', 'Net', 'number')] };
  const report: SummaryParts = { kind: 'summary', groups: [{ fieldId: 'unit', bucket: null, dir: 'asc' }, { fieldId: 'date', bucket: 'day', dir: 'asc' }],
    values: [{ fieldId: 'net', fn: 'sum' }, { fieldId: 'net', fn: 'avg' }], chart: { type: 'line', value: 1 } };
  const result: SummaryResult = { kind: 'summary', truncated: false, total: { count: 4, values: ['180999.8', '45249.95'] }, groups: [
    { value: '1', label: 'North 40', count: 3, values: ['150000.3', '50000.1'], groups: [
      { value: '2026-12-01', label: '2026-12-01', count: 2, values: ['99000.3', '49500.15'], groups: null },
      { value: null, label: '(empty)', count: 1, values: ['51000', null], groups: null }] },
    { value: null, label: '(empty)', count: 1, values: ['44000000530810539.62', '30999.5'], groups: [
      { value: '2026-12-02', label: '2026-12-02', count: 1, values: ['44000000530810539.62', '30999.5'], groups: null }] },
  ] };
  expect(summaryLines(report, table, ['link', 'date'], result)).toEqual({
    header: ['Farm unit', 'Date', 'Count', 'Sum of Net', 'Average of Net'],
    rows: [
      [text('North 40'), { t: 'date', v: '2026-12-01' }, number('2'), number('99000.3'), number('49500.15')],
      [text('North 40'), EMPTY, number('1'), number('51000'), EMPTY],
      [EMPTY, { t: 'date', v: '2026-12-02' }, number('1'), { t: 'digits', v: '44000000530810539.62' }, number('30999.5')],
    ] });
  // One grouping, by month and by a number: a month is written by its name, a number as a number.
  const months: SummaryResult = { ...result, groups: [{ value: '2026-12-01', label: 'December 2026', count: 4, values: ['1', '1'], groups: null }] };
  expect(summaryLines({ ...report, groups: [{ fieldId: 'date', bucket: 'month', dir: 'asc' }] }, table, ['date'], months).rows[0]!.slice(0, 2)).toEqual([text('December 2026'), number('4')]);
  const numbers: SummaryResult = { ...result, groups: [{ value: '1250.5', label: '1250.5', count: 4, values: ['1', '1'], groups: null }] };
  expect(summaryLines({ ...report, groups: [{ fieldId: 'net', bucket: null, dir: 'asc' }] }, table, ['number'], numbers).rows[0]![0]).toEqual(number('1250.5'));
});
