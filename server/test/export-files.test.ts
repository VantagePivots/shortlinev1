import { PassThrough, Writable } from 'node:stream';
import { crc32, inflateRawSync } from 'node:zlib';
import { strFromU8, unzipSync } from 'fflate';
import { csvCell, guarded, writeCsv } from '../src/export/csv.js';
import type { ExportCell } from '../src/export/rows.js';
import { columnLetters, dateSerial, writeXlsx, xmlText } from '../src/export/xlsx.js';

const text = (v: string): ExportCell => ({ t: 'text', v });
const number = (v: string): ExportCell => ({ t: 'number', v });
const EMPTY: ExportCell = { t: 'empty' };

/** Everything a writer wrote to its stream, once it has ended it. */
async function written(write: (out: Writable) => Promise<void>): Promise<Buffer> {
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on('data', (c: Buffer) => chunks.push(c));
  await write(out);
  return Buffer.concat(chunks);
}

/** A zip's entries as its directory lists them, each checked against the bytes the file really holds. */
function entriesOf(zip: Buffer) {
  const end = zip.length - 22;
  expect(zip.readUInt32LE(end)).toBe(0x06054b50);
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  expect(at + zip.readUInt32LE(end + 12)).toBe(end);
  const entries: { name: string; size: number }[] = [];
  for (let i = 0; i < count; i++) {
    expect(zip.readUInt32LE(at)).toBe(0x02014b50);
    const [flags, method, crc, packed, size] = [zip.readUInt16LE(at + 8), zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 16), zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 24)];
    const nameLength = zip.readUInt16LE(at + 28);
    const offset = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    // The entry itself: its header names the same file, its data inflates to the size and checksum the directory gives,
    // and the descriptor after the data says the same.
    expect([zip.readUInt32LE(offset), zip.readUInt16LE(offset + 6), zip.readUInt16LE(offset + 8)]).toEqual([0x04034b50, flags, method]);
    expect([flags & 0x0008, method]).toEqual([0x0008, 8]);
    const dataAt = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
    expect(zip.toString('utf8', offset + 30, offset + 30 + nameLength)).toBe(name);
    const data = inflateRawSync(zip.subarray(dataAt, dataAt + packed));
    expect([name, data.length, crc32(data)]).toEqual([name, size, crc]);
    expect([zip.readUInt32LE(dataAt + packed), zip.readUInt32LE(dataAt + packed + 4), zip.readUInt32LE(dataAt + packed + 8), zip.readUInt32LE(dataAt + packed + 12)])
      .toEqual([0x08074b50, crc, packed, size]);
    entries.push({ name, size });
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  expect(at).toBe(end);
  return entries;
}

/** The worksheet of a workbook, read back with a zip reader, as the XML of each of its rows' cells by position. */
function sheetOf(xlsx: Buffer) {
  const files = unzipSync(new Uint8Array(xlsx));
  const xml = strFromU8(files['xl/worksheets/sheet1.xml']!);
  const cells = new Map<string, string>();
  for (const m of xml.matchAll(/<c r="([A-Z]+\d+)"[^>]*>.*?<\/c>/gs)) cells.set(m[1]!, m[0]);
  return { files, xml, cells };
}

test('CSV: text that a spreadsheet would run is written with an apostrophe before it; numbers written as numbers are not', () => {
  expect(['=1+1', '+1', '-1', '@SUM(A1)', '\t=1+1', '\r=1+1', '=HYPERLINK("http://x","y")'].map(guarded))
    .toEqual(["'=1+1", "'+1", "'-1", "'@SUM(A1)", "'\t=1+1", "'\r=1+1", "'=HYPERLINK(\"http://x\",\"y\")"]);
  // Only the first character decides: a space first is left as it is, as is anything else.
  expect([' =1+1', 'a=1', '1+1', '', 'Corn', '\n=1+1'].map(guarded)).toEqual([' =1+1', 'a=1', '1+1', '', 'Corn', '\n=1+1']);
  expect([csvCell(text('=1+1')), csvCell(number('-1')), csvCell(number('1250.5')), csvCell({ t: 'date', v: '2026-12-01' }), csvCell(EMPTY)])
    .toEqual(["'=1+1", '-1', '1250.5', '2026-12-01', '']);
  expect(csvCell({ t: 'digits', v: '44000000530810539.62' })).toBe("'44000000530810539.62");
  // Guarded first, then quoted when it holds a comma, a quote or a line break, with quotes doubled.
  expect([csvCell(text('=HYPERLINK("http://x","y")')), csvCell(text('a,b')), csvCell(text('say "hi"')), csvCell(text('two\nlines')), csvCell(text('a\rb')), csvCell(text(' padded '))])
    .toEqual(['"\'=HYPERLINK(""http://x"",""y"")"', '"a,b"', '"say ""hi"""', '"two\nlines"', '"a\rb"', ' padded ']);
});

