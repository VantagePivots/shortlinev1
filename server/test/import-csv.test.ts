import { PassThrough } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { cellTooLong, IMPORT_LIMITS, IMPORT_MESSAGES } from '@shortline/shared/import';
import { writeCsv } from '../src/export/csv.js';
import type { ExportCell } from '../src/export/rows.js';
import { cellText, plainText, type SheetLine } from '../src/import/cells.js';
import { CSV_SLICE_CHARS, CSV_SLICE_LINES, decodeText, openCsv, readCsv } from '../src/import/csv.js';
import { KindGuess } from '../src/import/guess.js';
import { openBytes } from '../src/import/sheet.js';
import { readNumber } from '../src/import/values.js';

const lines = (text: string) => [...readCsv(text)].map((l) => [l.line, ...l.cells.map(cellText)]);
/** What `run` throws; null when it throws nothing. */
const thrown = (run: () => unknown): unknown => {
  try {
    run();
  } catch (err) {
    return err;
  }
  return null;
};

test('a CSV file is read as it is written: separators, quoted cells with separators, quotes and line breaks, and any line end', () => {
  expect(lines('Ticket,Date,Net\r\nT-1,2025-10-03,50000\r\nT-2,,49000\r\n')).toEqual([[1, 'Ticket', 'Date', 'Net'], [2, 'T-1', '2025-10-03', '50000'], [3, 'T-2', '', '49000']]);
  expect(lines('a,"b, with a comma","he said ""no""","two\nlines"\nlast,line,without,end')).toEqual([[1, 'a', 'b, with a comma', 'he said "no"', 'two\nlines'], [2, 'last', 'line', 'without', 'end']]);
  expect(lines('a,b\rc,d\r')).toEqual([[1, 'a', 'b'], [2, 'c', 'd']]);
  // A quote that does not open a cell is an ordinary character; spaces around a cell are the cell's.
  expect(lines('6" pipe, 5\' 2" tall\n')).toEqual([[1, '6" pipe', ' 5\' 2" tall']]);
  // A line with nothing in it is not a line of records, and the lines after it keep their numbers.
  expect(lines('a,b\n\n , \nc,d\n\n')).toEqual([[1, 'a', 'b'], [4, 'c', 'd']]);
  expect(lines('')).toEqual([]);
  expect(readCsv('a\n').next().value).toEqual({ line: 1, cells: [{ t: 'text', v: 'a' }] });
});

test('the separator is found from the first lines: semicolons and tabs as other programs write them, and a sep= line when there is one', () => {
  expect(lines('Ticket;Net;Notes\nT-1;50,5;"a;b"\n')).toEqual([[1, 'Ticket', 'Net', 'Notes'], [2, 'T-1', '50,5', 'a;b']]);
  expect(lines('Ticket\tNet\nT-1\t1,250\n')).toEqual([[1, 'Ticket', 'Net'], [2, 'T-1', '1,250']]);
  expect(lines('sep=;\nTicket;Net\nT-1;5\n')).toEqual([[1, 'Ticket', 'Net'], [2, 'T-1', '5']]);
  expect(lines('sep=,\r\nTicket,Net\r\n')).toEqual([[1, 'Ticket', 'Net']]);
  // One column, and text that holds the other separators: a comma file stays a comma file.
  expect(lines('Notes\nwet; docked\nlate\n')).toEqual([[1, 'Notes'], [2, 'wet; docked'], [3, 'late']]);
  expect(lines('Name,Note\n"Smith; Jones",ok\nA;B;C,x\n')).toEqual([[1, 'Name', 'Note'], [2, 'Smith; Jones', 'ok'], [3, 'A;B;C', 'x']]);
});

test('a quoted cell that never closes is refused, not read as one cell to the end of the file', () => {
  expect(thrown(() => lines('Ticket,Notes\nT-1,"never closed\nT-2,x\n'))).toMatchObject({ code: 'invalid', message: IMPORT_MESSAGES.unreadable });
  expect(thrown(() => lines('Ticket,Notes\nT-1,"closed"\n'))).toBeNull();
});

