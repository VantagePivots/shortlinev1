import { IMPORT_LIMITS, IMPORT_MESSAGES as M } from '@shortline/shared/import';
import { guarded, unguarded } from '../src/export/csv.js';
import { cellText, isBlankLine, plainText, type ImportCell } from '../src/import/cells.js';
import { plainDecimal, readCheckbox, readChoice, readDate, readNumber, readText, roundDecimal } from '../src/import/values.js';

const text = (v: string): ImportCell => ({ t: 'text', v });
const ok = (value: string | boolean | null, note?: 'monthFirst' | 'rounded') => (note ? { ok: true, value, note } : { ok: true, value });
const no = (reason: string) => ({ ok: false, reason });

test('text is unguarded: what the export guarded comes back as it was, and nothing else loses an apostrophe', () => {
  for (const v of ['=HYPERLINK("http://example.com","Click")', '+1 509 555 0100', '-120', '@home', '\tindented', 'plain', "'tis", '']) {
    expect(unguarded(guarded(v))).toBe(v);
  }
  expect(readText(text("  '=1+1 "))).toEqual(ok('=1+1'));
  expect(readText(text("'tis the season"))).toEqual(ok("'tis the season"));
  expect(readText(text('  T-1001\t'))).toEqual(ok('T-1001'));
  expect([readText(text('   ')), readText(null)]).toEqual([ok(null), ok(null)]);
  expect([readText({ t: 'number', v: '10432' }), readText({ t: 'date', v: '2025-10-03' }), readText({ t: 'bool', v: true })]).toEqual([ok('10432'), ok('2025-10-03'), ok('Yes')]);
  expect([cellText({ t: 'bool', v: false }), cellText(null), cellText(text(' x ')), plainText(text(" '-5 "))]).toEqual(['No', '', ' x ', '-5']);
  expect([isBlankLine([null, text('  ')]), isBlankLine([null, { t: 'number', v: '0' }]), isBlankLine([])]).toEqual([true, false, true]);
});

test('numbers: separators, brackets, signs and percent are read; more than 6 decimal places are rounded by their digits; anything else is a problem', () => {
  const read: [string, string][] = [
    ['1250.5', '1250.5'], [' 1,250.50 ', '1250.50'], ['(1,250.50)', '-1250.50'], ['-$1,250', '-1250'], ['$-1,250', '-1250'], ['$ 1250', '1250'], ['1250 $', '1250'],
    ['€12', '12'], ['15%', '15'], ['15 %', '15'], ['.5', '0.5'], ['5.', '5'], ['-0', '0'], ['007', '7'], ['0', '0'], ['−120', '-120'], ["'-120", '-120'],
    ['123,456,789,012,345', '123456789012345'], ['1,234,567.891', '1234567.891'], ['($5)', '-5'],
  ];
  for (const [typed, value] of read) expect([typed, readNumber(text(typed))]).toEqual([typed, ok(value)]);
  for (const typed of ['1,25', '1.234,56', '12 345', '1e5', '--5', '1.2.3', 'heavy', '(5', '5)', '$', '%', '1,2345', ',123', '-', '5-', '$$5', 'N/A']) {
    expect([typed, readNumber(text(typed))]).toEqual([typed, no(M.notNumber)]);
  }
  for (const typed of ['1234567890123456', "'12345678901234567890", '1,234,567,890,123,456.5']) expect([typed, readNumber(text(typed))]).toEqual([typed, no(M.numberTooLong)]);
  expect(readNumber(text('0.1234567'))).toEqual(ok('0.123457', 'rounded'));
  expect(readNumber(text('0.9999995'))).toEqual(ok('1', 'rounded'));
  expect(readNumber(text('-2.0000005'))).toEqual(ok('-2.000001', 'rounded'));
  expect(readNumber(text('-0.0000004'))).toEqual(ok('0', 'rounded'));
  expect(readNumber(text('999999999999999.9999995'))).toEqual(no(M.numberTooLong));
  expect(readNumber(text('26543.333333333332'))).toEqual(ok('26543.333333', 'rounded'));
  expect([roundDecimal('1.5', 6), roundDecimal('1.2345675', 6), roundDecimal('-1.2345665', 6), roundDecimal('9.9999999', 2)]).toEqual([null, '1.234568', '-1.234567', '10']);
  // A number cell is its text; a day and a yes/no are not numbers; nothing is nothing.
  expect([readNumber({ t: 'number', v: '80000.1' }), readNumber({ t: 'number', v: '0.00000015' }), readNumber(null), readNumber(text(' '))])
    .toEqual([ok('80000.1'), ok('0', 'rounded'), ok(null), ok(null)]);
  expect([readNumber({ t: 'date', v: '2025-10-03' }), readNumber({ t: 'bool', v: true })]).toEqual([no(M.notNumber), no(M.notNumber)]);
  // A spreadsheet's doubles are named by their shortest decimal text, never with an exponent.
  expect([80000.100000000006, 1.5e-7, 1e21, 123456789012345680000, -0, 0.1 + 0.2, 5e-324].map(plainDecimal))
    .toEqual(['80000.1', '0.00000015', '1000000000000000000000', '123456789012345680000', '0', '0.30000000000000004', `0.${'0'.repeat(323)}5`]);
  expect([plainDecimal(NaN), plainDecimal(Infinity)]).toEqual([null, null]);
});

