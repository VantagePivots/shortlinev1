// A report's lines as an Excel workbook (.xlsx): one worksheet named Report whose first line, the header, is bold and
// stays in place while the rest scroll. Text is written as inline strings, never as a formula, so nothing in a cell can
// run; a number is its decimal text as the database gave it; a day is a date. The worksheet is written to the zip as
// its lines come, a chunk at a time.
import type { Writable } from 'node:stream';
import { isDay } from '@shortline/shared/dates';
import type { ExportCell } from './rows.js';
import { ZipWriter } from './zip.js';

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const CONTENT_TYPES = `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
  + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
  + '<Default Extension="xml" ContentType="application/xml"/>'
  + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
  + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
  + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
  + '</Types>';

const ROOT_RELS = `${HEAD}<Relationships xmlns="${PACKAGE_RELATIONSHIPS}">`
  + `<Relationship Id="rId1" Type="${RELATIONSHIPS}/officeDocument" Target="xl/workbook.xml"/>`
  + '</Relationships>';

const WORKBOOK = `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${RELATIONSHIPS}">`
  + '<sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets>'
  + '</workbook>';

const WORKBOOK_RELS = `${HEAD}<Relationships xmlns="${PACKAGE_RELATIONSHIPS}">`
  + `<Relationship Id="rId1" Type="${RELATIONSHIPS}/worksheet" Target="worksheets/sheet1.xml"/>`
  + `<Relationship Id="rId2" Type="${RELATIONSHIPS}/styles" Target="styles.xml"/>`
  + '</Relationships>';

/** The cell formats, by position: 0 plain, 1 bold (the header), 2 a day as `yyyy-mm-dd`. */
const STYLE = { bold: 1, day: 2 } as const;
const STYLES = `${HEAD}<styleSheet xmlns="${MAIN}">`
  + '<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts>'
  + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font>'
  + '<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>'
  + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
  + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
  + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
  + '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>'
  + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
  + '</styleSheet>';

/** Wide enough for a day written in full, which a spreadsheet would otherwise show as `####` at its standard width. */
const COLUMN_WIDTH = 14;
/** Lines are written a chunk at a time: at most this many, or once the chunk is this long. */
const CHUNK_LINES = 100;
const CHUNK_LENGTH = 65_536;

/** A column's letters: 0 is A, 25 is Z, 26 is AA. */
export function columnLetters(index: number): string {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const at = (n - 1) % 26;
    letters = String.fromCharCode(65 + at) + letters;
    n = (n - 1 - at) / 26;
  }
  return letters;
}

const hex4 = (c: string): string => c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0');

/**
 * Text as a worksheet holds it: `&`, `<` and `>` escaped; a character XML cannot carry (a control character other than
 * tab and line feed, U+FFFE, U+FFFF) written as `_xHHHH_`, as spreadsheets write it; and the underscore of text that
 * already reads `_xHHHH_` written as `_x005F_`, so it is not read back as such a character.
 */
export function xmlText(text: string): string {
  return text.replace(/_(?=x[0-9A-Fa-f]{4}_)|[\x00-\x08\x0B-\x1F￾￿]|[&<>]/g, (c) => {
    switch (c) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      default: return `_x${hex4(c)}_`;
    }
  });
}

const DAY_MS = 86_400_000;
const EPOCH = Date.UTC(1899, 11, 30);

/**
 * A day's serial number, the days since 1899-12-30; null for text that is not a real day (`isDay`), and before
 * 1900-03-01, since spreadsheets count a leap day in 1900 that never was, so no serial number of theirs before it
 * names the right day.
 */
export function dateSerial(day: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m || !isDay(day) || day < '1900-03-01') return null;
  return Math.round((Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - EPOCH) / DAY_MS);
}

/** A number's text a worksheet takes as a number: plain decimal digits, with a sign and a fraction. */
const DECIMAL = /^-?\d+(\.\d+)?$/;

const inline = (ref: string, text: string, style = ''): string =>
  `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xmlText(text)}</t></is></c>`;

function cellXml(cell: ExportCell, ref: string): string {
  switch (cell.t) {
    case 'empty': return '';
    case 'number': return DECIMAL.test(cell.v) ? `<c r="${ref}"><v>${cell.v}</v></c>` : inline(ref, cell.v);
    case 'date': {
      const serial = dateSerial(cell.v);
      return serial === null ? inline(ref, cell.v) : `<c r="${ref}" s="${STYLE.day}"><v>${serial}</v></c>`;
    }
    default: return inline(ref, cell.v);
  }
}

/** The worksheet's XML, a chunk at a time: its head, the header as line 1, then a line for each of `rows`. */
async function* worksheet(header: string[], rows: AsyncIterable<ExportCell[]> | Iterable<ExportCell[]>): AsyncGenerator<string> {
  const letters: string[] = [];
  const letter = (i: number): string => (letters[i] ??= columnLetters(i));
  const cols = header.length > 0 ? `<cols><col min="1" max="${header.length}" width="${COLUMN_WIDTH}" customWidth="1"/></cols>` : '';
  yield `${HEAD}<worksheet xmlns="${MAIN}" xmlns:r="${RELATIONSHIPS}">`
    + '<sheetViews><sheetView workbookViewId="0">'
    + '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft"/>'
    + `</sheetView></sheetViews>${cols}<sheetData>`
    + `<row r="1">${header.map((name, i) => inline(`${letter(i)}1`, name, ` s="${STYLE.bold}"`)).join('')}</row>`;
  let at = 1;
  let chunk = '';
  let lines = 0;
  for await (const row of rows) {
    at += 1;
    chunk += `<row r="${at}">${row.map((cell, i) => cellXml(cell, `${letter(i)}${at}`)).join('')}</row>`;
    lines += 1;
    if (lines >= CHUNK_LINES || chunk.length >= CHUNK_LENGTH) {
      yield chunk;
      chunk = '';
      lines = 0;
    }
  }
  yield `${chunk}</sheetData></worksheet>`;
}

/** Writes the workbook to `out`, its worksheet as `rows` come, then ends `out` and waits until it has finished. */
export async function writeXlsx(header: string[], rows: AsyncIterable<ExportCell[]> | Iterable<ExportCell[]>, out: Writable): Promise<void> {
  const zip = new ZipWriter(out);
  await zip.file('[Content_Types].xml', [CONTENT_TYPES]);
  await zip.file('_rels/.rels', [ROOT_RELS]);
  await zip.file('xl/workbook.xml', [WORKBOOK]);
  await zip.file('xl/_rels/workbook.xml.rels', [WORKBOOK_RELS]);
  await zip.file('xl/styles.xml', [STYLES]);
  await zip.file('xl/worksheets/sheet1.xml', worksheet(header, rows));
  await zip.end();
}