test('bytes become text by what they are: UTF-8 with or without its mark, UTF-16 by its mark, and a Windows code page when they are not UTF-8', () => {
  const utf8 = Buffer.from('Café,“quoted”,\u{1F69C}\n', 'utf8');
  expect(decodeText(utf8)).toBe('Café,“quoted”,\u{1F69C}\n');
  expect(decodeText(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8]))).toBe('Café,“quoted”,\u{1F69C}\n');
  const utf16 = Buffer.from('﻿Café\tNet\n', 'utf16le');
  expect(decodeText(utf16)).toBe('Café\tNet\n');
  expect(decodeText(Buffer.from(utf16).swap16())).toBe('Café\tNet\n');
  expect(decodeText(Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x2c, 0x93, 0x71, 0x94, 0x2c, 0x80, 0x35]))).toBe('Café,“q”,€5');
  expect(decodeText(new Uint8Array(0))).toBe('');
});

test('what the export wrote, the import reads back: every cell of a report file, its guards undone when its values are read', async () => {
  const out = new PassThrough();
  const rows: ExportCell[][] = [
    [{ t: 'text', v: '=HYPERLINK("http://example.com","Click")' }, { t: 'number', v: '-120.5' }, { t: 'date', v: '2025-10-03' }, { t: 'empty' }, { t: 'digits', v: '12345678901234567890' }],
    [{ t: 'text', v: 'two\r\nlines, "quoted"' }, { t: 'number', v: '80000.1' }, { t: 'empty' }, { t: 'text', v: '-dash' }, { t: 'text', v: ' =kept' }],
  ];
  const [, bytes] = await Promise.all([writeCsv(['=Notes', 'Tare', 'Date', 'Blank', 'Long'], rows, out), buffer(out)]);
  const read = [...readCsv(decodeText(bytes))];
  expect(read.map((l) => l.line)).toEqual([1, 2, 3]);
  expect(read.map((l) => l.cells.map(plainText))).toEqual([
    ['=Notes', 'Tare', 'Date', 'Blank', 'Long'],
    ['=HYPERLINK("http://example.com","Click")', '-120.5', '2025-10-03', '', "'12345678901234567890"],
    ['two\r\nlines, "quoted"', '80000.1', '', '-dash', '=kept'],
  ]);
});

test('the hard files: text after a closing quote, CR line ends, ragged lines, a line of only separators, a sep= line naming any character', () => {
  expect(lines('"6 inch" pipe,5\n')).toEqual([[1, '6 inch pipe', '5']]);
  expect(lines('"abc"def,x')).toEqual([[1, 'abcdef', 'x']]);
  expect(lines('a,b,c\r1\r2,3,4,5\r')).toEqual([[1, 'a', 'b', 'c'], [2, '1'], [3, '2', '3', '4', '5']]);
  expect(lines('a,b\n,,,,\n;;\nc,d')).toEqual([[1, 'a', 'b'], [3, ';;'], [4, 'c', 'd']]);
  expect(lines(',,,\n,,,\n')).toEqual([]);
  expect(lines('Ticket,Date,Net\r\n')).toEqual([[1, 'Ticket', 'Date', 'Net']]);
  expect(lines('sep=|\na|b,c\n')).toEqual([[1, 'a', 'b,c']]);
  expect(lines('sep=]\na]b\n')).toEqual([[1, 'a', 'b']]);
  expect(lines('sep=;')).toEqual([]);
  // A quoted cell that holds a line break counts as one line, and so do the lines after it.
  expect(lines('a,"1\r\n2\r\n3"\r\nb,c\r\n')).toEqual([[1, 'a', '1\r\n2\r\n3'], [2, 'b', 'c']]);
  // An empty cell, quoted or not, is nothing; a quote doubled in a quoted cell is one quote.
  expect([...readCsv('a,,"",b\n')][0]?.cells).toEqual([{ t: 'text', v: 'a' }, null, null, { t: 'text', v: 'b' }]);
  expect(lines('"a""b"')).toEqual([[1, 'a"b']]);
  expect(thrown(() => lines('"x"",y'))).toMatchObject({ code: 'invalid', message: IMPORT_MESSAGES.unreadable });
  // Separators found from lines that are not empty, quoted cells read as cells.
  expect(lines('\n\n"a;b";c\n"d\ne";f\n')).toEqual([[3, 'a;b', 'c'], [4, 'd\ne', 'f']]);
});