test('dates: ISO, month first, month names; a year of two digits, a day that is none, and a date written day first are each a problem in their own words', () => {
  const day = '2025-10-03';
  for (const typed of ['2025-10-03', '2025/10/03', '2025-10-03T14:30:00Z', '2025-10-03 14:30', '2025-10-03T00:00:00.000-07:00']) expect([typed, readDate(text(typed))]).toEqual([typed, ok(day)]);
  for (const typed of ['10/3/2025', '10/03/2025', '10-3-2025', '10/3/2025 2:30 PM', '10/3/2025 14:30:00']) expect([typed, readDate(text(typed))]).toEqual([typed, ok(day, 'monthFirst')]);
  expect(readDate(text('03/04/2025'))).toEqual(ok('2025-03-04', 'monthFirst'));
  expect(readDate(text('12/31/2025'))).toEqual(ok('2025-12-31', 'monthFirst'));
  for (const typed of ['3 Oct 2025', '03 October 2025', '3-Oct-2025', 'Oct 3, 2025', 'October 3 2025', 'Oct. 3, 2025', 'oct 3 2025', '3 OCT 2025']) {
    expect([typed, readDate(text(typed))]).toEqual([typed, ok(day)]);
  }
  expect(readDate(text('2/29/2024'))).toEqual(ok('2024-02-29', 'monthFirst'));
  for (const typed of ['13/45/2025', '2/30/2025', '2/29/2025', '2025-13-01', '0000-01-01', '10.03.2025', 'yesterday', '45933', '10/3', 'Octember 3 2025', '32 Oct 2025', '2025-10-3x']) {
    expect([typed, readDate(text(typed))]).toEqual([typed, no(M.notDate)]);
  }
  for (const typed of ['10/3/25', '3-Oct-25', 'Oct 3, 25', '10-03-25']) expect([typed, readDate(text(typed))]).toEqual([typed, no(M.twoDigitYear)]);
  for (const typed of ['25/12/2025', '13/1/2025', '31-12-2025']) expect([typed, readDate(text(typed))]).toEqual([typed, no(M.notMonthFirst)]);
  expect([readDate({ t: 'date', v: day }), readDate(null), readDate(text('  '))]).toEqual([ok(day), ok(null), ok(null)]);
  expect([readDate({ t: 'number', v: '45933' }), readDate({ t: 'bool', v: true }), readDate({ t: 'date', v: '10000-01-01' })]).toEqual([no(M.notDate), no(M.notDate), no(M.notDate)]);
});

