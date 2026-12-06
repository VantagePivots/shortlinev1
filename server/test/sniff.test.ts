import { SNIFF_BYTES, TextCheck, sniffKind } from '../src/files/sniff.js';
import { bytesOf } from './files.js';

const ftyp = (brand: string) => bytesOf([0, 0, 0, 0x18, ...Buffer.from(`ftyp${brand}`, 'latin1')], 32, 0);
const riff = (form: string) => bytesOf([...Buffer.from('RIFF', 'latin1'), 1, 2, 3, 4, ...Buffer.from(form, 'latin1')], 32, 0);
const ZIP = bytesOf([0x50, 0x4b, 0x03, 0x04], 64, 0);
const HTML = bytesOf('<!doctype html><script>alert(1)</script>', 64);
const SVG = bytesOf('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', 64);

test.each([
  ['a JPEG', bytesOf([0xff, 0xd8, 0xff, 0xe1], 32), 'photo.jpg', 'jpeg'],
  ['a JPEG named as text', bytesOf([0xff, 0xd8, 0xff, 0xe0], 32), 'notes.txt', 'jpeg'],
  ['a PNG', bytesOf([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 32), 'x.png', 'png'],
  ['a GIF', bytesOf('GIF89a', 32), 'x.gif', 'gif'],
  ['an old GIF', bytesOf('GIF87a', 32), 'x', 'gif'],
  ['a WebP', riff('WEBP'), 'x.webp', 'webp'],
  ['a HEIC photo from a phone', ftyp('heic'), 'IMG_0042.HEIC', 'heic'],
  ['a HEIC photo, other brand', ftyp('hevx'), 'IMG_0042.jpg', 'heic'],
  ['a HEIF picture', ftyp('mif1'), 'x.heif', 'heif'],
  ['a PDF', bytesOf('%PDF-1.7\n', 32), 'ticket.pdf', 'pdf'],
  ['a Word document', ZIP, 'Report.DOCX', 'docx'],
  ['a spreadsheet', ZIP, 'loads.xlsx', 'xlsx'],
  ['plain text', bytesOf('Gross 80,000', 32), 'notes.txt', 'text'],
  ['a CSV', bytesOf('ticket,gross\nT-100,80000\n', 32), 'loads.csv', 'csv'],
  ['a web page saved as text', HTML, 'page.txt', 'text'],
] as const)('%s is %s by its bytes', (_what, head, name, kind) => {
  expect(sniffKind(head.subarray(0, SNIFF_BYTES), name)?.id).toBe(kind);
});

test.each([
  ['a web page named as a photo', HTML, 'ticket.jpg'],
  ['a web page', HTML, 'page.html'],
  ['an SVG', SVG, 'drawing.svg'],
  ['an SVG named as a PNG', SVG, 'drawing.png'],
  ['a zip', ZIP, 'backup.zip'],
  ['a zip named as a photo', ZIP, 'photo.jpg'],
  ['a zip named as a PDF', ZIP, 'ticket.pdf'],
  ['a zip named as text', ZIP, 'notes.txt'],
  ['a wave sound', riff('WAVE'), 'x.webp'],
  ['a video', ftyp('isom'), 'clip.heic'],
  ['a program', bytesOf([0x4d, 0x5a, 0x90, 0x00], 32), 'setup.exe'],
  ['a program named as a document', bytesOf([0x4d, 0x5a, 0x90, 0x00], 32), 'setup.docx'],
  ['text with no extension', bytesOf('hello', 32), 'README'],
  ['two bytes of a JPEG', new Uint8Array([0xff, 0xd8]), 'x.jpg'],
  ['nothing', new Uint8Array(0), 'x.jpg'],
] as const)('%s is refused', (_what, head, name) => {
  expect(sniffKind(head.subarray(0, SNIFF_BYTES), name)).toBeNull();
});

describe('what the bytes decide and the name cannot change', () => {
  const kindOf = (head: Uint8Array | readonly number[] | string, name: string, size = 32) =>
    sniffKind((head instanceof Uint8Array ? head : bytesOf(head, size)).subarray(0, SNIFF_BYTES), name)?.id ?? null;

  test('a page named .txt is text (served as a download, never shown); named .jpg, .svg or .png it is refused', () => {
    expect(kindOf(HTML, 'ticket.txt')).toBe('text');
    expect(kindOf(HTML, 'ticket.jpg')).toBeNull();
    expect(kindOf(SVG, 'drawing.txt')).toBe('text');
    expect(kindOf(SVG, 'drawing.svg')).toBeNull();
    expect(kindOf(SVG, 'drawing.png')).toBeNull();
  });

  test('a zip is a document only when its name says so, and never a picture', () => {
    expect(kindOf(ZIP, 'report.docx')).toBe('docx');
    expect(kindOf(ZIP, 'report.xlsx')).toBe('xlsx');
    expect(kindOf(ZIP, 'report.csv')).toBeNull();
    expect(kindOf(ZIP, 'photo.jpg')).toBeNull();
    expect(kindOf(ZIP, 'report')).toBeNull();
    expect(kindOf(ZIP, '.docx')).toBeNull();
    expect(kindOf(bytesOf([0x50, 0x4b, 0x03], 3), 'report.docx')).toBeNull();
    expect(kindOf(bytesOf([0x50, 0x4b, 0x05, 0x06], 32, 0), 'report.docx')).toBeNull();
  });

  test('a signature must be at its place and whole', () => {
    expect(kindOf(bytesOf(' %PDF-1.7', 32), 'x.pdf')).toBeNull();
    expect(kindOf('%PDF', 'x.pdf', 4)).toBeNull();
    expect(kindOf('%PDF-', 'x.pdf', 5)).toBe('pdf');
    expect(kindOf([0xff, 0xd8, 0xff], 'x.jpg', 3)).toBe('jpeg');
    expect(kindOf([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a], 'x.png', 7)).toBeNull();
    expect(kindOf('GIF89', 'x.gif', 5)).toBeNull();
    expect(kindOf('GIF88a', 'x.gif')).toBeNull();
    expect(kindOf(riff('WEB'), 'x.webp', 11)).toBeNull();
    expect(kindOf(riff('WEBP'), 'x.webp', 12)).toBe('webp');
    expect(kindOf(bytesOf('RIFF\0\0\0\0WEBQ', 32, 0), 'x.webp')).toBeNull();
    expect(kindOf(bytesOf('RIFF', 4, 0), 'x.webp')).toBeNull();
    expect(kindOf(bytesOf('RIFF\0\0\0\0AVI LIST', 32, 0), 'x.webp')).toBeNull();
  });

  test('a movie or an AVIF is no picture of ours: only the listed brands count', () => {
    for (const brand of ['mp42', 'isom', 'avif', 'qt  ', 'M4A ', 'HEIC']) {
      expect(kindOf(ftyp(brand), 'x.heic')).toBeNull();
    }
    for (const brand of ['heic', 'heix', 'hevc', 'hevx']) expect(kindOf(ftyp(brand), 'x.jpg')).toBe('heic');
    for (const brand of ['mif1', 'msf1', 'heim', 'heis', 'hevm', 'hevs']) expect(kindOf(ftyp(brand), 'x.jpg')).toBe('heif');
    expect(kindOf(ftyp('heic').subarray(0, 11), 'x.heic')).toBeNull();
    expect(kindOf(ftyp('heic').subarray(0, 12), 'x.heic')).toBe('heic');
    expect(kindOf(bytesOf([0, 0, 0, 0x18, ...Buffer.from('ftyp', 'latin1')], 32, 0), 'x.heic')).toBeNull();
    expect(kindOf(bytesOf([0, 0, 0, 0x18, ...Buffer.from('ftxpheic', 'latin1')], 32, 0), 'x.heic')).toBeNull();
  });

  test('a GIF that carries script later is a GIF; the response headers keep it inert', () => {
    const polyglot = bytesOf('GIF89a/*<script>alert(1)</script>*/', 64);
    expect(kindOf(polyglot, 'x.gif')).toBe('gif');
    expect(kindOf(polyglot, 'x.html')).toBe('gif');
  });

  test('a head shorter than SNIFF_BYTES is judged on what there is; a longer one only on its first SNIFF_BYTES', () => {
    expect(SNIFF_BYTES).toBe(16);
    expect(kindOf(bytesOf('hi', 2), 'a.txt')).toBe('text');
    expect(kindOf(new Uint8Array(0), 'a.txt')).toBe('text');
    expect(kindOf(new Uint8Array(0), 'a.csv')).toBe('csv');
    expect(kindOf(new Uint8Array(0), 'a')).toBeNull();
  });

  test('the name only breaks ties: its case and extra dots do not matter, a folder part is not an extension', () => {
    expect(kindOf('hello', 'NOTES.TXT')).toBe('text');
    expect(kindOf('hello', 'a.b.csv')).toBe('csv');
    expect(kindOf('hello', 'notes.txt.exe')).toBeNull();
    expect(kindOf('hello', 'notes.')).toBeNull();
    expect(kindOf('hello', '.txt')).toBeNull();
  });
});

describe('TextCheck', () => {
  const run = (pieces: readonly Uint8Array[]) => {
    const check = new TextCheck();
    const each = pieces.map((p) => check.add(p));
    return [...each, check.end()];
  };
  /** What the check finds of these pieces: the encoding, or null when they are not text. */
  const found = (pieces: readonly Uint8Array[]) => {
    const check = new TextCheck();
    for (const p of pieces) check.add(p);
    return check.end() ? check.encoding() : null;
  };
  const bytes = (...b: number[]) => new Uint8Array(b);

  test('every way to cut a multi-byte character in two is accepted when the next piece completes it', () => {
    for (const ch of ['é', '€', '😀', '\u{10FFFF}', '߿', '￿']) {
      const b = Buffer.from(ch);
      for (let cut = 0; cut <= b.length; cut++) {
        expect(run([b.subarray(0, cut), b.subarray(cut)])).toEqual([true, true, true]);
        expect(found([b.subarray(0, cut), b.subarray(cut)])).toBe('utf-8');
      }
    }
    const b = Buffer.from('a😀b');
    for (let i = 0; i <= b.length; i++) for (let j = i; j <= b.length; j++) {
      expect(run([b.subarray(0, i), b.subarray(i, j), b.subarray(j)])).toEqual([true, true, true, true]);
      expect(found([b.subarray(0, i), b.subarray(i, j), b.subarray(j)])).toBe('utf-8');
    }
    const one = Buffer.from('😀');
    expect(run([...one].map((x) => bytes(x)))).toEqual([true, true, true, true, true]);
  });

  test('a file that stops in the middle of a character is text, but not UTF-8, wherever it stops', () => {
    for (const ch of ['é', '€', '😀']) {
      const b = Buffer.from(ch);
      for (let cut = 1; cut < b.length; cut++) {
        expect(run([b.subarray(0, cut)])).toEqual([true, true]);
        expect(found([b.subarray(0, cut)])).toBe('other');
      }
    }
    expect(found([Buffer.from('ok'), bytes(0xf0, 0x9f)])).toBe('other');
  });

  test('bytes that are not UTF-8 but hold no NUL are text in another encoding, however they are cut', () => {
    const notUtf8: [string, number[]][] = [
      ['an overlong slash', [0xc0, 0xaf]],
      ['an overlong slash in three bytes', [0xe0, 0x80, 0xaf]],
      ['an overlong slash in four bytes', [0xf0, 0x80, 0x80, 0xaf]],
      ['a surrogate', [0xed, 0xa0, 0x80]],
      ['the last surrogate', [0xed, 0xbf, 0xbf]],
      ['a code point above U+10FFFF', [0xf4, 0x90, 0x80, 0x80]],
      ['a start byte for five bytes', [0xf8, 0x88, 0x80, 0x80, 0x80]],
      ['a lone continuation byte', [0x80]],
      ['a lone continuation byte after text', [0x61, 0xbf]],
      ['0xff', [0xff]],
      ['a start byte followed by an ASCII byte', [0xe2, 0x82, 0x41]],
      ['Windows-1252 é and °', [0x43, 0x61, 0x66, 0xe9, 0x2c, 0x31, 0x32, 0xb0]],
    ];
    for (const [name, b] of notUtf8) {
      expect([name, run([bytes(...b)])]).toEqual([name, [true, true]]);
      expect([name, found([bytes(...b)])]).toEqual([name, 'other']);
      for (let cut = 1; cut < b.length; cut++) {
        expect([name, found([bytes(...b.slice(0, cut)), bytes(...b.slice(cut)), Buffer.from('fine')])]).toEqual([name, 'other']);
      }
    }
  });

  test('a NUL with no UTF-16 mark is refused wherever it falls, even as the last byte or alone in a piece, and stays refused', () => {
    expect(run([bytes(0x61, 0x00, 0x62)])).toEqual([false, false]);
    expect(run([bytes(0x00)])).toEqual([false, false]);
    expect(run([Buffer.from('abc'), bytes(0)])).toEqual([true, false, false]);
    expect(run([bytes(0), Buffer.from('abc')])).toEqual([false, false, false]);
    expect(run([Buffer.from('é'), bytes(0)])).toEqual([true, false, false]);
    // Not UTF-8 and a NUL: refused as well.
    expect(run([bytes(0xe9, 0x00)])).toEqual([false, false]);
    // A first byte that could start a mark, and then a NUL instead of its second byte.
    expect(run([bytes(0xff), bytes(0x00, 0x61)])).toEqual([true, false, false]);
    expect(run([bytes(0xfe), bytes(0x00)])).toEqual([true, false, false]);
    // UTF-16 without its mark holds NULs and is refused.
    expect(found([Buffer.from('a,b\n', 'utf16le')])).toBeNull();
    const check = new TextCheck();
    expect(check.add(bytes(0x00))).toBe(false);
    expect(check.add(Buffer.from('fine'))).toBe(false);
    expect(check.end()).toBe(false);
  });

  test('a file starting with a UTF-16 byte-order mark is UTF-16 text, NULs and all, however the mark is cut', () => {
    const le = Buffer.concat([bytes(0xff, 0xfe), Buffer.from('Gross,Tare\r\n80000,30000\r\n', 'utf16le')]);
    const be = Buffer.concat([bytes(0xfe, 0xff), Buffer.from('Gross', 'utf16le').swap16()]);
    for (const b of [le, be]) {
      expect(run([b])).toEqual([true, true]);
      for (let cut = 1; cut < 4; cut++) expect(found([b.subarray(0, cut), b.subarray(cut)])).toBe('utf-16');
    }
    expect(found([bytes(0xff), bytes(0xfe), bytes(0x00)])).toBe('utf-16');
    // The mark only counts at the very start.
    expect(found([Buffer.from('a'), bytes(0xff, 0xfe, 0x61, 0x00)])).toBeNull();
  });

  test('a UTF-8 byte-order mark is ordinary UTF-8 text: kept, not stripped and not refused', () => {
    expect(run([bytes(0xef, 0xbb, 0xbf), Buffer.from('a,b\n')])).toEqual([true, true, true]);
    expect(found([bytes(0xef, 0xbb, 0xbf), Buffer.from('a,b\n')])).toBe('utf-8');
    expect(found([bytes(0xef), bytes(0xbb), bytes(0xbf)])).toBe('utf-8');
    expect(found([bytes(0xef, 0xbb)])).toBe('other');
  });

  test('the well-formed edges are UTF-8', () => {
    for (const b of [[0x7f], [0xc2, 0x80], [0xdf, 0xbf], [0xe0, 0xa0, 0x80], [0xed, 0x9f, 0xbf], [0xee, 0x80, 0x80],
      [0xf0, 0x90, 0x80, 0x80], [0xf4, 0x8f, 0xbf, 0xbf]]) {
      expect(run([bytes(...b)])).toEqual([true, true]);
      expect(found([bytes(...b)])).toBe('utf-8');
    }
  });

  test('an empty input, and empty pieces, are UTF-8 text', () => {
    expect(run([])).toEqual([true]);
    expect(run([new Uint8Array(0)])).toEqual([true, true]);
    expect(found([])).toBe('utf-8');
    expect(found([bytes(0xe2), new Uint8Array(0), bytes(0x82, 0xac)])).toBe('utf-8');
  });

  test('end and encoding can be asked twice with the same answer', () => {
    const refused = new TextCheck();
    refused.add(bytes(0x61, 0x00));
    expect([refused.end(), refused.end()]).toEqual([false, false]);
    const other = new TextCheck();
    other.add(bytes(0xe2));
    expect([other.end(), other.end(), other.encoding(), other.encoding()]).toEqual([true, true, 'other', 'other']);
  });

  test('a large file in odd pieces is checked as a whole', () => {
    const big = Buffer.from('Gross 80,000 — €\n'.repeat(200_000));
    const check = new TextCheck();
    let ok = true;
    for (let at = 0; at < big.length; at += 65_537) ok = check.add(big.subarray(at, at + 65_537)) && ok;
    expect([ok && check.end(), check.encoding()]).toEqual([true, 'utf-8']);
    const late = Buffer.from(big);
    late[late.length - 1] = 0xb0;
    const other = new TextCheck();
    for (let at = 0; at < late.length; at += 65_537) other.add(late.subarray(at, at + 65_537));
    expect([other.end(), other.encoding()]).toEqual([true, 'other']);
  });
});