test('a line past the most columns, or a cell past a spreadsheet\'s length, refuses the file while it is read', () => {
  const width = (n: number) => `${Array.from({ length: n }, (_, i) => `c${i}`).join(',')}\n`;
  expect(lines(width(IMPORT_LIMITS.maxColumns))[0]).toHaveLength(IMPORT_LIMITS.maxColumns + 1);
  expect(thrown(() => lines(width(IMPORT_LIMITS.maxColumns + 1)))).toMatchObject({ code: 'invalid', message: IMPORT_MESSAGES.tooManyColumns });
  // A later line, ragged past the limit, is refused when it is reached; the lines before it were given.
  const read = readCsv(`a,b\n${width(IMPORT_LIMITS.maxColumns + 1)}`);
  expect(read.next().value).toMatchObject({ line: 1 });
  expect(thrown(() => read.next())).toMatchObject({ message: IMPORT_MESSAGES.tooManyColumns });
  // A file of nothing but commas is one blank line; one giant cell, quoted or not, is refused before it is kept.
  expect(lines(','.repeat(2_000_000))).toEqual([]);
  expect(lines(`a,${'x'.repeat(IMPORT_LIMITS.maxCellChars)}`)[0]?.[2]).toHaveLength(IMPORT_LIMITS.maxCellChars);
  expect(lines(`a,"${'x'.repeat(IMPORT_LIMITS.maxCellChars - 1)}"""`)[0]?.[2]).toHaveLength(IMPORT_LIMITS.maxCellChars);
  for (const giant of [`a,${'x'.repeat(IMPORT_LIMITS.maxCellChars + 1)}`, `a,"${'x'.repeat(IMPORT_LIMITS.maxCellChars + 1)}"`, `a,"${'x'.repeat(IMPORT_LIMITS.maxCellChars)}"""`]) {
    expect(thrown(() => lines(giant))).toMatchObject({ code: 'invalid', message: cellTooLong(1) });
  }
  // A quoted cell never closed is a file that cannot be read, however long.
  expect(thrown(() => lines(`a,"${'x'.repeat(2_000_000)}`))).toMatchObject({ code: 'invalid', message: IMPORT_MESSAGES.unreadable });
});

test('bytes to lines: a mark, UTF-16, a Windows code page and an empty file each read as the text they hold', () => {
  const utf16 = Buffer.from('\uFEFFTicket\tNet\r\nT-1\t5\r\n', 'utf16le');
  expect(lines(decodeText(utf16))).toEqual([[1, 'Ticket', 'Net'], [2, 'T-1', '5']]);
  expect(lines(decodeText(Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0x2c, 0x62])))).toEqual([[1, 'a', 'b']]);
  expect(lines(decodeText(Buffer.from([0x4e, 0x61, 0x6d, 0x65, 0x3b, 0x4e, 0x6f, 0x74, 0x65, 0x0a, 0x4a, 0x6f, 0x73, 0xe9, 0x3b, 0x93, 0x6f, 0x6b, 0x94])))).toEqual([[1, 'Name', 'Note'], [2, 'José', '“ok”']]);
  expect(lines(decodeText(new Uint8Array(0)))).toEqual([]);
  // A mark left in the text is not part of the first cell.
  expect(lines('\uFEFFa,b')).toEqual([[1, 'a', 'b']]);
});

test('empty cells past the most columns are not kept and refuse nothing; a cell with text past them refuses the file; no line ends in empty cells', () => {
  const thirty = Array.from({ length: 30 }, (_, i) => `c${i}`).join(',');
  const padded = `${thirty}${','.repeat(672)}`;
  const read = [...readCsv(`${padded}\r\n${padded}\r\n`)];
  expect(read.map((l) => [l.line, l.cells.length])).toEqual([[1, 30], [2, 30]]);
  expect(read[0]?.cells[29]).toEqual({ t: 'text', v: 'c29' });
  expect(lines('a,b,,\nc,,,\n')).toEqual([[1, 'a', 'b'], [2, 'c']]);
  expect(lines(`a${','.repeat(IMPORT_LIMITS.maxColumns - 1)}x`)[0]).toHaveLength(IMPORT_LIMITS.maxColumns + 1);
  for (const wide of [`${','.repeat(250)}x`, `a${','.repeat(IMPORT_LIMITS.maxColumns)}x`, `a${','.repeat(300)}"x"`]) {
    expect(thrown(() => lines(wide))).toMatchObject({ code: 'invalid', message: IMPORT_MESSAGES.tooManyColumns });
  }
  expect(lines(`${','.repeat(500)}"",  ,\n`)).toEqual([]);
  // A 20 MB line of commas is one scan and a blank line; the separator of a padded semicolon file is still found.
  expect(lines(','.repeat(IMPORT_LIMITS.maxFileBytes))).toEqual([]);
  expect(lines(`Name;Net${';'.repeat(400)}\nx;5${';'.repeat(400)}\n`)).toEqual([[1, 'Name', 'Net'], [2, 'x', '5']]);
});