test('checkboxes and choices: the words an office uses for yes and no; a choice by its name whatever its capitals, and never a new one', () => {
  for (const typed of ['yes', 'Y', 'TRUE', 'x', 'X', '1', ' Yes ']) expect([typed, readCheckbox(text(typed))]).toEqual([typed, ok(true)]);
  for (const typed of ['no', 'N', 'False', '0', '', '  ']) expect([typed, readCheckbox(text(typed))]).toEqual([typed, ok(false)]);
  for (const typed of ['maybe', '2', 'yes please', '-']) expect([typed, readCheckbox(text(typed))]).toEqual([typed, no(M.notYesNo)]);
  expect([readCheckbox(null), readCheckbox({ t: 'bool', v: true }), readCheckbox({ t: 'number', v: '1' }), readCheckbox({ t: 'number', v: '0' })]).toEqual([ok(false), ok(true), ok(true), ok(false)]);
  expect([readCheckbox({ t: 'number', v: '2' }), readCheckbox({ t: 'date', v: '2025-10-03' })]).toEqual([no(M.notYesNo), no(M.notYesNo)]);
  const options = ['Open', 'Waiting', 'Done'];
  expect([readChoice(text('open'), options), readChoice(text(' DONE '), options), readChoice(text(''), options), readChoice(null, options)])
    .toEqual([ok('Open'), ok('Done'), ok(null), ok(null)]);
  expect([readChoice(text('Opne'), options), readChoice(text('Open, Done'), options), readChoice({ t: 'number', v: '1' }, options)]).toEqual([no(M.notChoice), no(M.notChoice), no(M.notChoice)]);
  expect(readChoice({ t: 'number', v: '2' }, ['1', '2'])).toEqual(ok('2'));
});

test('the hard inputs: each number gives what the stated rules give, and digits are ASCII only', () => {
  const read: [string, string][] = [
    ['1,234.50', '1234.50'], ['(1,234.50)', '-1234.50'], ['-$5', '-5'], ['$-5', '-5'], ['5%', '5'], ['.5', '0.5'], ['5.', '5'], ['00123', '123'],
    ['-.5', '-0.5'], ['000.5', '0.5'], ['-0.00', '0.00'], ['( 5 )', '-5'], ['£ -3', '-3'], ['- 5', '-5'], ['1,234.', '1234'],
  ];
  for (const [typed, value] of read) expect([typed, readNumber(text(typed))]).toEqual([typed, ok(value)]);
  // A plus sign, an exponent, a decimal comma, a space between digits, another script's digits, and the words a program writes for no number.
  for (const typed of ['1.234,50', '1 234', '1e5', '١٢٣', 'NaN', 'Infinity', '-Infinity', '+-5', '-+5', '$5$', '(-5)', '-(5)', '(5)%', '0x1F', '5 5', '.']) {
    expect([typed, readNumber(text(typed))]).toEqual([typed, no(M.notNumber)]);
  }
  expect(readNumber(text('12345678901234567890'))).toEqual(no(M.numberTooLong));
  // Leading zeros are not digits of the number; 15 digits before the point is the most, counted after rounding.
  expect(readNumber(text('0000000000000001'))).toEqual(ok('1'));
  expect(readNumber(text('999,999,999,999,999.25'))).toEqual(ok('999999999999999.25'));
  expect(readNumber(text('999999999999999.4999995'))).toEqual(ok('999999999999999.5', 'rounded'));
  // Many decimal places are rounded by their digits, not by a double, so nothing past the 6th place leaks in.
  expect(readNumber(text(`1.${'9'.repeat(400)}`))).toEqual(ok('2', 'rounded'));
  expect(readNumber(text('0.1000004'))).toEqual(ok('0.1', 'rounded'));
  expect(readNumber({ t: 'number', v: '1e5' })).toEqual(no(M.notNumber));
  expect(readNumber({ t: 'number', v: '-0' })).toEqual(ok('0'));
  expect([roundDecimal('abc', 2), roundDecimal('1.234', -1), roundDecimal('1.234', 1.5), roundDecimal('.', 0), roundDecimal('-.25', 1), roundDecimal('007.5', 0)])
    .toEqual([null, null, null, null, '-0.3', '8']);
});

