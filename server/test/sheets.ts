// Spreadsheet files made for tests: a workbook as the export writes one, a workbook of any parts as other programs
// write them, and CSV text.
import { PassThrough } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import type { ExportCell } from '../src/export/rows.js';
import { writeXlsx } from '../src/export/xlsx.js';
import { ZipWriter } from '../src/export/zip.js';

export const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';

/** A workbook with one sheet, written by the export's own writer. */
export async function exported(header: string[], rows: ExportCell[][]): Promise<Buffer> {
  const out = new PassThrough();
  const [, bytes] = await Promise.all([writeXlsx(header, rows, out), buffer(out)]);
  return bytes;
}

/** A zip of these parts, by name. */
export async function zipOf(parts: Record<string, string | Buffer>): Promise<Buffer> {
  const out = new PassThrough();
  const zip = new ZipWriter(out);
  const written = (async () => {
    for (const [name, content] of Object.entries(parts)) await zip.file(name, [content]);
    await zip.end();
  })();
  const [, bytes] = await Promise.all([written, buffer(out)]);
  return bytes;
}

export interface BookOptions { sheets: Record<string, string>; strings?: string[]; styles?: string; date1904?: boolean; extra?: Record<string, string | Buffer> }

/** A workbook as a spreadsheet program writes one: `sheets` by name, each the XML of its `sheetData`'s rows; `strings` the `si` elements of the shared text; `styles` the inside of `styleSheet`. */
export function workbook(o: BookOptions): Promise<Buffer> {
  const names = Object.keys(o.sheets);
  const parts: Record<string, string | Buffer> = {
    'xl/workbook.xml': `<workbook xmlns="${MAIN}" xmlns:r="${REL}">${o.date1904 ? '<workbookPr date1904="1"/>' : ''}<sheets>`
      + names.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets></workbook>',
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${PKG}">`
      + names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
      + `<Relationship Id="rIdS" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rIdT" Type="${REL}/styles" Target="/xl/styles.xml"/></Relationships>`,
    'xl/sharedStrings.xml': `<sst xmlns="${MAIN}">${(o.strings ?? []).join('')}</sst>`,
    'xl/styles.xml': `<styleSheet xmlns="${MAIN}">${o.styles ?? ''}</styleSheet>`,
  };
  names.forEach((n, i) => { parts[`xl/worksheets/sheet${i + 1}.xml`] = `<worksheet xmlns="${MAIN}"><sheetData>${o.sheets[n]}</sheetData></worksheet>`; });
  return zipOf({ ...parts, ...o.extra });
}

/** CSV text of a header and lines, each cell written plainly (the tests' cells hold no comma, quote or line break unless they quote it themselves). */
export const csvOf = (header: string[], rows: string[][]): Buffer => Buffer.from([header, ...rows].map((r) => r.join(',')).join('\r\n') + '\r\n', 'utf8');