test('the separator a file uses is told, and a semicolon file\'s commas are decimal commas: never read as grouping', () => {
  const csvSeparator = (text: string) => openCsv(text).separator;
  expect([csvSeparator('a,b\n'), csvSeparator('a;b\nc;d\n'), csvSeparator('a\tb\n'), csvSeparator('sep=|\na|b'), csvSeparator('\uFEFFsep=;\na,b'), csvSeparator(''), csvSeparator('one')])
    .toEqual([',', ';', '\t', '|', ';', ',', ',']);
  const text = 'Ticket;Net;Moisture\nT1;12,345;0,145\nT2;12,5;0,15\n';
  expect(openCsv(text).separator).toBe(';');
  const read = [...readCsv(text)];
  expect(read.map((l) => l.cells.map(cellText))).toEqual([['Ticket', 'Net', 'Moisture'], ['T1', '12,345', '0,145'], ['T2', '12,5', '0,15']]);
  const commaGroups = openCsv(text).separator !== ';';
  expect(read.slice(1).map((l) => readNumber(l.cells[1] ?? null, { commaGroups }))).toEqual([{ ok: false, reason: IMPORT_MESSAGES.notNumber }, { ok: false, reason: IMPORT_MESSAGES.notNumber }]);
  const guesses = [1, 2].map((column) => {
    const g = new KindGuess({ commaGroups });
    for (const l of read.slice(1)) g.add(l.cells[column] ?? null);
    return g.kind();
  });
  expect(guesses).toEqual(['text', 'text']);
  // The same numbers in a comma file, quoted, are grouped thousands; a first group of 0 is no number there either.
  const comma = [...readCsv('Ticket,Net,Moisture\nT1,"12,345","0,145"\n')];
  expect([readNumber(comma[1]?.cells[1] ?? null), readNumber(comma[1]?.cells[2] ?? null)]).toEqual([{ ok: true, value: '12345' }, { ok: false, reason: IMPORT_MESSAGES.notNumber }]);
});

test('a CSV file is read with the separator asked for, its sep= line still passed over and not numbered', () => {
  const read = (text: string, sep: ',' | ';' | '\t') => {
    const csv = openCsv(text, sep);
    return [csv.separator, [...csv.lines()].map((l) => [l.line, ...l.cells.map(cellText)])];
  };
  expect(read('Ticket;Net\nT-1;1,5\n', ',')).toEqual([',', [[1, 'Ticket;Net'], [2, 'T-1;1', '5']]]);
  expect(read('a,b;c\td\n', '\t')).toEqual(['\t', [[1, 'a,b;c', 'd']]]);
  expect(read('sep=|\na|b;c\n', ';')).toEqual([';', [[1, 'a|b', 'c']]]);
  expect(read('\uFEFFsep=;\na;b,c\n', ',')).toEqual([',', [[1, 'a;b', 'c']]]);
});

test('malformed UTF-16 is refused as a file that cannot be read, never turned into replacement characters', () => {
  for (const bytes of [[0xff, 0xfe, 0x61], [0xfe, 0xff, 0x00], [0xff, 0xfe, 0x00, 0xd8, 0x61, 0x00], [0xfe, 0xff, 0xdc, 0x00, 0x00, 0x61]]) {
    expect(thrown(() => decodeText(Buffer.from(bytes)))).toMatchObject({ code: 'invalid', message: IMPORT_MESSAGES.unreadable });
  }
  expect(decodeText(Buffer.from([0xff, 0xfe, 0x3d, 0xd8, 0x9c, 0xde]))).toBe('\u{1F69C}');
  expect(decodeText(Buffer.from([0xff, 0xfe]))).toBe('');
});