test('the hard inputs: each date gives what the stated rules give; a time after a date is a real time or the cell is no date', () => {
  expect(readDate(text('2025-02-30'))).toEqual(no(M.notDate));
  expect(readDate(text('2/30/2025'))).toEqual(no(M.notDate));
  expect(readDate(text('13/45/2025'))).toEqual(no(M.notDate));
  expect(readDate(text('1/2/25'))).toEqual(no(M.twoDigitYear));
  expect(readDate(text('3-Jan-2025'))).toEqual(ok('2025-01-03'));
  expect(readDate(text('Jan 3, 2025'))).toEqual(ok('2025-01-03'));
  expect(readDate(text('May 3 2025'))).toEqual(ok('2025-05-03'));
  // The year-first form takes a month and a day of one digit too: it is never ambiguous.
  expect(readDate(text('2025-1-3'))).toEqual(ok('2025-01-03'));
  expect(readDate(text('1/2/2025 14:30'))).toEqual(ok('2025-01-02', 'monthFirst'));
  expect(readDate(text('1/2/2025 2:30 PM'))).toEqual(ok('2025-01-02', 'monthFirst'));
  for (const typed of ['2025-10-03T14:30+0530', '2025-10-03 14:30Z', '2025/10/03 2:30pm', '2025-10-03T23:59:59.5', '2025-10-03 12:00 AM', '3 Oct. 2025']) {
    expect([typed, readDate(text(typed))]).toEqual([typed, ok('2025-10-03')]);
  }
  for (const typed of ['10/3/2025 noon', '10/3/2025 garbage', '10/3/2025 13:30 PM', '10/3/2025 0:30 AM', '2025-10-03T24:00', '2025-10-03T10:60', '2025-10-03T10:30:61',
    '2025-10-03T10:30+2400', '2025-10-03T10', '2025-10-03 14:30 Z', '10/3/2025T14:30', '10/3-2025', '2025-10/03', '0/3/2025', '10/0/2025',
    '3 Oct 2025 14:30', '10/3/02025', '10/3/025']) {
    expect([typed, readDate(text(typed))]).toEqual([typed, no(M.notDate)]);
  }
});

test('every reader answers every text with a value or a stated problem: never a throw, never NaN, never a number that lost digits or a day that is none', () => {
  const reasons = new Set<string>(Object.values(M));
  const pieces = ['0', '1', '9', '12', '31', '2025', '.', ',', '-', '\u2212', '(', ')', '$', '%', ' ', '/', ':', 'T', 'Z', 'PM', 'Oct', 'x', "'", '=', 'e', '\t', '\n', '\u00a0', '"'];
  let seed = 7;
  const next = (n: number): number => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed % n;
  };
  for (let i = 0; i < 20_000; i += 1) {
    // Now and then one piece runs long, up to a cell's limit, so that a pattern that backtracks would show.
    const long = i % 100 === 0 ? (pieces[next(pieces.length)] ?? ' ').repeat(1 + next(IMPORT_LIMITS.maxCellChars / 4)) : '';
    const typed = (Array.from({ length: 1 + next(8) }, () => pieces[next(pieces.length)]).join('') + long + (pieces[next(pieces.length)] ?? '')).slice(0, IMPORT_LIMITS.maxCellChars);
    for (const read of [readText, readNumber, readDate, readCheckbox, (c: ImportCell) => readChoice(c, ['Open'])]) {
      const r = read(text(typed));
      if (!r.ok) {
        expect(reasons.has(r.reason), typed).toBe(true);
        continue;
      }
      expect(r.value === null || typeof r.value === 'string' || typeof r.value === 'boolean', typed).toBe(true);
    }
    const n = readNumber(text(typed));
    if (n.ok && n.value !== null) expect(n.value, typed).toMatch(/^-?(0|[1-9][0-9]{0,14})(\.[0-9]{1,6})?$/);
    if (n.ok && n.value !== null && n.note === 'rounded') expect(n.value, typed).toMatch(/^-?(0|[1-9][0-9]{0,14})(\.[0-9]{0,5}[1-9])?$/);
    const d = readDate(text(typed));
    if (d.ok && d.value !== null) expect(d.value, typed).toMatch(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
  }
});

test('a guarded text read back keeps no white space the guard sheltered', () => {
  expect(plainText(text(guarded('\tindented')))).toBe('indented');
  expect(plainText(text(guarded('\r=x')))).toBe('=x');
  expect(readText(text("'=X"))).toEqual(ok('=X'));
});

