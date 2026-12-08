import { crc32 } from 'node:zlib';

/** A cell as a CSV file writes it: in quotes, its quotes doubled, when it holds a separator, a quote or a line break. */
const csvCell = (cell: string): string => (/[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell);

/** A CSV file's bytes: the names, then the lines, cells quoted where they must be. */
export function csvFile(names: string[], lines: string[][]): Buffer {
  return Buffer.from([names, ...lines].map((line) => `${line.map(csvCell).join(',')}\r\n`).join(''), 'utf8');
}

const xmlText = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
/** A column's letters: 0 is A, 26 is AA. */
const letters = (index: number): string => (index < 26 ? '' : letters(Math.floor(index / 26) - 1)) + String.fromCharCode(65 + (index % 26));
/** A day as a spreadsheet counts it: days since 30 December 1899. */
const serialDay = (day: Date): number => Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()) / 86_400_000 + 25_569;

function cellXml(value: string | number | Date, at: string): string {
  if (value instanceof Date) return `<c r="${at}" s="1"><v>${serialDay(value)}</v></c>`;
  if (typeof value === 'number') return `<c r="${at}"><v>${value}</v></c>`;
  return `<c r="${at}" t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
}

/** A zip of stored (not deflated) entries, each with its checksum, read by its central directory. */
function storedZip(parts: [string, string][]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of parts) {
    const data = Buffer.from(text, 'utf8');
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x21, 12);                 // 1 January 1980
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/**
 * A workbook's bytes (.xlsx) with a sheet of these lines, the first its names, and any `more` sheets after it: text cells
 * as inline text, numbers as numbers, a `Date` as a day in a date's format. Entries are stored, not deflated, with their
 * checksums.
 */
export function workbookFile(sheet: string, lines: (string | number | Date)[][], more: [string, (string | number | Date)[][]][] = []): Buffer {
  const sheets = [[sheet, lines] as const, ...more];
  const rowsOf = (of: readonly (string | number | Date)[][]) =>
    of.map((line, n) => `<row r="${n + 1}">${line.map((value, i) => cellXml(value, `${letters(i)}${n + 1}`)).join('')}</row>`).join('');
  return storedZip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${RELS}">`
      + `<Relationship Id="rId1" Type="${OFFICE_RELS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${MAIN}" xmlns:r="${OFFICE_RELS}"><sheets>`
      + sheets.map(([name], i) => `<sheet name="${xmlText(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${RELS}">`
      + sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${OFFICE_RELS}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
      + `<Relationship Id="rId${sheets.length + 1}" Type="${OFFICE_RELS}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="${MAIN}">`
      + '<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>'
      + '<fonts count="1"><font/></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs>'
      + '<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>'],
    ...sheets.map(([, of], i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${MAIN}"><sheetData>${rowsOf(of)}</sheetData></worksheet>`]),
  ]);
}

type LoadColumn = 'Date' | 'Farm Unit' | 'Truck' | 'Gross';
const LOAD_NAMES = ['Ticket', 'Date', 'Farm Unit', 'Crop', 'Truck', 'Gross', 'Tare', 'Net'];

/** `count` loads of last year for the Load sheets template's tables, with the problems of `bad` (by line number of the sheet) put in. */
export function lastYearsLoads(count: number, bad: Record<number, Partial<Record<LoadColumn, string>>> = {}): (string | number | Date)[][] {
  const year = new Date().getUTCFullYear() - 1;
  const lines: (string | number | Date)[][] = [LOAD_NAMES];
  for (let i = 0; i < count; i++) {
    // Days of last October and November in turn: 1 October, 2 October … 30 November, then 1 October again.
    const day = new Date(Date.UTC(year, 9, 1 + (i % 61)));
    const gross = 80_000 + (i % 7) * 130;
    const tare = 30_000 + (i % 3) * 20;
    const line: (string | number | Date)[] = [`L-${String(i + 1).padStart(5, '0')}`, day, i % 2 === 0 ? 'North 40' : 'South 80',
      i % 2 === 0 ? 'Potatoes' : 'Sweet corn', i % 2 === 0 ? 'Truck 1' : 'Truck 2', gross, tare, gross - tare];
    for (const [column, text] of Object.entries(bad[i + 2] ?? {})) line[LOAD_NAMES.indexOf(column)] = text;
    lines.push(line);
  }
  return lines;
}