test('a semicolon file of decimal commas is found as a semicolon file, though its lines split as evenly by commas', () => {
  const text = 'T1;12,5;0,15\nT2;11,5;0,25\n';
  const csv = openCsv(text);
  expect(csv.separator).toBe(';');
  const read = [...csv.lines()];
  expect(read.map((l) => [l.line, ...l.cells.map(cellText)])).toEqual([[1, 'T1', '12,5', '0,15'], [2, 'T2', '11,5', '0,25']]);
  for (const l of read) for (const c of l.cells.slice(1)) expect(readNumber(c, { commaGroups: csv.separator !== ';' })).toEqual({ ok: false, reason: IMPORT_MESSAGES.notNumber });
  // A comma file whose text holds semicolons only inside quotes stays a comma file; one with no semicolons is unchanged.
  expect(openCsv('a,"x;y",b\nc,"p;q",d\n').separator).toBe(',');
  expect(lines('a,"x;y",b\nc,"p;q",d\n')).toEqual([[1, 'a', 'x;y', 'b'], [2, 'c', 'p;q', 'd']]);
  expect(openCsv('T1,12,5\nT2,11,5\n').separator).toBe(',');
  // A tab wins on more lines, and wins a tie with the semicolon or the comma: a cell's text seldom holds a tab.
  expect(openCsv('a\tb;c\nd\te;f\n').separator).toBe('\t');
  expect(openCsv('a\tb,c\nd\te,f\n').separator).toBe('\t');
  expect(lines('Ticket\tNotes;more\nT-1\twet;docked\n')).toEqual([[1, 'Ticket', 'Notes;more'], [2, 'T-1', 'wet;docked']]);
  expect(openCsv('T1\t12,5\nT2\t11,5\n').separator).toBe('\t');
  // Only a tab left inside a cell the other separator splits off says so: one in a quoted cell, at a cell's end, or a
  // tab reading that gives fewer cells, does not.
  expect(openCsv('a,"x\ty"\nb,"z\tw"\n').separator).toBe(',');
  expect(openCsv('a,"x\ty",c\nb,"z\tw",d\n').separator).toBe(',');
  expect(openCsv('Ticket,Date,Net\t\nT-1,2025-10-03,5\t\n').separator).toBe(',');
  expect(openCsv('Ticket;Net;Notes a\tb\nT-1;5;wet\tdocked\n').separator).toBe(';');
  expect(lines('a,"x\ty"\nb,"z\tw"\n')).toEqual([[1, 'a', 'x\ty'], [2, 'b', 'z\tw']]);
  // In a tie of all three, the tab is weighed against the one of the other two that wins, not against either: a
  // semicolon file of decimal commas whose notes hold a tab stays a semicolon file.
  expect(openCsv('T1;12,5;wet\tdocked\nT2;11,5;dry\tlate\n').separator).toBe(';');
  expect(lines('T1;12,5;wet\tdocked\n')).toEqual([[1, 'T1', '12,5', 'wet\tdocked']]);
  expect(openCsv('a\tb;c,d\ne\tf;g,h\n').separator).toBe('\t');
  expect(openCsv('a\tb\tc\nd\te\tf\n').separator).toBe('\t');
});

test('the separator is found from a bounded start of the file: blank lines, however many, are passed over quickly', () => {
  for (const blank of ['\n', '\r', '\r\n']) {
    const text = blank.repeat(IMPORT_LIMITS.maxFileBytes / blank.length);
    const csv = openCsv(text);
    expect([csv.separator, [...csv.lines()]]).toEqual([',', []]);
  }
  // Lines that start within the first SAMPLE characters of the first line holding anything are sampled; a file whose
  // records start after them is read as commas.
  expect(openCsv(`${'\n'.repeat(1500)}a;b\nc;d\n`).separator).toBe(';');
  expect(openCsv(`x\n${'\n'.repeat(1_100_000)}a;b\nc;d\n`).separator).toBe(',');
});