test('a cell of any shape is read in time that grows with its length alone: hostile cells at the length limit each give their stated problem', () => {
  const most = IMPORT_LIMITS.maxCellChars;
  const half = (most - 3) / 2;
  const hostile: [string, string][] = [
    [`(${' '.repeat(half)}5${' '.repeat(half)}x`, M.notNumber],
    [`(${' '.repeat(half)}5${' '.repeat(half - 1)})x`, M.notNumber],
    [`-${' '.repeat(half)}5${' '.repeat(half)}x`, M.notNumber],
    [`$${' '.repeat(half)}-${' '.repeat(half)}x`, M.notNumber],
    [`5${' '.repeat(most - 2)}x`, M.notNumber],
    [`${'1,'.repeat((most - 1) / 2)}x`, M.notNumber],
    [`${'1,000'.repeat(6553)}x`, M.notNumber],
    [`${'1'.repeat(most - 1)}x`, M.notNumber],
    ['1'.repeat(most), M.numberTooLong],
    [`0.${'1'.repeat(most - 2)}`, ''],
    ['-'.repeat(most), M.notNumber],
    [`(${'('.repeat(most - 2)})`, M.notNumber],
    [`$${' '.repeat(most - 2)}x`, M.notNumber],
  ];
  for (const [typed, reason] of hostile) {
    expect(typed.length).toBeLessThanOrEqual(most);
    const r = readNumber(text(typed));
    if (reason === '') expect(r).toMatchObject({ ok: true, note: 'rounded' });
    else expect(r, typed.slice(0, 20)).toEqual(no(reason));
    for (const read of [readDate, readCheckbox, readText]) expect(read(text(typed)).ok !== undefined).toBe(true);
  }
  const dates: string[] = [`${'1'.repeat(most - 6)}/1/1 x`, `1/1/${'1'.repeat(most - 6)}x`, `2025-01-01T1:00.${'1'.repeat(most - 20)}x`,
    `3 ${'a'.repeat(most - 8)} 2025`, `Jan ${' '.repeat(most - 10)}3, 2025x`, `${'Friday, '.repeat(4000)}Jan 3, 2025`];
  for (const typed of dates) expect(readDate(text(typed))).toEqual(no(M.notDate));
});

test('a decimal comma is never a guess: a first group of 0 is no number anywhere, and a comma is no number at all where commas are not grouping', () => {
  for (const typed of ['0,145', '00,123', '-0,250', '012,345', '(0,5)', '$0,999']) expect([typed, readNumber(text(typed))]).toEqual([typed, no(M.notNumber)]);
  expect(readNumber(text('12,345'))).toEqual(ok('12345'));
  expect(readNumber(text('12,345'), { commaGroups: true })).toEqual(ok('12345'));
  for (const typed of ['12,345', '1,234.5', '12,5', '0,145', '(1,000)']) {
    expect([typed, readNumber(text(typed), { commaGroups: false })]).toEqual([typed, no(M.notNumber)]);
  }
  expect([readNumber(text('12345.5'), { commaGroups: false }), readNumber({ t: 'number', v: '12.5' }, { commaGroups: false })]).toEqual([ok('12345.5'), ok('12.5')]);
});

test('unambiguous spellings are read: a plus sign, a one-digit month or day written year first, Sept, a leading weekday and a day\'s ordinal', () => {
  for (const [typed, value] of [['+5', '5'], ['+ $5', '5'], ['$+5.50', '5.50'], ['+1,250', '1250']] as const) expect([typed, readNumber(text(typed))]).toEqual([typed, ok(value)]);
  const read: [string, string][] = [
    ['2025-1-3', '2025-01-03'], ['2025/1/30', '2025-01-30'], ['2025-12-3 14:30', '2025-12-03'], ['Sept 3, 2025', '2025-09-03'], ['3 sept. 2025', '2025-09-03'],
    ['Friday, October 3, 2025', '2025-10-03'], ['Fri, Oct 3, 2025', '2025-10-03'], ['friday, 3 October 2025', '2025-10-03'],
    ['January 3rd 2025', '2025-01-03'], ['3rd Jan 2025', '2025-01-03'], ['Jan 1st, 2025', '2025-01-01'], ['Jan 2ND 2025', '2025-01-02'], ['11th Jan 2025', '2025-01-11'],
    ['Jan 22nd 2025', '2025-01-22'], ['Jan 13th 2025', '2025-01-13'], ['Oct  3,   2025', '2025-10-03'],
  ];
  for (const [typed, value] of read) expect([typed, readDate(text(typed))]).toEqual([typed, ok(value)]);
  for (const typed of ['Jan 3st 2025', 'Jan 11st 2025', '1th Jan 2025', 'Friday October 3, 2025', 'Someday, October 3, 2025', 'Friday, 10/3/2025', 'Sep. 31, 2025',
    '2025-001-03', 'Septem 3, 2025']) {
    expect([typed, readDate(text(typed))]).toEqual([typed, no(M.notDate)]);
  }
  expect(readDate(text('Friday, Oct 3, 25'))).toEqual(no(M.twoDigitYear));
  expect(readCheckbox(text('\u2713'))).toEqual(no(M.notYesNo));
});
