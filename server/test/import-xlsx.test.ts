import { PassThrough, Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { crc32 } from 'node:zlib';
import { IMPORT_LIMITS, IMPORT_MESSAGES as M } from '@shortline/shared/import';
import { AppError } from '../src/errors.js';
import type { ExportCell } from '../src/export/rows.js';
import { writeXlsx } from '../src/export/xlsx.js';
import { FileMissing, type FileStore } from '../src/files/store.js';
import { cellText, type SheetLine } from '../src/import/cells.js';
import { openBytes, openSheet } from '../src/import/sheet.js';
import { XmlScanner, type XmlEvent } from '../src/import/xml.js';
import { isDayFormat, openWorkbook, sharedStrings, sheetLines, type WorkbookLimits, type WorkbookParts } from '../src/import/xlsx.js';
import { ZipFile } from '../src/import/zipRead.js';
import { csvOf, exported, MAIN, workbook, zipOf } from './sheets.js';

const all = async (lines: AsyncGenerator<SheetLine>) => {
  const out: SheetLine[] = [];
  for await (const line of lines) out.push(line);
  return out;
};
const refusal = (message: string) => ({ code: 'invalid', message });
/** A workbook of one sheet named S whose part is exactly `part`; with null the part is left out. */
const bare = (part: string | null) => zipOf({
  'xl/workbook.xml': `<workbook xmlns="${MAIN}"><sheets><sheet name="S" sheetId="1" id="r1"/></sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Type="x/worksheet" Target="worksheets/s.xml"/></Relationships>',
  ...(part === null ? {} : { 'xl/worksheets/s.xml': part }),
});
const SMALL: WorkbookLimits = { ...IMPORT_LIMITS, maxSheetBytes: 4096, maxStringsBytes: 2048, maxPartBytes: 4096, maxCellChars: 100, maxSheets: 3 };

test('what the export wrote, the import reads back: text, numbers as their digits, days, long numbers kept as text, and nothing where there was nothing', async () => {
  const rows: ExportCell[][] = [
    [{ t: 'text', v: 'T-1 <&> "quoted"' }, { t: 'number', v: '80000.1' }, { t: 'date', v: '2025-10-03' }, { t: 'empty' }, { t: 'digits', v: '12345678901234567890' }],
    [{ t: 'text', v: '=HYPERLINK("x")' }, { t: 'number', v: '-0.000001' }, { t: 'date', v: '1899-12-31' }, { t: 'text', v: 'tab\there _x0041_' }, { t: 'empty' }],
  ];
  const book = await openWorkbook(await exported(['Ticket', 'Gross', 'Date', 'Blank', 'Long'], rows));
  expect(book.sheets).toEqual(['Report']);
  expect(await all(book.lines(0))).toEqual([
    { line: 1, cells: ['Ticket', 'Gross', 'Date', 'Blank', 'Long'].map((v) => ({ t: 'text', v })) },
    { line: 2, cells: [{ t: 'text', v: 'T-1 <&> "quoted"' }, { t: 'number', v: '80000.1' }, { t: 'date', v: '2025-10-03' }, null, { t: 'text', v: '12345678901234567890' }] },
    { line: 3, cells: [{ t: 'text', v: '=HYPERLINK("x")' }, { t: 'number', v: '-0.000001' }, { t: 'text', v: '1899-12-31' }, { t: 'text', v: 'tab\there _x0041_' }] },
  ]);
});

test('a workbook as spreadsheet programs write one: shared and rich text, entities, numbers as doubles, ticks, errors, cells and lines left out, a second sheet', async () => {
  const bytes = await workbook({
    strings: ['<si><t>Ticket</t></si>', '<si><r><rPr><b/></rPr><t xml:space="preserve">North </t></r><r><t>40</t></r><rPh><t>ignored</t></rPh></si>',
      '<si><t>Fish &amp; Chips &#169; &#x1F69C; line_x000A_two</t></si>', '<si><t/></si>'],
    sheets: {
      Loads: '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Net</t></is></c></row>'
        + '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>80000.100000000006</v></c><c r="C2"><v>1.5E-7</v></c><c r="D2" t="b"><v>1</v></c>'
        + '<c r="E2" t="e"><v>#DIV/0!</v></c><c r="F2" t="str"><f>A2&amp;"x"</f><v>North 40x</v></c><c r="G2" t="s"><v>3</v></c><c r="H2"/></row>'
        + '<row r="5"><c t="s"><v>2</v></c><c><v>7</v></c></row><row><c r="C6" t="b"><v>0</v></c></row><row r="9"><c r="A9"/></row>',
      'Second sheet': '<x:row xmlns:x="' + MAIN + '" r="1"><x:c r="B1"><x:v>2</x:v></x:c></x:row>',
    },
  });
  const book = await openWorkbook(bytes);
  expect(book.sheets).toEqual(['Loads', 'Second sheet']);
  expect((await all(book.lines(0))).map((l) => [l.line, ...l.cells.map(cellText)])).toEqual([
    [1, 'Ticket', '', 'Net'],
    [2, 'North 40', '80000.1', '0.00000015', 'Yes', '#DIV/0!', 'North 40x'],
    [5, 'Fish & Chips © \u{1F69C} line\ntwo', '7'],
    [6, '', '', 'No'],
  ]);
  // Text of no characters and a cell with nothing in it are nothing, and nothing at the end of a line is not kept.
  expect((await all(book.lines(0)))[1]!.cells.map((c) => c?.t)).toEqual(['text', 'number', 'number', 'bool', 'text', 'text']);
  expect(await all(book.lines(1))).toEqual([{ line: 1, cells: [null, { t: 'number', v: '2' }] }]);
  await expect(all(book.lines(2))).rejects.toThrow();
});

test('a workbook\'s date cells: a number is a day only in a date\'s format, counted from the workbook\'s own first day, with its time of day dropped and never a day out', async () => {
  const styles = '<numFmts count="3"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="[h]:mm"/>'
    + '<numFmt numFmtId="166" formatCode="0.00 &quot;days&quot;"/></numFmts>'
    + '<cellXfs count="6"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="166"/><xf numFmtId="22"/></cellXfs>';
  const cells = (serial: string) => [0, 1, 2, 3, 4, 5].map((s, i) => `<c r="${'ABCDEF'[i]}1" s="${s}"><v>${serial}</v></c>`).join('');
  const row = async (serial: string, date1904 = false) =>
    (await all((await openWorkbook(await workbook({ styles, date1904, sheets: { S: `<row r="1">${cells(serial)}</row>` } }))).lines(0)))[0]!.cells.map(cellText);
  // 45933 is 2025-10-03; with a time of day it is the same day.
  expect(await row('45933')).toEqual(['45933', '2025-10-03', '2025-10-03', '45933', '45933', '2025-10-03']);
  expect(await row('45933.999988426')).toEqual(['45933.999988426', '2025-10-03', '2025-10-03', '45933.999988426', '45933.999988426', '2025-10-03']);
  // 61 is 1900-03-01, the first day a serial number names rightly; 60 and a time of day alone stay numbers.
  expect((await row('61')).slice(1, 3)).toEqual(['1900-03-01', '1900-03-01']);
  expect((await row('60')).slice(1, 3)).toEqual(['60', '60']);
  expect((await row('0.5')).slice(1, 3)).toEqual(['0.5', '0.5']);
  expect((await row('2958465')).slice(1, 3)).toEqual(['9999-12-31', '9999-12-31']);
  expect((await row('2958466')).slice(1, 3)).toEqual(['2958466', '2958466']);
  // A workbook counted from 1904: the same number is four years and a day later.
  expect((await row('44471', true)).slice(1, 3)).toEqual(['2025-10-03', '2025-10-03']);
  const iso = await openWorkbook(await workbook({ sheets: { S: '<row r="1"><c r="A1" t="d"><v>2025-10-03T14:30:00</v></c><c r="B1" t="d"><v>not a day</v></c></row>' } }));
  expect((await all(iso.lines(0)))[0]!.cells).toEqual([{ t: 'date', v: '2025-10-03' }, { t: 'text', v: 'not a day' }]);
});

test('the XML scanner gives elements, attributes and text however the pieces fall, and refuses what could define or hide anything', () => {
  const xml = '<?xml version="1.0"?><!-- note --><a:root xmlns:a="u" n="1 &lt; 2"><b x=\'y"z\'/>t&amp;x<![CDATA[<raw>]]>&#65;</a:root>';
  /** The events with text that came in pieces joined, as a reader joins it. */
  const joined = (events: XmlEvent[]): XmlEvent[] => {
    const out: XmlEvent[] = [];
    for (const e of events) {
      const last = out[out.length - 1];
      if (e.t === 'text' && last?.t === 'text') last.text += e.text;
      else out.push({ ...e });
    }
    return out;
  };
  const whole = new XmlScanner(100);
  const expected: XmlEvent[] = [
    { t: 'open', name: 'root', attrs: { a: 'u', n: '1 < 2' }, empty: false }, { t: 'open', name: 'b', attrs: { x: 'y"z' }, empty: true },
    { t: 'text', text: 't&x<raw>A' }, { t: 'close', name: 'root' }];
  expect(joined([...whole.push(xml), ...whole.end()])).toEqual(expected);
  // One character at a time, the same events.
  const pieces = new XmlScanner(100);
  expect(joined([...Array.from(xml).flatMap((c) => pieces.push(c)), ...pieces.end()])).toEqual(expected);
  const refused = (text: string, max = 100) => {
    let caught: unknown = null;
    try {
      const scanner = new XmlScanner(max);
      scanner.push(text);
      scanner.end();
    } catch (err) {
      caught = err;
    }
    expect([text.slice(0, 20), caught]).toEqual([text.slice(0, 20), expect.objectContaining(refusal(M.unreadable))]);
  };
  refused('<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>');
  refused('<a>&nope;</a>');
  refused('<a>&#xFFFFFFFF;</a>');
  refused(`<a>${'x'.repeat(101)}</a>`);
  refused(`<a ${'b'.repeat(70_000)}="1"/>`);
  refused('<a><b');
});

test('a workbook that is not one, or is built to exhaust the reader, is refused in words that say what to do', async () => {
  const sheet = (rows: string) => workbook({ sheets: { S: rows } });
  const lines = async (bytes: Buffer, limits: WorkbookLimits = SMALL) => all((await openWorkbook(bytes, limits)).lines(0));
  // Not a zip; a zip that is no workbook; a workbook cut short; no sheets; too many sheets; a sheet whose part is missing.
  await expect(openWorkbook(Buffer.from('Ticket,Net\nT-1,5\n'))).rejects.toMatchObject(refusal(M.unreadable));
  await expect(openWorkbook(await zipOf({ 'word/document.xml': '<w/>' }))).rejects.toMatchObject(refusal(M.unreadable));
  const good = await sheet('<row r="1"><c r="A1"><v>1</v></c></row>');
  await expect(openWorkbook(good.subarray(0, good.length - 30))).rejects.toMatchObject(refusal(M.unreadable));
  await expect(openWorkbook(await workbook({ sheets: {} }))).rejects.toMatchObject(refusal(M.unreadable));
  await expect(openWorkbook(await workbook({ sheets: { A: '', B: '', C: '', D: '' } }), SMALL)).rejects.toMatchObject(refusal(M.unreadable));
  await expect(lines(await bare(null))).rejects.toMatchObject(refusal(M.unreadable));
  expect(await lines(await bare('<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>'))).toEqual([{ line: 1, cells: [{ t: 'number', v: '1' }] }]);

  // A sheet that inflates past its limit, whatever the zip says its size is: stopped while it inflates.
  const big = `<row r="1"><c r="A1" t="inlineStr"><is><t>${'x'.repeat(90)}</t></is></c></row>`.repeat(100);
  await expect(lines(await sheet(big))).rejects.toMatchObject(refusal(M.tooManyLines));
  const lying = await sheet(big);
  const at = lying.lastIndexOf(Buffer.from('xl/worksheets/sheet1.xml')) - 46;
  lying.writeUInt32LE(10, at + 24);   // the directory's size of the sheet, uncompressed
  await expect(lines(lying)).rejects.toMatchObject(refusal(M.tooManyLines));
  // Shared text past its limit; a small part past its limit.
  await expect(openWorkbook(await workbook({ strings: Array.from({ length: 200 }, (_, i) => `<si><t>text ${i} ${'y'.repeat(20)}</t></si>`), sheets: { S: '' } }), SMALL))
    .rejects.toMatchObject(refusal(M.tooMuchText));
  await expect(openWorkbook(await workbook({ styles: `<x>${'z'.repeat(5000)}</x>`, sheets: { S: '' } }), SMALL)).rejects.toMatchObject(refusal(M.unreadable));
  // One cell longer than a cell may be; a DOCTYPE in a part; a column and a line no sheet has.
  await expect(lines(await sheet(`<row r="1"><c r="A1" t="inlineStr"><is><t>${'x'.repeat(101)}</t></is></c></row>`))).rejects.toMatchObject(refusal(M.unreadable));
  await expect(lines(await bare('<!DOCTYPE worksheet [<!ENTITY a "aaaaaaaaaa">]><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>&a;</t></is></c></row></sheetData></worksheet>')))
    .rejects.toMatchObject(refusal(M.unreadable));
  // A value in a column past the most a sheet may have is too many columns, checked first; an empty cell in a column no spreadsheet has is a damaged file.
  await expect(lines(await sheet('<row r="1"><c r="XFE1"><v>1</v></c></row>'))).rejects.toMatchObject(refusal(M.tooManyColumns));
  await expect(lines(await sheet('<row r="1"><c r="A1"><v>1</v></c><c r="XFE1"/></row>'))).rejects.toMatchObject(refusal(M.unreadable));
  await expect(lines(await sheet('<row r="1048577"><c><v>1</v></c></row>'))).rejects.toMatchObject(refusal(M.unreadable));
  // Bytes that are damaged: a checksum that is not the content's; an entry said to be encrypted; a packing no workbook uses.
  const damaged = await sheet('<row r="1"><c r="A1"><v>1</v></c></row>');
  const dir = damaged.lastIndexOf(Buffer.from('xl/worksheets/sheet1.xml')) - 46;
  const crc = Buffer.from(damaged);
  crc.writeUInt32LE(crc.readUInt32LE(dir + 16) ^ 1, dir + 16);
  await expect(lines(crc)).rejects.toMatchObject(refusal(M.unreadable));
  const locked = Buffer.from(damaged);
  locked.writeUInt16LE(locked.readUInt16LE(dir + 8) | 1, dir + 8);
  await expect(lines(locked)).rejects.toMatchObject(refusal(M.unreadable));
  const packed = Buffer.from(damaged);
  packed.writeUInt16LE(14, dir + 10);
  await expect(lines(packed)).rejects.toMatchObject(refusal(M.unreadable));
  // After every refusal the reader reads a good workbook: nothing of a refused one is kept.
  expect(await lines(good)).toEqual([{ line: 1, cells: [{ t: 'number', v: '1' }] }]);
});

test('each unpacked limit holds at its edge: a part of exactly its limit is read, one byte more is refused; as many sheets as the limit allows are read', async () => {
  const over = () => new Error('over');
  const zip = ZipFile.open(await zipOf({ 'a.txt': 'alpha' }));
  expect(await zip.text('a.txt', 5, over)).toBe('alpha');
  await expect(zip.text('a.txt', 4, over)).rejects.toThrow('over');
  const bytes = await workbook({
    strings: ['<si><t>Ticket</t></si>', '<si><t>T-1</t></si>'],
    styles: '<cellXfs count="1"><xf numFmtId="0"/></cellXfs>',
    sheets: { S: '<row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>5</v></c></row>' },
  });
  const inflated = async (name: string) => Buffer.byteLength(await ZipFile.open(bytes).text(name, 1 << 30, over));
  const sheet = await inflated('xl/worksheets/sheet1.xml');
  const strings = await inflated('xl/sharedStrings.xml');
  const small = Math.max(...await Promise.all(['xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml'].map(inflated)));
  const edge: WorkbookLimits = { ...IMPORT_LIMITS, maxSheetBytes: sheet, maxStringsBytes: strings, maxPartBytes: small, maxSheets: 1 };
  expect(await texts(bytes, 0, edge)).toEqual([[1, 'Ticket'], [2, 'T-1', '5']]);
  await expect(texts(bytes, 0, { ...edge, maxSheetBytes: sheet - 1 })).rejects.toMatchObject(refusal(M.tooManyLines));
  await expect(texts(bytes, 0, { ...edge, maxStringsBytes: strings - 1 })).rejects.toMatchObject(refusal(M.tooMuchText));
  await expect(texts(bytes, 0, { ...edge, maxPartBytes: small - 1 })).rejects.toMatchObject(refusal(M.unreadable));
  // As many sheets as the limit: read; one more: refused.
  const three = await workbook({ sheets: { A: '<row r="1"><c r="A1"><v>1</v></c></row>', B: '', C: '' } });
  expect((await openWorkbook(three, { ...edge, maxPartBytes: 4096, maxSheetBytes: 4096, maxSheets: 3 })).sheets).toEqual(['A', 'B', 'C']);
  await expect(openWorkbook(three, { ...edge, maxPartBytes: 4096, maxSheetBytes: 4096, maxSheets: 2 })).rejects.toMatchObject(refusal(M.unreadable));
  expect(IMPORT_LIMITS.maxSheets).toBe(100);
});

test('a zip is read by its directory: stored and deflated entries, names in UTF-8, and nothing past what was asked for', async () => {
  const zip = ZipFile.open(await zipOf({ 'a.txt': 'alpha', 'dir/β.txt': Buffer.from('beta') }));
  expect([zip.has('a.txt'), zip.has('dir/β.txt'), zip.has('nope')]).toEqual([true, true, false]);
  expect(await zip.text('dir/β.txt', 10, () => new Error('over'))).toBe('beta');
  await expect(zip.text('a.txt', 4, () => new Error('over'))).rejects.toThrow('over');
  await expect(zip.text('nope', 10, () => new Error('over'))).rejects.toMatchObject(refusal(M.unreadable));
  // A stored entry (not deflated), as some programs write small parts, made by hand.
  const name = Buffer.from('s.txt');
  const data = Buffer.from('stored');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc32(data), 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc32(data), 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(30 + name.length + data.length, 16);
  const stored = ZipFile.open(Buffer.concat([local, name, data, central, name, end]));
  expect(await stored.text('s.txt', 100, () => new Error('over'))).toBe('stored');
});

test('a CSV file and a workbook open the same way: sheets, and the lines of one', async () => {
  const csv = await openBytes(csvOf(['Ticket', 'Net'], [['T-1', '5']]), 'csv');
  expect([csv.sheets, await all(csv.lines(0))]).toEqual([[], [{ line: 1, cells: [{ t: 'text', v: 'Ticket' }, { t: 'text', v: 'Net' }] }, { line: 2, cells: [{ t: 'text', v: 'T-1' }, { t: 'text', v: '5' }] }]]);
  const book = await openBytes(await exported(['Ticket'], [[{ t: 'text', v: 'T-1' }]]), 'xlsx');
  expect([book.sheets, (await all(book.lines(0))).length]).toEqual([['Report'], 2]);
});

const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
/** Each line as its number and its cells' text. */
const texts = async (bytes: Buffer, sheet = 0, limits?: WorkbookLimits) =>
  (await all((await openWorkbook(bytes, limits)).lines(sheet))).map((l) => [l.line, ...l.cells.map(cellText)]);
/** A workbook of one sheet S whose workbook part is `workbookXml`'s. */
const withWorkbook = (workbookXml: string, o: { styles?: string; sheet: string }) => workbook({
  styles: o.styles, sheets: { S: o.sheet },
  extra: { 'xl/workbook.xml': `<workbook xmlns="${MAIN}" xmlns:r="${REL_NS}">${workbookXml}<sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>` },
});

test('a day only where the format shows one: 1904 workbooks however the flag is written, a time alone, numbers below zero, lengths of time, colours, pads and locales', async () => {
  const codes = ['[Red]0.00', '[mm]:ss', '0_m', '[$-409]d-mmm-yyyy', '[HH]:MM', 'h:mm AM/PM', '"Year "0', 'General', '0.00*s', '\\d0', 'yyyy-mm-dd'];
  expect(codes.map(isDayFormat)).toEqual([false, false, false, true, false, true, false, false, false, false, true]);
  // A conditional format's own numFmt (inside dxfs) is not a cell format, even with an id a cell format uses.
  const styles = `<numFmts count="${codes.length}">${codes.map((c, i) => `<numFmt numFmtId="${170 + i}" formatCode="${c.replace(/"/g, '&quot;')}"/>`).join('')}</numFmts>`
    + `<cellXfs count="${codes.length + 3}">${codes.map((_, i) => `<xf numFmtId="${170 + i}"/>`).join('')}<xf numFmtId="46"/><xf numFmtId="45"/><xf numFmtId="14"/></cellXfs>`
    + '<dxfs count="1"><dxf><numFmt numFmtId="170" formatCode="yyyy-mm-dd"/></dxf></dxfs>';
  const row = (serial: string) => `<row r="1">${Array.from({ length: codes.length + 3 }, (_, i) => `<c s="${i}"><v>${serial}</v></c>`).join('')}</row>`;
  const read = async (serial: string, workbookPr = '') => (await texts(await withWorkbook(workbookPr, { styles, sheet: row(serial) })))[0]!.slice(1);
  const n = '45933';
  const d = '2025-10-03';
  expect(await read(n)).toEqual([n, n, n, d, n, d, n, n, n, n, d, n, d, d]);
  // The 1904 flag is 1 or true, in any case; anything else counts from 1900.
  for (const flag of ['1', 'true', 'TRUE']) expect((await read('44471', `<workbookPr date1904="${flag}"/>`))[13]).toBe(d);
  for (const flag of ['0', 'false', '']) expect((await read('45933', `<workbookPr date1904="${flag}"/>`))[13]).toBe(d);
  // A time of day alone, and a number below zero, are never a day: in a 1904 workbook 0 would be its first day.
  expect((await read('0.5', '<workbookPr date1904="1"/>'))[13]).toBe('0.5');
  expect((await read('1', '<workbookPr date1904="1"/>'))[13]).toBe('1904-01-02');
  expect((await read('-1'))[13]).toBe('-1');
  expect((await read('-1', '<workbookPr date1904="true"/>'))[13]).toBe('-1');
});

test('the sheets listed are the worksheets, the hidden after the others, each found by its relationship; hidden lines and merged cells read as they are', async () => {
  const sheetPart = (rows: string) => `<worksheet xmlns="${MAIN}"><sheetData>${rows}</sheetData><mergeCells count="1"><mergeCell ref="A2:B2"/></mergeCells></worksheet>`;
  const bytes = await zipOf({
    '[Content_Types].xml': '<Types/>',
    'xl/workbook.xml': `<workbook xmlns="${MAIN}" xmlns:r="${REL_NS}"><sheets>`
      + '<sheet name="Lookup" sheetId="1" state="hidden" r:id="rId1"/><sheet name="Chart" sheetId="2" r:id="rId3"/>'
      + '<sheet name="Loads" sheetId="3" r:id="rId2"/><sheet name="Secret" sheetId="4" state="veryHidden" r:id="rId4"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships>'
      + `<Relationship Id="rId1" Type="${REL_NS}/worksheet" Target="worksheets/sheet2.xml"/>`
      + `<Relationship Id="rId2" Type="${REL_NS}/worksheet" Target="/xl/worksheets/sheet1.xml"/>`
      + `<Relationship Id="rId3" Type="${REL_NS}/chartsheet" Target="chartsheets/sheet1.xml"/>`
      + `<Relationship Id="rId4" Type="${REL_NS}/worksheet" Target="./worksheets/../worksheets/Sheet3.XML"/></Relationships>`,
    'xl/worksheets/sheet1.xml': sheetPart('<row r="1" hidden="1"><c r="A1"><v>1</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Merged</t></is></c><c r="B2"/></row>'),
    'xl/worksheets/sheet2.xml': sheetPart('<row r="1"><c r="A1" t="inlineStr"><is><t>lookup</t></is></c></row>'),
    'xl/worksheets/sheet3.xml': sheetPart('<row r="1"><c r="A1" t="inlineStr"><is><t>secret</t></is></c></row>'),
    'xl/chartsheets/sheet1.xml': '<chartsheet/>',
  });
  const book = await openWorkbook(bytes);
  expect(book.sheets).toEqual(['Loads', 'Lookup', 'Secret']);
  expect([await texts(bytes, 0), await texts(bytes, 1), await texts(bytes, 2)]).toEqual([[[1, '1'], [2, 'Merged']], [[1, 'lookup']], [[1, 'secret']]]);
  for (const sheet of [3, -1, 0.5]) await expect(all(book.lines(sheet))).rejects.toMatchObject(refusal(M.sheet));
  // A sheet whose relationship is not there is a damaged workbook; a workbook of only a chart has no sheet to read.
  const noRel = await zipOf({ 'xl/workbook.xml': '<workbook><sheets><sheet name="A" id="rId9"/></sheets></workbook>', 'xl/_rels/workbook.xml.rels': '<Relationships/>' });
  await expect(openWorkbook(noRel)).rejects.toMatchObject(refusal(M.unreadable));
  const onlyChart = await zipOf({
    'xl/workbook.xml': '<workbook><sheets><sheet name="C" id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': `<Relationships><Relationship Id="rId1" Type="${REL_NS}/chartsheet" Target="chartsheets/sheet1.xml"/></Relationships>`,
    'xl/chartsheets/sheet1.xml': '<chartsheet/>',
  });
  await expect(openWorkbook(onlyChart)).rejects.toMatchObject(refusal(M.unreadable));
});

test('cells as programs write them: quotes of either kind, CDATA, comments, cells and lines left out, empty values, numbers that are not numbers, formulas\' kept values, ticks, errors and days', async () => {
  const bytes = await workbook({
    strings: ['<si><t xml:space="preserve">  padded  </t></si>', '<si><t><![CDATA[<b>&]]></t></si>'],
    sheets: {
      S: '<!-- made by hand --><?pi x?>'
        + "<row r='1'><c r='A1' t='s'><v>0</v></c><c r='AA1'><v>3</v></c></row>"
        + '<row r="2"><c r="A2"><v></v></c><c r="B2"><v> </v></c><c r="C2"><v/></c><c r="D2"/></row>'
        + '<row r="3"><c r="A3"><v>0x1F</v></c><c r="B3"><v>Infinity</v></c><c r="C3"><v>1e400</v></c><c r="D3"><v>+.5</v></c><c r="E3" t="s"><v>1</v></c><c r="F3"><v>-0</v></c></row>'
        + '<row r="4"><c r="B4" t="str"><f>X</f><v>a_x0009_b</v></c><c r="C4" t="b"><v>true</v></c><c r="D4" t="b"><v>maybe</v></c>'
        + '<c r="E4" t="e"><f>1/0</f><v>#N/A</v></c><c r="F4" t="d"><v>2025-02-30</v></c><c r="G4" t="d"><v>2025-10-03T00:00:00.000Z</v></c><c r="H4"><f>NOW()</f></c></row>',
    },
  });
  const read = await all((await openWorkbook(bytes)).lines(0));
  expect(read.map((l) => [l.line, ...l.cells.map(cellText)])).toEqual([
    [1, '  padded  ', ...Array.from({ length: 25 }, () => ''), '3'],
    [3, '0x1F', 'Infinity', '1e400', '0.5', '<b>&', '0'],
    [4, '', 'a\tb', 'Yes', 'maybe', '#N/A', '2025-02-30', '2025-10-03'],
  ]);
  expect(read[1]!.cells.map((c) => c?.t)).toEqual(['text', 'text', 'text', 'number', 'text', 'number']);
  expect(read[2]!.cells.map((c) => c?.t)).toEqual([undefined, 'text', 'bool', 'text', 'text', 'text', 'date']);
  // A shared text that is not there: past the end of the list, or in a workbook with no shared text at all.
  await expect(texts(await workbook({ strings: ['<si><t>a</t></si>'], sheets: { S: '<row r="1"><c r="A1" t="s"><v>1</v></c></row>' } }))).rejects.toMatchObject(refusal(M.unreadable));
  await expect(texts(await bare('<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>'))).rejects.toMatchObject(refusal(M.unreadable));
});

test('a line is bounded as it is read: a value past the 200th column is refused when it is met, and empty formatted cells far to the right are passed over', async () => {
  const sheet = (rows: string) => workbook({ sheets: { S: rows } });
  // GR is the 200th column, GS the 201st.
  const wide = await texts(await sheet('<row r="1"><c r="GR1"><v>1</v></c><c r="ZZ1" s="0"/><c r="XFD1"/></row>'));
  expect([wide[0]!.length, wide[0]![200]]).toEqual([201, '1']);
  const lines: number[] = [];
  const refused = async () => {
    for await (const l of (await openWorkbook(await sheet('<row r="1"><c r="A1"><v>1</v></c></row><row r="2"><c r="GS2"><v>1</v></c></row>'))).lines(0)) lines.push(l.line);
  };
  await expect(refused()).rejects.toMatchObject(refusal(M.tooManyColumns));
  expect(lines).toEqual([1]);
  await expect(texts(await sheet(`<row r="1">${'<c><v>1</v></c>'.repeat(201)}</row>`))).rejects.toMatchObject(refusal(M.tooManyColumns));
  expect((await texts(await sheet(`<row r="1">${'<c><v>1</v></c>'.repeat(200)}</row>`)))[0]!.length).toBe(201);
});

test('the XML scanner: white space between lines is not one long text, a > inside a value or a comment ends nothing, line ends are read as XML reads them', () => {
  const scan = (xml: string, max = 100) => {
    const scanner = new XmlScanner(max);
    return [...scanner.push(xml), ...scanner.end()];
  };
  expect(scan(`<a>${' '.repeat(60)}<b/>${' '.repeat(60)}</a>`).filter((e) => e.t !== 'text')).toHaveLength(3);
  expect(scan('<b x="a>b"/>')).toEqual([{ t: 'open', name: 'b', attrs: { x: 'a>b' }, empty: true }]);
  expect(scan('<a><!-- a > b --></a>')).toEqual([{ t: 'open', name: 'a', attrs: {}, empty: false }, { t: 'close', name: 'a' }]);
  expect(scan('<a>x\r\ny\rz&#13;</a>')[1]).toEqual({ t: 'text', text: 'x\ny\nz\r' });
  // A namespace's declaration does not take the place of an attribute with the same local name, before or after it.
  expect(scan('<c xmlns:r="ns" r="A1"/>')[0]).toMatchObject({ attrs: { r: 'A1' } });
  expect(scan('<c r="A1" xmlns:r="ns"/>')[0]).toMatchObject({ attrs: { r: 'A1' } });
  for (const bad of ['<a>&#0;</a>', '<a>& b</a>', '<a>a & b;</a>', '<a>&#xD800;</a>', '< a>', '<a><!ELEMENT a ANY></a>', '<a><!-- never closed']) {
    expect([bad, (() => { try { scan(bad); return null; } catch (err) { return err; } })()]).toEqual([bad, expect.objectContaining(refusal(M.unreadable))]);
  }
});

/** Bytes in pieces of `size`, as an inflater might give them. */
async function* inPieces(bytes: Buffer, size: number): AsyncGenerator<Buffer> {
  for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size);
}

test('a sheet and its shared text read the same however their bytes fall: tags, entities, CDATA and characters of several bytes split anywhere', async () => {
  const strings = Buffer.from('<?xml version="1.0"?>\n<sst><si><t>zero</t></si><si><r><t>line_x000D__x000A_</t></r><r><rPr><b/></rPr><t>two ✓</t></r></si><si><t>cr\r\nlf</t></si></sst>');
  const sheet = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\r\n<x:worksheet xmlns:x="${MAIN}"><x:sheetData>\r\n`
    + '  <x:row r="1"><x:c r="A1" t="inlineStr"><x:is><x:r><x:t xml:space=\'preserve\'>Caf&#233; é </x:t></x:r><x:r><x:t>🚜&amp;中</x:t></x:r>'
    + '<x:rPh sb="0" eb="1"><x:t>フ</x:t></x:rPh></x:is></x:c><x:c r="B1" s="1"><x:v>45933.5</x:v></x:c><x:c r="C1"><x:v>-1.25E+3</x:v></x:c></x:row>\r\n'
    + '  <x:row r="3"><x:c r="B3" t="s"><x:v>1</x:v></x:c><!-- a <comment> --><x:c r="C3" t="str"><x:v><![CDATA[a]]]]><![CDATA[>b]]></x:v></x:c></x:row>\r\n'
    + '</x:sheetData></x:worksheet>');
  const expected: SheetLine[] = [
    { line: 1, cells: [{ t: 'text', v: 'Café é 🚜&中' }, { t: 'date', v: '2025-10-03' }, { t: 'number', v: '-1250' }] },
    { line: 3, cells: [null, { t: 'text', v: 'line\r\ntwo ✓' }, { t: 'text', v: 'a]]>b' }] },
  ];
  for (const size of [1, 2, 3, 7, 4096]) {
    const book: WorkbookParts = { strings: await sharedStrings(inPieces(strings, size), 100), formats: [null, { t: 'day' }], date1904: false, maxCellChars: 100, maxSheetText: IMPORT_LIMITS.sheetText };
    expect([size, book.strings]).toEqual([size, ['zero', 'line\r\ntwo ✓', 'cr\nlf']]);
    expect([size, await all(sheetLines(inPieces(sheet, size), book))]).toEqual([size, expected]);
  }
  // Through the zip: more than 64 KB of cells of characters of two and four bytes, so the inflater's pieces split some.
  const words = Array.from({ length: 4000 }, (_, i) => `é${i}🚜中`);
  const bytes = await workbook({ sheets: { S: words.map((w, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="inlineStr"><is><t>${w}</t></is></c></row>`).join('') } });
  expect((await texts(bytes)).map((l) => l[1])).toEqual(words);
});

/** A zip of one stored entry made by hand; `localExtra` is an extra field only the local header has. */
function storedZip(name: string, data: Buffer, o: { localExtra?: Buffer; size?: number; comment?: string } = {}): Buffer {
  const nameBytes = Buffer.from(name);
  const extra = o.localExtra ?? Buffer.alloc(0);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc32(data), 14);
  local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26); local.writeUInt16LE(extra.length, 28);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc32(data), 16);
  central.writeUInt32LE(data.length, 20); central.writeUInt32LE(o.size ?? data.length, 24); central.writeUInt16LE(nameBytes.length, 28);
  const comment = Buffer.from(o.comment ?? '');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + nameBytes.length, 12);
  end.writeUInt32LE(30 + nameBytes.length + extra.length + data.length, 16); end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([local, nameBytes, extra, data, central, nameBytes, end, comment]);
}

test('a zip that is not what a workbook is, or not a zip at all, is refused; one with a comment or a local header of its own is read', async () => {
  const over = () => new Error('over');
  const unreadable = expect.objectContaining(refusal(M.unreadable));
  const opened = (bytes: Buffer) => { try { ZipFile.open(bytes); return null; } catch (err) { return err; } };
  // An .xls file (or a workbook saved with a password) renamed .xlsx, no bytes, a CSV file.
  const ole = Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(1024)]);
  expect([opened(ole), opened(Buffer.alloc(0)), opened(Buffer.from('a,b\n1,2\n'))]).toEqual([unreadable, unreadable, unreadable]);
  const good = await zipOf({ 'a.txt': 'alpha', 'b.txt': 'beta' });
  const end = good.length - 22;
  const changed = (at: number, write: (b: Buffer) => void) => { const b = Buffer.from(good); write(b); return opened(b); };
  // ZIP64's markers, in the end record and in an entry; more entries than a workbook has; a directory outside the bytes.
  expect(changed(end, (b) => { b.writeUInt16LE(0xffff, end + 8); b.writeUInt16LE(0xffff, end + 10); })).toEqual(unreadable);
  const first = good.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  expect(changed(first, (b) => b.writeUInt32LE(0xffffffff, first + 24))).toEqual(unreadable);
  expect(changed(end, (b) => { b.writeUInt16LE(10_001, end + 8); b.writeUInt16LE(10_001, end + 10); })).toEqual(unreadable);
  expect(changed(end, (b) => b.writeUInt32LE(good.length, end + 16))).toEqual(unreadable);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  expect(opened(Buffer.concat([good.subarray(0, end), locator, good.subarray(end)]))).toEqual(unreadable);
  // The same name twice, in other capitals: part names are matched ignoring case.
  expect(opened(await zipOf({ 'xl/workbook.xml': '<a/>', 'XL/Workbook.xml': '<b/>' }))).toEqual(unreadable);
  const zip = ZipFile.open(await zipOf({ 'XL/WorkBook.xml': '<a/>', '../../outside.txt': 'x' }));
  expect([zip.has('xl/workbook.xml'), zip.has('../../outside.txt'), zip.has('outside.txt')]).toEqual([true, true, false]);
  // A comment after the end record; an extra field in the local header only; a local header that is not one.
  const data = Buffer.from('stored');
  expect(await ZipFile.open(storedZip('s.txt', data, { comment: 'made by hand PK\u0005\u0006' })).text('s.txt', 100, over)).toBe('stored');
  expect(await ZipFile.open(storedZip('s.txt', data, { localExtra: Buffer.alloc(9, 1) })).text('s.txt', 100, over)).toBe('stored');
  const notLocal = storedZip('s.txt', data);
  notLocal.writeUInt32LE(0, 0);
  await expect(ZipFile.open(notLocal).text('s.txt', 100, over)).rejects.toEqual(unreadable);
  // A stored entry whose size the directory gets wrong: past the limit, the limit is what is said; within it, the file is damaged.
  const lying = ZipFile.open(storedZip('s.txt', data, { size: 3 }));
  await expect(lying.text('s.txt', 4, over)).rejects.toThrow('over');
  await expect(lying.text('s.txt', 100, over)).rejects.toEqual(unreadable);
  // Text that is not UTF-8.
  await expect(ZipFile.open(storedZip('s.txt', Buffer.from([0x61, 0xff, 0x62]))).text('s.txt', 100, over)).rejects.toEqual(unreadable);
});

test('a reader stopped early lets go of its sheet, and the same workbook reads again whole', async () => {
  const book = await openWorkbook(await workbook({ sheets: { S: '<row r="1"><c><v>1</v></c></row><row r="2"><c><v>2</v></c></row><row r="3"><c><v>3</v></c></row>' } }));
  for await (const line of book.lines(0)) {
    expect(line.line).toBe(1);
    break;
  }
  expect((await all(book.lines(0))).map((l) => l.line)).toEqual([1, 2, 3]);
});

test('a stored import file is opened from the file store: a file that is gone, and one larger than an import file can be, are refused', async () => {
  const store = (bytes: Buffer | null, size = bytes?.length ?? 0): FileStore => ({
    get: async () => {
      if (bytes === null) throw new FileMissing();
      return { stream: Readable.from([bytes]), size };
    },
    put: async () => { throw new Error('not used'); },
    delete: async () => {},
    exists: async () => bytes !== null,
  });
  const csv = await openSheet(store(csvOf(['Ticket'], [['T-1']])), 'k', 'csv');
  expect([csv.sheets, (await all(csv.lines(0))).length]).toEqual([[], 2]);
  await expect(all(csv.lines(1))).rejects.toMatchObject(refusal(M.sheet));
  const book = await openSheet(store(await exported(['Ticket'], [[{ t: 'text', v: 'T-1' }]])), 'k', 'xlsx');
  expect(await all(book.lines(0))).toHaveLength(2);
  await expect(openSheet(store(null), 'k', 'csv')).rejects.toMatchObject({ code: 'not_found', message: M.gone });
  await expect(openSheet(store(Buffer.alloc(10), IMPORT_LIMITS.maxFileBytes + 1), 'k', 'csv')).rejects.toMatchObject(refusal(M.unreadable));
  await expect(openSheet(store(Buffer.alloc(IMPORT_LIMITS.maxFileBytes + 1), 10), 'k', 'csv')).rejects.toMatchObject(refusal(M.unreadable));
});

// 50,000 lines are written and read back whole; on a busy machine that can take well past the default 20 s.
test('the export\'s own workbook of 50,000 lines of every kind of cell reads back exactly as it was written', { timeout: 180_000 }, async () => {
  const LINES = IMPORT_LIMITS.maxLines;
  const first = Date.UTC(2000, 0, 1);
  const day = (i: number) => new Date(first + i * 86_400_000).toISOString().slice(0, 10);
  const row = (i: number): ExportCell[] => [
    { t: 'text', v: `T-${i} <&> "q" é🚜 _x0041_ ${i % 2 ? '=SUM(A1)' : ''}` },
    { t: 'number', v: `${i}.25` },
    { t: 'number', v: String(-i) },
    { t: 'date', v: i % 1000 === 0 ? '1899-12-31' : day(i) },
    i % 3 === 0 ? { t: 'empty' } : { t: 'digits', v: `000${i}` },
    { t: 'text', v: 'end' },
  ];
  const expected = (i: number): SheetLine => ({
    line: i + 1,
    cells: [
      { t: 'text', v: `T-${i} <&> "q" é🚜 _x0041_ ${i % 2 ? '=SUM(A1)' : ''}` },
      { t: 'number', v: `${i}.25` },
      { t: 'number', v: String(-i) },
      i % 1000 === 0 ? { t: 'text', v: '1899-12-31' } : { t: 'date', v: day(i) },
      i % 3 === 0 ? null : { t: 'text', v: `000${i}` },
      { t: 'text', v: 'end' },
    ],
  });
  function* rows(): Generator<ExportCell[]> {
    for (let i = 1; i <= LINES; i += 1) yield row(i);
  }
  const out = new PassThrough();
  const [, bytes] = await Promise.all([writeXlsx(['Ticket', 'Net', 'Less', 'Date', 'Long', 'End'], rows(), out), buffer(out)]);
  const book = await openWorkbook(bytes);
  let count = 0;
  const wrong: unknown[] = [];
  for await (const line of book.lines(0)) {
    count += 1;
    if (line.line === 1) continue;
    const want = expected(line.line - 1);
    if (JSON.stringify(line) !== JSON.stringify(want) && wrong.length < 3) wrong.push([line, want]);
  }
  expect([count, wrong]).toEqual([LINES + 1, []]);
});

test('any bytes give lines or a refusal in words: a good workbook cut short at 200 places and with bytes changed at 200', async () => {
  const good = await workbook({
    strings: ['<si><t>Ticket</t></si>', '<si><r><t>North </t></r><r><t>40</t></r></si>'],
    styles: '<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs>',
    sheets: {
      Loads: '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>Date</t></is></c></row>'
        + '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" s="1"><v>45933</v></c><c r="C2" t="b"><v>1</v></c></row>',
      Other: '<row r="1"><c r="A1"><v>2</v></c></row>',
    },
  });
  let seed = 20251003;
  const random = (below: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((seed / 2_147_483_648) * below);
  };
  const words = new Set<string>(Object.values(M));
  const outcome = async (bytes: Buffer): Promise<unknown> => {
    try {
      const book = await openWorkbook(bytes);
      for (let i = 0; i < book.sheets.length; i += 1) await all(book.lines(i));
      return 'read';
    } catch (err) {
      return err instanceof AppError && err.code === 'invalid' && words.has(err.message) ? 'refused' : err;
    }
  };
  const results: unknown[] = [];
  for (let i = 0; i < 200; i += 1) results.push(await outcome(good.subarray(0, random(good.length))));
  for (let i = 0; i < 200; i += 1) {
    const changed = Buffer.from(good);
    for (let k = 0; k <= random(3); k += 1) {
      const at = random(changed.length);
      changed[at] = changed[at]! ^ (1 + random(255));
    }
    results.push(await outcome(changed));
  }
  expect(results.filter((r) => r !== 'read' && r !== 'refused')).toEqual([]);
  expect(results.slice(0, 200).every((r) => r === 'refused')).toBe(true);
});

// Every pattern and loop over a file's content takes time that grows with the content's length, not its square:
// each test below puts content at its limit through one of them.

test('a cell\'s number is read by its spelling only, and a cell of the longest length that is almost a number is read as text at once', async () => {
  const spellings = ['1', '1.', '.5', '1.5e-7', '+.5', '-0', '1e400', '0x1F', '', '.', '1.2.3'];
  const cells = spellings.map((v, i) => `<c r="${'ABCDEFGHIJK'[i]}1"><v>${v}</v></c>`).join('');
  const [line] = await all((await openWorkbook(await workbook({ sheets: { S: `<row r="1">${cells}</row>` } }))).lines(0));
  expect(line!.cells).toEqual([
    { t: 'number', v: '1' }, { t: 'number', v: '1' }, { t: 'number', v: '0.5' }, { t: 'number', v: '0.00000015' }, { t: 'number', v: '0.5' },
    { t: 'number', v: '0' }, { t: 'text', v: '1e400' }, { t: 'text', v: '0x1F' }, null, { t: 'text', v: '.' }, { t: 'text', v: '1.2.3' },
  ]);
  const long = `${'1'.repeat(IMPORT_LIMITS.maxCellChars - 1)}x`;
  const rows = Array.from({ length: 12 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${long}</v></c></row>`).join('');
  const read = await all((await openWorkbook(await workbook({ sheets: { S: rows } }))).lines(0));
  expect(read.map((l) => [l.line, l.cells[0]?.t, cellText(l.cells[0] ?? null).length])).toEqual(Array.from({ length: 12 }, (_, i) => [i + 1, 'text', IMPORT_LIMITS.maxCellChars]));
});

test('a tag of the longest length is read at once when it is attributes, and refused at once when it is not', () => {
  const MOST_TAG = 65_536;
  const scan = (xml: string) => {
    const scanner = new XmlScanner(100);
    return [...scanner.push(xml), ...scanner.end()];
  };
  const noValue = `<a ${'b'.repeat(MOST_TAG - 5)}/>`;
  expect(noValue).toHaveLength(MOST_TAG);
  expect(() => scan(noValue)).toThrow(expect.objectContaining(refusal(M.unreadable)));
  let attrs = '';
  for (let i = 0; attrs.length < MOST_TAG - 20; i += 1) attrs += ` b${i}="${i}"`;
  const valid = `<a${attrs}/>`;
  const [open] = scan(valid);
  expect([valid.length <= MOST_TAG, open?.t === 'open' && Object.keys(open.attrs).length]).toEqual([true, attrs.split('=').length - 1]);
  // After its attributes a tag holds only white space: anything else is not XML.
  for (const bad of ['<a b="1" c/>', '<a b="1"c="2"/>', '<a b="1" "x"/>', '<a b=1/>']) {
    expect([bad, (() => { try { scan(bad); return null; } catch (err) { return err; } })()]).toEqual([bad, expect.objectContaining(refusal(M.unreadable))]);
  }
  expect(scan('<a  b = "1"\n\tc=\'2\'  />')[0]).toEqual({ t: 'open', name: 'a', attrs: { b: '1', c: '2' }, empty: true });
});

test('a number format is worked out once, however many cell formats use it; a code longer than a spreadsheet allows shows no day', async () => {
  const day255 = `yyyy-mm-dd${'\\x'.repeat(122)}d`;
  expect([day255.length, isDayFormat(day255), isDayFormat(`${day255}d`)]).toEqual([255, true, false]);
  const read = async (code: string) => {
    const styles = `<numFmts count="1"><numFmt numFmtId="164" formatCode="${code}"/></numFmts><cellXfs count="20000">${'<xf numFmtId="164"/>'.repeat(20_000)}</cellXfs>`;
    const book = await openWorkbook(await workbook({ styles, sheets: { S: '<row r="1"><c r="A1" s="0"><v>45933</v></c><c r="B1" s="19999"><v>45933</v></c></row>' } }));
    return (await all(book.lines(0)))[0]!.cells.map(cellText);
  };
  expect(await read(day255)).toEqual(['2025-10-03', '2025-10-03']);
  expect(await read(`yyyy${'\\x'.repeat(30_000)}`)).toEqual(['45933', '45933']);
});

test('text broken up by tags is held to a cell\'s length as it grows, so a long run is refused after reading little of it', async () => {
  const piece = `${'x'.repeat(50)}<b/>`;
  const sheet = Buffer.from(`<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${piece.repeat(20_000)}</t></is></c></row></sheetData></worksheet>`);
  const strings = Buffer.from(`<sst><si><t>${piece.repeat(20_000)}</t></si></sst>`);
  let taken = 0;
  async function* counted(bytes: Buffer): AsyncGenerator<Buffer> {
    for await (const p of inPieces(bytes, 1024)) {
      taken += p.length;
      yield p;
    }
  }
  const book: WorkbookParts = { strings: [], formats: [], date1904: false, maxCellChars: 100, maxSheetText: IMPORT_LIMITS.sheetText };
  await expect(all(sheetLines(counted(sheet), book))).rejects.toMatchObject(refusal(M.unreadable));
  expect([taken < 2048, sheet.length]).toEqual([true, sheet.length]);
  taken = 0;
  await expect(sharedStrings(counted(strings), 100)).rejects.toMatchObject(refusal(M.unreadable));
  expect(taken).toBeLessThan(2048);
});

test('rich text is held to a cell\'s length as it will be read: runs heavy with escapes that fit once read are read, however the bytes fall, and at the longest length at once', async () => {
  // A long run, then a run of escapes: 160 characters as written, 100 as read.
  const fits = Buffer.from(`<sst><si><r><t>${'x'.repeat(90)}</t></r><r><t>${'_x000D_'.repeat(10)}</t></r></si></sst>`);
  const over = Buffer.from(`<sst><si><r><t>${'x'.repeat(90)}</t></r><r><t>${'_x000D_'.repeat(11)}</t></r></si></sst>`);
  for (const size of [1, 2, 3, 5, 7, 4096]) {
    expect([size, await sharedStrings(inPieces(fits, size), 100)]).toEqual([size, [`${'x'.repeat(90)}${'\r'.repeat(10)}`]]);
    await expect(sharedStrings(inPieces(over, size), 100)).rejects.toMatchObject(refusal(M.unreadable));
  }
  // Inline, an escape split by the end of a piece, and text that only looks like the start of one.
  const sheet = Buffer.from(`<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><r><t>${'y'.repeat(94)}</t></r><r><t>_x0041__x00_x0042_</t></r></is></c></row></sheetData></worksheet>`);
  const book: WorkbookParts = { strings: [], formats: [], date1904: false, maxCellChars: 100, maxSheetText: IMPORT_LIMITS.sheetText };
  for (const size of [1, 4, 6, 4096]) expect([size, (await all(sheetLines(inPieces(sheet, size), book))).map((l) => l.cells)]).toEqual([size, [[{ t: 'text', v: `${'y'.repeat(94)}A_x00B` }]]]);
  // At the longest length a cell may be: runs of escapes, each as long as a run may be as written, read in pieces of one byte.
  const run = '_x0041_'.repeat(Math.floor(IMPORT_LIMITS.maxCellChars / 7));
  const runs = Math.floor(IMPORT_LIMITS.maxCellChars / (run.length / 7));
  const long = Buffer.from(`<sst><si>${`<r><t>${run}</t></r>`.repeat(runs)}</si></sst>`);
  const [read] = await sharedStrings(inPieces(long, 1), IMPORT_LIMITS.maxCellChars);
  expect([read?.length, read === 'A'.repeat(read?.length ?? 0), (read?.length ?? 0) <= IMPORT_LIMITS.maxCellChars]).toEqual([runs * (run.length / 7), true, true]);
});

test('a single text heavy with escapes that fits a cell once read is read; one longer once read is refused, at the longest at once', async () => {
  const strings = (si: string, max: number) => sharedStrings(inPieces(Buffer.from(`<sst>${si}</sst>`), 4096), max);
  expect(await strings(`<si><t>${'_x000D_'.repeat(100)}</t></si>`, 100)).toEqual(['\r'.repeat(100)]);
  await expect(strings(`<si><t>${'_x000D_'.repeat(101)}</t></si>`, 100)).rejects.toMatchObject(refusal(M.unreadable));
  expect((await strings(`<si><t>${'_x000D_'.repeat(5000)}</t></si>`, IMPORT_LIMITS.maxCellChars))[0]).toHaveLength(5000);
  // Inline in a sheet, the same.
  const book: WorkbookParts = { strings: [], formats: [], date1904: false, maxCellChars: 100, maxSheetText: IMPORT_LIMITS.sheetText };
  const inline = (n: number) => Buffer.from(`<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${'_x0041_'.repeat(n)}</t></is></c></row></sheetData></worksheet>`);
  expect((await all(sheetLines(inPieces(inline(100), 7), book)))[0]!.cells).toEqual([{ t: 'text', v: 'A'.repeat(100) }]);
  await expect(all(sheetLines(inPieces(inline(101), 7), book))).rejects.toMatchObject(refusal(M.unreadable));
  // At the longest a run may be as written: read in pieces of one byte.
  const longest = '_x0041_'.repeat(IMPORT_LIMITS.maxCellChars);
  expect((await sharedStrings(inPieces(Buffer.from(`<sst><si><t>${longest}</t></si></sst>`), 1), IMPORT_LIMITS.maxCellChars))[0]).toHaveLength(IMPORT_LIMITS.maxCellChars);
});

test('a text inside an open text is refused, not read as an empty cell', async () => {
  const strings = (si: string) => sharedStrings(inPieces(Buffer.from(`<sst>${si}</sst>`), 4096), 100);
  await expect(strings('<si><t>xxx<t/>yyy</t></si>')).rejects.toMatchObject(refusal(M.unreadable));
  await expect(strings('<si><t>xxx<t>yyy</t></t></si>')).rejects.toMatchObject(refusal(M.unreadable));
  await expect(all((await openWorkbook(await bare('<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>a<t/>b</t></is></c></row></sheetData></worksheet>'))).lines(0)))
    .rejects.toMatchObject(refusal(M.unreadable));
  // Texts one after another, an empty one among them, and a phonetic one: read as before.
  expect(await strings('<si><r><t>a</t></r><r><t/></r><r><t>b</t></r><rPh><t>p</t></rPh></si>')).toEqual(['ab']);
});

test('the name of an element left open is bounded, so the names held while elements are open are bounded', () => {
  const scan = (xml: string) => {
    const scanner = new XmlScanner(100);
    return [...scanner.push(xml), ...scanner.end()];
  };
  const name = (n: number) => `x:${'n'.repeat(n - 2)}`;
  expect(scan(`<${name(256)}>t</${name(256)}>`)).toHaveLength(3);
  expect(() => scan(`<${name(257)}>t</${name(257)}>`)).toThrow(expect.objectContaining(refusal(M.unreadable)));
  // Nested to the deepest, each at the longest name: read; an element written empty holds nothing open, so its name is a tag's.
  const deep = `${`<${name(256)}>`.repeat(256)}${`</${name(256)}>`.repeat(256)}`;
  expect(scan(deep)).toHaveLength(512);
  expect(scan(`<a><${name(1000)} b="1"/></a>`)).toHaveLength(3);
});

test('a stored entry is read in more than one turn of the event loop, as an inflated one is', async () => {
  const zip = ZipFile.open(storedZip('s.txt', Buffer.alloc(20_000, 0x61)));
  let turned = false;
  setImmediate(() => { turned = true; });
  const seen: boolean[] = [];
  for await (const piece of zip.read('s.txt', 100_000, () => new Error('over'))) seen.push(turned && piece.length > 0);
  expect([seen.length > 1, seen[0], seen[seen.length - 1]]).toEqual([true, false, true]);
});

test('elements must close in order and all close: a line inside a line, a close of another element, and a part that stops inside one are refused', async () => {
  const scan = (xml: string) => {
    const scanner = new XmlScanner(100);
    return [...scanner.push(xml), ...scanner.end()];
  };
  for (const bad of ['<a></b>', '<a><b></a>', '</a>', '<a><b/>', '<x:a></y:a>']) {
    expect([bad, (() => { try { scan(bad); return null; } catch (err) { return err; } })()]).toEqual([bad, expect.objectContaining(refusal(M.unreadable))]);
  }
  expect(scan('<x:a><b/></x:a>')).toHaveLength(3);
  const part = (rows: string) => bare(`<worksheet><sheetData>${rows}</sheetData></worksheet>`);
  await expect(all((await openWorkbook(await part('<row r="1"><c r="A1"><v>1</v></c><row r="2"><c r="A2"><v>2</v></c></row></row>'))).lines(0)))
    .rejects.toMatchObject(refusal(M.unreadable));
  await expect(all((await openWorkbook(await part('<row r="1"><c r="A1"><c r="B1"><v>2</v></c><v>1</v></c></row>'))).lines(0)))
    .rejects.toMatchObject(refusal(M.unreadable));
  await expect(all((await openWorkbook(await bare('<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c>'))).lines(0)))
    .rejects.toMatchObject(refusal(M.unreadable));
});

test('a text of white space only past the 200th column is passed over as in a CSV file; a letter there is still refused', async () => {
  const thirty = Array.from({ length: 30 }, (_, i) => `<c t="inlineStr"><is><t>c${i}</t></is></c>`).join('');
  const book = await workbook({
    strings: ['<si><t xml:space="preserve"> </t></si>'],
    sheets: { S: `<row r="1">${thirty}<c r="ZZ1" t="inlineStr"><is><t xml:space="preserve"> </t></is></c></row><row r="2">${thirty}<c r="ZZ2" t="s"><v>0</v></c></row>` },
  });
  expect((await texts(book)).map((l) => l.length - 1)).toEqual([30, 30]);
  const letter = await workbook({ sheets: { S: `<row r="1">${thirty}<c r="ZZ1" t="inlineStr"><is><t> a </t></is></c></row>` } });
  await expect(texts(letter)).rejects.toMatchObject(refusal(M.tooManyColumns));
});

test('a cell past the last column read costs nothing that grows with its text: a long shared text of spaces named by 15,800 cells there is looked at once, and counted never', async () => {
  /** The characters every `trim` and every pattern looks at while `work` runs, and what `work` gave. */
  const looked = async <T>(work: () => Promise<T>) => {
    let chars = 0;
    const { trim } = String.prototype;
    const { test: matches, exec } = RegExp.prototype;
    vi.spyOn(String.prototype, 'trim').mockImplementation(function (this: string) {
      chars += this.length;
      return trim.call(this);
    });
    vi.spyOn(RegExp.prototype, 'test').mockImplementation(function (this: RegExp, s: string) {
      chars += String(s).length;
      return matches.call(this, s);
    });
    vi.spyOn(RegExp.prototype, 'exec').mockImplementation(function (this: RegExp, s: string) {
      chars += String(s).length;
      return exec.call(this, s);
    });
    try {
      return { result: await work(), chars };
    } finally {
      vi.restoreAllMocks();
    }
  };
  // Column 201 is GS; the cells after it run on to column 16,000, each naming the one shared text.
  const sheet = `<row r="1"><c r="A1" t="inlineStr"><is><t>Ticket</t></is></c><c r="GS1" t="s"><v>0</v></c>${'<c t="s"><v>0</v></c>'.repeat(15_799)}</row>`;
  const of = (text: string) => workbook({ strings: [`<si><t xml:space="preserve">${text}</t></si>`], sheets: { S: sheet } });
  const [longest, one] = [await of(' '.repeat(IMPORT_LIMITS.maxCellChars)), await of(' ')];
  // Counted never: a sheet text limit of ten characters still reads the line.
  const tiny: WorkbookLimits = { ...IMPORT_LIMITS, sheetText: 10 };
  const long = await looked(() => texts(longest, 0, tiny));
  const short = await looked(() => texts(one, 0, tiny));
  expect(long.result).toEqual([[1, 'Ticket']]);
  expect(short.result).toEqual([[1, 'Ticket']]);
  // The long text costs more than the short one by a few readings of it in all (reading the shared text, judging it
  // once), not by one or more for each of the 15,800 cells.
  expect(long.chars - short.chars).toBeLessThan(10 * IMPORT_LIMITS.maxCellChars);
});

test('the text a sheet\'s cells add up to is bounded while it is read: a shared text counts each time a cell names it, and past the limit the file is refused at once', async () => {
  /** The lines given before the read ended, and how it ended. */
  const until = async (bytes: Buffer, limits?: WorkbookLimits) => {
    const given: number[] = [];
    let ended: unknown = null;
    try {
      for await (const l of (await openWorkbook(bytes, limits)).lines(0)) given.push(l.line);
    } catch (err) {
      ended = err;
    }
    return { given: given.length, ended };
  };
  // Fifty lines of 200 cells, each naming one shared text of 10,000 characters: 100 million characters from a small
  // file. Thirty-three lines are 66 million; the thirty-fourth passes 64 MB, and the read stops there.
  const long = await workbook({
    strings: [`<si><t>${'x'.repeat(10_000)}</t></si>`],
    sheets: { S: Array.from({ length: 50 }, (_, l) => `<row r="${l + 1}">${'<c t="s"><v>0</v></c>'.repeat(200)}</row>`).join('') },
  });
  expect(long.length).toBeLessThan(20_000);
  expect(await until(long)).toEqual({ given: 33, ended: expect.objectContaining(refusal(M.sheetText)) });
  expect(IMPORT_LIMITS.sheetText).toBe(64 * 1_048_576);
  expect(M.sheetText).toBe('This sheet holds more text than can be imported at once (64 MB). Split it into smaller files.');

  // With a limit of 1,000 characters: ten lines of ten cells of ten characters, shared or written in the cell, are
  // exactly the limit and read whole; an eleventh is refused, after the ten were given.
  const small: WorkbookLimits = { ...IMPORT_LIMITS, sheetText: 1_000 };
  const ten = '<c t="s"><v>0</v></c>'.repeat(5) + `<c t="inlineStr"><is><t>${'y'.repeat(10)}</t></is></c>`.repeat(5);
  const rows = (n: number) => Array.from({ length: n }, (_, l) => `<row r="${l + 1}">${ten}</row>`).join('');
  const book = (n: number) => workbook({ strings: [`<si><t>${'x'.repeat(10)}</t></si>`], sheets: { S: rows(n) } });
  expect(await until(await book(10), small)).toEqual({ given: 10, ended: null });
  expect(await until(await book(11), small)).toEqual({ given: 10, ended: expect.objectContaining(refusal(M.sheetText)) });
  // Each reading counts afresh: the same sheet read again is read whole again.
  const opened = await openWorkbook(await book(10), small);
  expect((await all(opened.lines(0))).length).toBe(10);
  expect((await all(opened.lines(0))).length).toBe(10);
});

test('a workbook\'s percents read as the percent shown and its zero-padded codes as the text shown; any other custom number format reads the stored number', async () => {
  const styles = '<numFmts count="6"><numFmt numFmtId="164" formatCode="00000"/><numFmt numFmtId="165" formatCode="0.0%"/>'
    + '<numFmt numFmtId="166" formatCode="0000000000"/><numFmt numFmtId="167" formatCode="#,##0.00"/>'
    + '<numFmt numFmtId="168" formatCode="0.00%;[Red]\\-0.00%"/><numFmt numFmtId="169" formatCode="&quot;%&quot;0"/></numFmts>'
    + '<cellXfs count="10"><xf numFmtId="0"/><xf numFmtId="9"/><xf numFmtId="10"/><xf numFmtId="165"/><xf numFmtId="168"/>'
    + '<xf numFmtId="169"/><xf numFmtId="164"/><xf numFmtId="166"/><xf numFmtId="167"/><xf numFmtId="14"/></cellXfs>';
  const read = async (cells: [number, string][]) => {
    const row = cells.map(([s, v], i) => `<c r="${String.fromCharCode(65 + i)}1" s="${s}"><v>${v}</v></c>`).join('');
    const [line] = await all((await openWorkbook(await workbook({ styles, sheets: { S: `<row r="1">${row}</row>` } }))).lines(0));
    return line!.cells;
  };
  const number = (v: string) => ({ t: 'number', v });
  const text = (v: string) => ({ t: 'text', v });
  // Percents, built in (9, 10) and written (`0.0%`, a code of two sections): the number a hundred times over, by its digits.
  expect(await read([[1, '0.145'], [2, '1'], [3, '0.145'], [4, '-5.0000000000000001E-4'], [1, '1.5E-7'], [3, '0.30000000000000004'], [1, '0'], [2, '-12.5']]))
    .toEqual([number('14.5'), number('100'), number('14.5'), number('-0.05'), number('0.000015'), number('30.000000000000004'), number('0'), number('-1250')]);
  // A percent sign in quotes is text the format shows, not a percent; a plain number in General reads as it is.
  expect(await read([[5, '0.145'], [0, '0.145']])).toEqual([number('0.145'), number('0.145')]);
  // Zeros only: the text shown, padded to the format's width, a number past it in full, rounded to a whole one as shown, its sign kept.
  expect(await read([[6, '1234'], [7, '12345'], [6, '123456'], [6, '1234.5'], [6, '-1234'], [6, '0'], [6, '0.4']]))
    .toEqual([text('01234'), text('0000012345'), text('123456'), text('01235'), text('-01234'), text('00000'), text('00000')]);
  // Any other custom number format reads the stored number; a day's format still reads a day.
  expect(await read([[8, '1234.5'], [9, '45933']])).toEqual([number('1234.5'), { t: 'date', v: '2025-10-03' }]);
});

test('an entity name that every object inherits is not known, and an attribute named like one is the element\'s own', () => {
  const read = (xml: string) => {
    const scanner = new XmlScanner(100);
    return [...scanner.push(xml), ...scanner.end()];
  };
  for (const name of ['constructor', 'valueOf', 'toString', '__proto__', 'hasOwnProperty']) {
    expect(() => read(`<a>&${name};</a>`)).toThrow(expect.objectContaining(refusal(M.unreadable)));
    expect(() => read(`<a b="&${name};"/>`)).toThrow(expect.objectContaining(refusal(M.unreadable)));
  }
  const [open] = read('<a __proto__="x" constructor="y"/>');
  const attrs = open?.t === 'open' ? open.attrs : {};
  expect(Object.entries(attrs)).toEqual([['__proto__', 'x'], ['constructor', 'y']]);
  expect([Object.getPrototypeOf(attrs), attrs.toString]).toEqual([null, undefined]);
});

test('a NUL or half of a pair written as an escape is refused as `&#0;` is; a whole pair reads as its character, even across runs', async () => {
  const read = async (strings: string[], cells: string) =>
    (await all((await openWorkbook(await workbook({ strings, sheets: { S: `<row r="1">${cells}</row>` } }))).lines(0)))[0]?.cells.map(cellText);
  const shared = '<c r="A1" t="s"><v>0</v></c>';
  for (const bad of ['a_x0000_b', '_xD800_', 'x_xDC00_', '_xDE9C__xD83D_']) {
    await expect(read([`<si><t>${bad}</t></si>`], shared)).rejects.toMatchObject(refusal(M.unreadable));
    await expect(read([], `<c r="A1" t="inlineStr"><is><t>${bad}</t></is></c>`)).rejects.toMatchObject(refusal(M.unreadable));
    await expect(read([], `<c r="A1" t="str"><v>${bad}</v></c>`)).rejects.toMatchObject(refusal(M.unreadable));
  }
  expect(await read(['<si><t>_xD83D__xDE9C_ tractor</t></si>'], shared)).toEqual(['\u{1F69C} tractor']);
  expect(await read(['<si><r><t>_xD83D_</t></r><r><t>_xDE9C_</t></r></si>'], shared)).toEqual(['\u{1F69C}']);
  expect(await read([], '<c r="A1" t="str"><v>_xD83D__xDE9C_</v></c>')).toEqual(['\u{1F69C}']);
  // A shared text that no cell names is never read as a value, so it refuses nothing.
  expect(await read(['<si><t>fine</t></si>', '<si><t>_x0000_</t></si>'], shared)).toEqual(['fine']);
});

test('a sheet\'s name is cut at 255 characters, never through a pair', async () => {
  const named = (name: string) => zipOf({
    'xl/workbook.xml': `<workbook xmlns="${MAIN}"><sheets><sheet name="${name}" sheetId="1" id="r1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Type="x/worksheet" Target="worksheets/s.xml"/></Relationships>',
    'xl/worksheets/s.xml': '<worksheet><sheetData/></worksheet>',
  });
  expect((await openWorkbook(await named('n'.repeat(60_000)))).sheets).toEqual(['n'.repeat(255)]);
  expect((await openWorkbook(await named('n'.repeat(255)))).sheets).toEqual(['n'.repeat(255)]);
  expect((await openWorkbook(await named(`${'n'.repeat(254)}\u{1F69C}x`))).sheets).toEqual(['n'.repeat(254)]);
});

test('a fault of the reader\'s own is told before the file is answered as one that can\'t be read; a refusal and a damaged file are not faults', async () => {
  const faults: unknown[] = [];
  const told = (err: unknown) => { faults.push(err); };
  const good = await workbook({ sheets: { S: '<row r="1"><c r="A1"><v>1</v></c></row>' } });
  const fault = new RangeError('a fault of the reader');
  // While the workbook is opened.
  const push = vi.spyOn(XmlScanner.prototype, 'push').mockImplementation(() => { throw fault; });
  try {
    await expect(openWorkbook(good, IMPORT_LIMITS, told)).rejects.toMatchObject(refusal(M.unreadable));
  } finally {
    push.mockRestore();
  }
  expect(faults).toEqual([fault]);
  // While a sheet is read, through the import's own opening.
  const book = await openBytes(good, 'xlsx', undefined, told);
  const again = vi.spyOn(XmlScanner.prototype, 'push').mockImplementation(() => { throw fault; });
  try {
    await expect(all(book.lines(0))).rejects.toMatchObject(refusal(M.unreadable));
  } finally {
    again.mockRestore();
  }
  expect(faults).toEqual([fault, fault]);
  // A refusal, bytes that are not UTF-8 and a file that is no workbook are answered in words, and are no fault.
  await expect(all((await openWorkbook(await workbook({ sheets: { S: '<row r="1"><c r="GS1"><v>1</v></c></row>' } }), IMPORT_LIMITS, told)).lines(0)))
    .rejects.toMatchObject(refusal(M.tooManyColumns));
  await expect(all((await openWorkbook(await workbook({ sheets: { S: '' }, extra: { 'xl/worksheets/sheet1.xml': Buffer.from([0x3c, 0x61, 0x3e, 0xff, 0x3c, 0x2f, 0x61, 0x3e]) } }), IMPORT_LIMITS, told)).lines(0)))
    .rejects.toMatchObject(refusal(M.unreadable));
  await expect(openWorkbook(Buffer.from('not a zip'), IMPORT_LIMITS, told)).rejects.toMatchObject(refusal(M.unreadable));
  expect(faults).toHaveLength(2);
});