test('lines of only separators and white space before the first record do not count toward the sampled start, in one quick scan', () => {
  // 140,000 lines of semicolons (more than the SAMPLE characters) before the first record: still a semicolon file.
  const semis = `${';;;;;;;\n'.repeat(140_000)}Ticket;Net\nT-1;5\nT-2;6\n`;
  const csv = openCsv(semis);
  expect([csv.separator, [...csv.lines()].map((l) => [l.line, ...l.cells.map(cellText)])]).toEqual([';', [[140_001, 'Ticket', 'Net'], [140_002, 'T-1', '5'], [140_003, 'T-2', '6']]]);
  // Blank lines, commas, tabs and spaces of every kind of line end, then tab records.
  expect(openCsv(`${', ;\t\r\n\r\n,,\r'.repeat(150_000)}a\tb\nc\td\n`).separator).toBe('\t');
  // A whole file of them, at the largest a file may be: no line holds anything, so none qualifies and it is a comma file.
  expect(openCsv(';,;\t \n'.repeat(Math.floor(IMPORT_LIMITS.maxFileBytes / 6))).separator).toBe(',');
  // The first line holding anything is sampled from its start, whatever came before it on that line.
  expect(openCsv(`${';;;;\n'.repeat(300_000)};;x;y\n;;z;w\n`).separator).toBe(';');
});

test('a tie with the tab is told by reading each cell once: lines of the longest cells, full of tabs, are read at once', () => {
  const cell = 'a\t'.repeat(Math.floor(IMPORT_LIMITS.maxCellChars / 2) - 1);
  const text = `${cell}x,${cell}y\n`.repeat(10);
  expect(openCsv(text).separator).toBe(',');
  expect(openCsv(`${'"x\ty",'.repeat(150)}z\n`.repeat(10)).separator).toBe(',');
});

test('a 20 MB line of separators and white space past the most columns is a blank line, read in one quick scan', () => {
  for (const cell of [', ', ',\t', ',  \t ']) expect(lines(cell.repeat(Math.floor(IMPORT_LIMITS.maxFileBytes / cell.length)))).toEqual([]);
  expect(thrown(() => lines(`${', '.repeat(300)}x`))).toMatchObject({ message: IMPORT_MESSAGES.tooManyColumns });
  expect(thrown(() => lines(`${', '.repeat(300)}\u00a0x`))).toMatchObject({ message: IMPORT_MESSAGES.tooManyColumns });
  // White space up to the 200th column is text, as it always was; past it, any white space (a no-break space too) is nothing.
  expect(lines(`a${', '.repeat(300)}\u00a0\n`)[0]).toHaveLength(IMPORT_LIMITS.maxColumns + 1);
});

test('a CSV file read for an import gives other requests a turn after each slice of lines read, blank ones included, and after each slice of text', async () => {
  // A ticker that counts the turns other work was given while the file was read.
  let turns = 0;
  let ticking = true;
  const tick = () => {
    turns += 1;
    if (ticking) setImmediate(tick);
  };
  setImmediate(tick);
  /** The turns counted when each line came, and in all. */
  const read = async (lines: AsyncGenerator<SheetLine>) => {
    const from = turns;
    const at: number[] = [];
    for await (const _ of lines) at.push(turns - from);
    return { at, all: turns - from };
  };
  try {
    // 5,000 lines: within each run of `CSV_SLICE_LINES` lines another request had a turn; the same through the import's own opening.
    const text = 'Ticket,Net\n'.repeat(5_000);
    for (const lines of [openCsv(text).linesGivingWay(), (await openBytes(Buffer.from(text), 'csv')).lines(0)]) {
      const { at } = await read(lines);
      expect(at).toHaveLength(5_000);
      const stalled = at.findIndex((t, i) => i + CSV_SLICE_LINES < at.length && at[i + CSV_SLICE_LINES]! <= t);
      expect(stalled).toBe(-1);
    }
    // 10,000 lines of one space: no line is given, yet a turn came after each slice read.
    expect((await read(openCsv(' \n'.repeat(10_000)).linesGivingWay())).all).toBeGreaterThanOrEqual(10_000 / CSV_SLICE_LINES - 1);
    // Ten lines of 300,000 characters each: a turn between every two lines, since each is past a slice of text.
    const wide = `${Array.from({ length: 10 }, () => 'x'.repeat(30_000)).join(',')}\n`.repeat(10);
    const { at } = await read(openCsv(wide).linesGivingWay());
    expect(at.every((t, i) => i === 0 || t > at[i - 1]!)).toBe(true);
    expect(CSV_SLICE_CHARS).toBeLessThan(300_000);
    // Given way or not, the lines are the same.
    const plain = [...openCsv('a,b\n\n"c\nd",e\n').lines()];
    const slices: SheetLine[] = [];
    for await (const l of openCsv('a,b\n\n"c\nd",e\n').linesGivingWay()) slices.push(l);
    expect(slices).toEqual(plain);
  } finally {
    ticking = false;
  }
});