test('text made only of digits is written as it is: bare in a CSV file, which other programs read too, and as text in an Excel file, which keeps it exactly', async () => {
  const cells = [text('12345678901234567890'), text('00123')];
  expect(cells.map(csvCell)).toEqual(['12345678901234567890', '00123']);
  const csv = await written((out) => writeCsv(['Serial', 'Part'], [cells], out));
  expect(csv.toString('utf8')).toBe('\ufeffSerial,Part\r\n12345678901234567890,00123\r\n');
  const { cells: sheet } = sheetOf(await written((out) => writeXlsx(['Serial', 'Part'], [cells], out)));
  expect([sheet.get('A2'), sheet.get('B2')]).toEqual([
    '<c r="A2" t="inlineStr"><is><t xml:space="preserve">12345678901234567890</t></is></c>',
    '<c r="B2" t="inlineStr"><is><t xml:space="preserve">00123</t></is></c>']);
});

test('CSV: UTF-8 with a byte-order mark, a header line, CRLF after every line, the last included', async () => {
  const rows: ExportCell[][] = [
    [text('T-1'), { t: 'date', v: '2026-12-01' }, number('50000.1'), text('Yes'), EMPTY],
    [text('Café, "North"'), EMPTY, number('-30999.5'), text('No'), text('=1+1')],
  ];
  const csv = await written((out) => writeCsv(['Ticket', 'Date', 'Net', 'Paid', '=Notes'], rows, out));
  expect(csv.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
  expect(csv.subarray(3).toString('utf8')).toBe(
    "Ticket,Date,Net,Paid,'=Notes\r\n"
    + 'T-1,2026-12-01,50000.1,Yes,\r\n'
    + '"Café, ""North""",,-30999.5,No,\'=1+1\r\n');
  // No rows: the header alone.
  expect((await written((out) => writeCsv(['A'], [], out))).toString('utf8')).toBe('﻿A\r\n');
});

test('.xlsx: a zip of six parts whose sizes and checksums are right, with one worksheet read back cell by cell', async () => {
  const rows: ExportCell[][] = [
    [text('T-1'), { t: 'date', v: '2026-12-01' }, number('50000.1'), text('Yes'), EMPTY, { t: 'digits', v: '44000000530810539.62' }],
    [text('=HYPERLINK("http://x","y")'), { t: 'date', v: '1900-02-28' }, number('-30999.5'), text('No'), text('a < b & c > d'), EMPTY],
  ];
  const xlsx = await written((out) => writeXlsx(['Ticket', 'Date', 'Net', 'Paid', 'Notes', 'Big'], rows, out));
  expect(entriesOf(xlsx).map((e) => e.name)).toEqual(['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml']);
  const { files, xml, cells } = sheetOf(xlsx);
  // The header: bold (style 1), text; frozen so it stays while the records scroll.
  expect(cells.get('A1')).toBe('<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">Ticket</t></is></c>');
  expect(xml).toContain('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>');
  // Text is an inline string, a number a number, a day a date (style 2) by its serial number.
  expect(cells.get('A2')).toBe('<c r="A2" t="inlineStr"><is><t xml:space="preserve">T-1</t></is></c>');
  expect(cells.get('B2')).toBe('<c r="B2" s="2"><v>46357</v></c>');
  expect(cells.get('C2')).toBe('<c r="C2"><v>50000.1</v></c>');
  expect(cells.get('C3')).toBe('<c r="C3"><v>-30999.5</v></c>');
  expect(cells.has('E2')).toBe(false);
  // A number too long for a spreadsheet's number, and a day before 1900-03-01, are text.
  expect(cells.get('F2')).toBe('<c r="F2" t="inlineStr"><is><t xml:space="preserve">44000000530810539.62</t></is></c>');
  expect(cells.get('B3')).toBe('<c r="B3" t="inlineStr"><is><t xml:space="preserve">1900-02-28</t></is></c>');
  // Text that looks like a formula is a string like any other: the file holds no formula at all.
  expect(cells.get('A3')).toBe('<c r="A3" t="inlineStr"><is><t xml:space="preserve">=HYPERLINK("http://x","y")</t></is></c>');
  expect(xml).not.toMatch(/<f[ >]/);
  expect(cells.get('E3')).toContain('a &lt; b &amp; c &gt; d');
  expect(strFromU8(files['xl/styles.xml']!)).toContain('<numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/>');
  expect(strFromU8(files['xl/workbook.xml']!)).toContain('<sheet name="Report" sheetId="1" r:id="rId1"/>');
  expect(Object.keys(files)).not.toContain('xl/sharedStrings.xml');
});

test('.xlsx: characters XML cannot carry are written as spreadsheets write them; days are counted from 1899-12-30; columns past Z are lettered on', () => {
  expect(xmlText('tab\tline\nkept')).toBe('tab\tline\nkept');
  expect(xmlText('a\u0001b\rc\u000bd￾')).toBe('a_x0001_b_x000D_c_x000B_d_xFFFE_');
  expect(xmlText('_x0041_ is not A, and _x12 is itself')).toBe('_x005F_x0041_ is not A, and _x12 is itself');
  expect(['1900-03-01', '1970-01-01', '2026-12-01', '9999-12-31', '1900-02-28', '0001-01-01'].map(dateSerial)).toEqual([61, 25569, 46357, 2958465, null, null]);
  // Text that is not a real day has no serial number.
  expect(['2026-02-30', '2026-13-01', '2026-1-1', ''].map(dateSerial)).toEqual([null, null, null, null]);
  expect([0, 25, 26, 27, 30, 701, 702].map(columnLetters)).toEqual(['A', 'Z', 'AA', 'AB', 'AE', 'ZZ', 'AAA']);
});

test('.xlsx: 20,000 rows of 31 cells through a slow reader are one sound worksheet, the 31st column lettered AE', async () => {
  async function* rows() {
    for (let i = 1; i <= 20_000; i++) yield [text(`Record ${i}`), ...Array.from({ length: 30 }, (_, c): ExportCell => number(`${i}.${c}`))];
  }
  const chunks: Buffer[] = [];
  // Takes a little at a time, so the writer has to wait for it.
  const slow = new Writable({ highWaterMark: 1024, write(chunk: Buffer, _enc, done) { chunks.push(chunk); setImmediate(done); } });
  await writeXlsx(Array.from({ length: 31 }, (_, c) => `F${c}`), rows(), slow);
  const xlsx = Buffer.concat(chunks);
  const sheet = entriesOf(xlsx).find((e) => e.name === 'xl/worksheets/sheet1.xml')!;
  expect(sheet.size).toBeGreaterThan(10_000_000);
  expect(xlsx.length).toBeLessThan(sheet.size / 3);
  const { xml, cells } = sheetOf(xlsx);
  expect((xml.match(/<row /g) ?? []).length).toBe(20_001);
  expect([cells.get('AE1'), cells.get('A20001'), cells.get('AE20001')]).toEqual([
    '<c r="AE1" s="1" t="inlineStr"><is><t xml:space="preserve">F30</t></is></c>',
    '<c r="A20001" t="inlineStr"><is><t xml:space="preserve">Record 20000</t></is></c>', '<c r="AE20001"><v>20000.29</v></c>']);
}, 60_000);

test('a writer whose stream fails rejects and does not wait', async () => {
  async function* rows() {
    for (let i = 1; i <= 5_000; i++) yield [text(`Record ${i} ${'x'.repeat(200)}`), number(`${i}`)];
  }
  for (const write of [writeCsv, writeXlsx]) {
    let writes = 0;
    // Takes two writes, then fails as a full disk does; a small mark makes the writer wait for it after its first.
    const failing = new Writable({
      highWaterMark: 64,
      write(_chunk: Buffer, _enc, done) {
        writes += 1;
        if (writes === 3) done(new Error('disk full'));
        else setImmediate(done);
      },
    });
    await expect(write(['Name', 'Number'], rows(), failing)).rejects.toThrow('disk full');
    expect(failing.destroyed).toBe(true);
  }
});