test('a CSV cell longer than a spreadsheet\'s cell refuses the file with its line, and says to shorten that cell', () => {
  const long = 'x'.repeat(IMPORT_LIMITS.maxCellChars + 1);
  expect(cellTooLong(1_234)).toBe('Line 1,234 has a cell longer than 32,767 characters. Shorten that cell and try again.');
  expect(thrown(() => lines(`a,b\nc,d\n\ne,${long}\n`))).toMatchObject({ code: 'invalid', message: cellTooLong(4) });
  // Quoted, and quoted over several lines: the line it starts on.
  expect(thrown(() => lines(`a,b\n"x\ny",${'"'}${long}"\n`))).toMatchObject({ code: 'invalid', message: cellTooLong(2) });
  expect(thrown(() => lines(`a\n"${'x'.repeat(IMPORT_LIMITS.maxCellChars)}"""\n`))).toMatchObject({ code: 'invalid', message: cellTooLong(2) });
  // A cell exactly that long is read.
  expect(lines(`a,${'x'.repeat(IMPORT_LIMITS.maxCellChars)}\n`)[0]?.[2]).toHaveLength(IMPORT_LIMITS.maxCellChars);
});

test('the longest cell, given the export\'s guard, is read back as the text it guards: the guard\'s apostrophe is the one character past the limit a cell may have', async () => {
  const max = IMPORT_LIMITS.maxCellChars;
  for (const sign of ['=', '+', '-', '@']) {
    const text = `${sign}${'x'.repeat(max - 1)}`;
    // Written by the export's own writer, as the problem file is, and read back.
    const out = new PassThrough();
    const row: ExportCell[] = [{ t: 'text', v: text }, { t: 'text', v: '1' }];
    const [, bytes] = await Promise.all([writeCsv(['Notes', 'Tons'], [row], out), buffer(out)]);
    const read = [...readCsv(decodeText(bytes))];
    expect(read[1]?.cells[0]).toEqual({ t: 'text', v: `'${text}` });
    expect(plainText(read[1]!.cells[0]!)).toBe(text);
  }
  // Quoted, the same.
  expect(lines(`a\n"'=${'x'.repeat(max - 1)}"\n`)[1]?.[1]).toHaveLength(max + 1);
  // Only the guard's apostrophe before a character it guards is given back: any other cell past the limit is refused,
  // and so is a guarded one longer than that.
  expect(thrown(() => lines(`a\n'x${'x'.repeat(max - 1)}\n`))).toMatchObject({ code: 'invalid', message: cellTooLong(2) });
  expect(thrown(() => lines(`a\n'=${'x'.repeat(max)}\n`))).toMatchObject({ code: 'invalid', message: cellTooLong(2) });
  expect(thrown(() => lines(`a\n"'=${'x'.repeat(max)}"\n`))).toMatchObject({ code: 'invalid', message: cellTooLong(2) });
});

test('a CSV file whose text holds a NUL is refused as one that can\'t be read', () => {
  expect(thrown(() => decodeText(Buffer.from('﻿a,b\u0000c\r\n', 'utf16le')))).toMatchObject({ code: 'invalid', message: IMPORT_MESSAGES.unreadable });
  expect(thrown(() => decodeText(Buffer.from('a,b\u0000c\n', 'utf8')))).toMatchObject({ code: 'invalid', message: IMPORT_MESSAGES.unreadable });
  expect(decodeText(Buffer.from('﻿a,b\r\n', 'utf16le'))).toBe('a,b\r\n');
});
