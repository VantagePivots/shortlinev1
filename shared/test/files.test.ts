import { expect, test } from 'vitest';
import {
  ATTACHMENT_CANT, FILE_ACCEPT, FILE_EMPTY, FILE_KINDS, FILE_KIND_REFUSED, FILE_LIMITS, FILE_MARKS, FILE_TOO_LARGE, FILE_UNAVAILABLE,
  FILE_UNREADABLE,
  FILES_NOT_A_LIST, NO_FILE_SENT, STORAGE_FULL, STORAGE_FULL_TRIAL, STORE_UNAVAILABLE, TRIAL_FILE_QUOTA_BYTES, TOO_MANY_FILES, UPLOADS_BUSY, attachedFilesText, attachmentInFormula,
  cleanFileName, fileExtension, fileKind, fileKindOf, filesCountText, formatBytes, isTextKind, mayBeAttached, nameForKind, textContentType,
} from '../src/files.js';

test('the limits are stated once', () => {
  expect(FILE_LIMITS).toEqual({
    maxFileBytes: 26_214_400, maxFilesPerField: 20, maxNameLength: 200, thumbMaxEdge: 400, thumbMaxBytes: 102_400,
    shrinkMaxEdge: 2400, shrinkOverBytes: 2_097_152, shrinkQuality: 0.85, pendingHours: 24, uploadsPerPerson: 3, uploadsPerPage: 2 });
});

test('every message a person sees about files is worded here', () => {
  expect([FILE_TOO_LARGE, FILE_KIND_REFUSED, FILE_EMPTY, NO_FILE_SENT, STORAGE_FULL, UPLOADS_BUSY, STORE_UNAVAILABLE, FILE_UNAVAILABLE,
    FILE_UNREADABLE, TOO_MANY_FILES, FILES_NOT_A_LIST]).toEqual([
    'That file is larger than 25 MB', "That kind of file can't be attached", 'That file is empty', 'Choose a file to attach',
    "This account's file storage is full", 'Too many uploads at once. Try again in a moment.',
    "Files can't be stored right now. Try again later.", 'That file is no longer available. Add it again.',
    "That file can't be opened right now. Try again later.", 'A field can hold up to 20 files', 'Give the files as a list']);
  expect(ATTACHMENT_CANT).toEqual({
    nameRecords: "An attachment field can't name records",
    beLookedUp: "An attachment field can't be shown by a lookup",
    beRolledUp: "An attachment field can't be totalled by a rollup",
    beHiddenOnForm: "An attachment field can't be hidden, kept or given a default" });
  expect(attachmentInFormula('Photos')).toBe('"Photos" holds files, so a formula can\'t use it');
});

test('the kinds that can be attached, how each is served and marked, and what the file picker offers', () => {
  expect(FILE_KINDS.map((k) => [k.id, k.contentType, k.extensions.join('|'), k.mark, k.inline])).toEqual([
    ['jpeg', 'image/jpeg', 'jpg|jpeg', 'photo', true],
    ['png', 'image/png', 'png', 'photo', true],
    ['webp', 'image/webp', 'webp', 'photo', true],
    ['gif', 'image/gif', 'gif', 'photo', true],
    ['heic', 'image/heic', 'heic', 'photo', true],
    ['heif', 'image/heif', 'heif', 'photo', true],
    ['pdf', 'application/pdf', 'pdf', 'pdf', true],
    ['text', 'text/plain; charset=utf-8', 'txt', 'text', false],
    ['csv', 'text/csv; charset=utf-8', 'csv', 'sheet', false],
    ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx', 'document', false],
    ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx', 'sheet', false],
  ]);
  expect(FILE_MARKS).toEqual({ photo: 'Photo', pdf: 'PDF', text: 'Text', sheet: 'Sheet', document: 'Document' });
  expect(fileKind('pdf').contentType).toBe('application/pdf');
  expect([fileKindOf('text/csv; charset=utf-8')?.id, fileKindOf('image/svg+xml'), fileKindOf('text/html')]).toEqual(['csv', null, null]);
  expect(FILE_ACCEPT).toBe('image/jpeg,.jpg,.jpeg,image/png,.png,image/webp,.webp,image/gif,.gif,image/heic,.heic,image/heif,.heif,'
    + 'application/pdf,.pdf,text/plain,.txt,text/csv,.csv,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.docx,'
    + 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,.xlsx');
  expect(['Ticket.JPG', 'notes.txt', 'page.html', 'drawing.svg', 'run.exe', 'noextension', '.txt'].map(mayBeAttached))
    .toEqual([true, true, false, false, false, false, false]);
  expect(['a.tar.GZ', 'a.', '.hidden', 'plain'].map(fileExtension)).toEqual(['gz', '', '', '']);
});

test('a text or CSV file is stored with the charset its bytes show, or none, and is known by any of those types', () => {
  expect(['utf-8', 'utf-16', 'other'].map((e) => textContentType(fileKind('text'), e as 'utf-8' | 'utf-16' | 'other')))
    .toEqual(['text/plain; charset=utf-8', 'text/plain; charset=utf-16', 'text/plain']);
  expect(['utf-8', 'utf-16', 'other'].map((e) => textContentType(fileKind('csv'), e as 'utf-8' | 'utf-16' | 'other')))
    .toEqual(['text/csv; charset=utf-8', 'text/csv; charset=utf-16', 'text/csv']);
  expect(['text/plain', 'text/plain; charset=utf-16', 'text/csv', 'text/csv; charset=utf-16'].map((t) => fileKindOf(t)?.id))
    .toEqual(['text', 'text', 'csv', 'csv']);
  // Only those: any other parameter, and any other kind's type with a parameter, is no kind.
  expect(['text/plain; charset=latin1', 'text/csv; charset=UTF-8', 'image/jpeg; charset=utf-8', 'text/html'].map(fileKindOf))
    .toEqual([null, null, null, null]);
  expect(FILE_KINDS.filter(isTextKind).map((k) => k.id)).toEqual(['text', 'csv']);
});

test('a file name is cleaned for display: no folders, no control or direction-override characters, at most 200 characters', () => {
  expect(cleanFileName('../../etc/passwd')).toBe('passwd');
  expect(cleanFileName('C:\\Users\\ben\\Scale ticket.jpg')).toBe('Scale ticket.jpg');
  expect(cleanFileName('photo\u202Egpj.exe')).toBe('photogpj.exe');
  expect(cleanFileName('a\u0000b\tc\r\n.txt')).toBe('abc.txt');
  expect(cleanFileName('  ..hidden.txt  ')).toBe('hidden.txt');
  expect(['', '   ', '..', '/', 7, null, undefined].map((raw) => cleanFileName(raw))).toEqual(['file', 'file', 'file', 'file', 'file', 'file', 'file']);
  const long = cleanFileName(`${'a'.repeat(300)}.jpg`);
  expect([long.length, long.endsWith('.jpg'), long.startsWith('aaa')]).toEqual([200, true, true]);
  expect(cleanFileName('b'.repeat(300))).toBe('b'.repeat(200));
  expect(Array.from(cleanFileName(`${'😀'.repeat(250)}.png`))).toHaveLength(200);
  expect(cleanFileName('Ticket №7 "north".jpg')).toBe('Ticket №7 "north".jpg');
});

test('a name made only of removed characters, and every direction character, leave the fallback or nothing behind', () => {
  expect(cleanFileName('\u0000\u0007\u202E\u200F\u2066')).toBe('file');
  expect(cleanFileName('\u061Ca\u200Eb\u200Fc\u202Ad\u202Ee\u2066f\u2069g')).toBe('abcdefg');
  expect(cleanFileName('...')).toBe('file');
  expect(cleanFileName('dir/\u0000')).toBe('file');
  expect(cleanFileName('a\u007Fb\u0085c')).toBe('abc');
});

test('a caller may name its own fallback, given in place of `file` when nothing is left or the value is not text', () => {
  expect(['', '...', '/', '\u0007', 7, null].map((raw) => cleanFileName(raw, 'Report'))).toEqual(['Report', 'Report', 'Report', 'Report', 'Report', 'Report']);
  expect(cleanFileName('  ..Loads  ', 'Report')).toBe('Loads');
});

test('a cut never splits a surrogate pair and never drops the last extension', () => {
  const noLoneHalf = (text: string) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);
  // the 200th code point is an emoji of two UTF-16 units: it is kept whole or not at all, and the count is in code points
  const atCut = cleanFileName(`${'a'.repeat(199)}😀${'b'.repeat(50)}`);
  expect(atCut).toBe(`${'a'.repeat(199)}😀`);
  expect(Array.from(atCut)).toHaveLength(200);
  expect(noLoneHalf(atCut)).toBe(true);
  // the extension is kept and the cut before it falls between two halves of nothing
  const withExt = cleanFileName(`${'a'.repeat(195)}${'😀'.repeat(10)}.jpg`);
  expect(withExt).toBe(`${'a'.repeat(195)}😀.jpg`);
  expect(Array.from(withExt)).toHaveLength(200);
  expect(noLoneHalf(withExt)).toBe(true);
  // a last extension longer than 10 is not kept
  expect(cleanFileName(`${'a'.repeat(300)}.${'z'.repeat(11)}`)).toBe('a'.repeat(200));
  // a name already within the limit is left alone
  expect(cleanFileName(`${'a'.repeat(196)}.jpg`)).toBe(`${'a'.repeat(196)}.jpg`);
});

test('a kept name ends with an extension of the kind the file was found to be', () => {
  // a name whose extension is one of the kind's is kept as it is, whatever its case
  expect(nameForKind('North 40.jpg', fileKind('jpeg'))).toBe('North 40.jpg');
  expect(nameForKind('North 40.JPEG', fileKind('jpeg'))).toBe('North 40.JPEG');
  expect(nameForKind('log.txt', fileKind('text'))).toBe('log.txt');
  // any other gets the kind's first extension after it, so the file never opens as something else once saved
  expect(nameForKind('ticket.html', fileKind('jpeg'))).toBe('ticket.html.jpg');
  expect(nameForKind('ticket', fileKind('pdf'))).toBe('ticket.pdf');
  expect(nameForKind('scan.png', fileKind('pdf'))).toBe('scan.png.pdf');
  expect(nameForKind('file', fileKind('heic'))).toBe('file.heic');
  expect(nameForKind('report.', fileKind('pdf'))).toBe('report..pdf');
  // within the name limit: the stem is cut, never the extension, and never in the middle of a surrogate pair
  const long = nameForKind(`${'a'.repeat(196)}.htm`, fileKind('jpeg'));
  expect(long).toBe(`${'a'.repeat(196)}.jpg`);
  expect(Array.from(nameForKind('😀'.repeat(200), fileKind('webp')))).toEqual([...Array.from('😀'.repeat(195)), '.', 'w', 'e', 'b', 'p']);
  expect(nameForKind(`${'a'.repeat(195)}  b`, fileKind('pdf'))).toBe(`${'a'.repeat(195)}.pdf`);
  expect(Array.from(nameForKind('x'.repeat(200), fileKind('gif')))).toHaveLength(200);
});

test('sizes read in plain units', () => {
  expect([0, 1, 1023, 1024, 1536, 812 * 1024, 1_048_575, 1_048_576, 2_516_582, 26_214_400, 5 * 1024 ** 3].map(formatBytes))
    .toEqual(['0 bytes', '1 byte', '1023 bytes', '1 KB', '2 KB', '812 KB', '1 MB', '1 MB', '2.4 MB', '25 MB', '5 GB']);
});

test('a size that rounds up to 1024 of its unit is written in the next', () => {
  expect([1_073_741_823, 1_073_741_824, 1_048_575 * 1024 - 1].map(formatBytes)).toEqual(['1 GB', '1 GB', '1 GB']);
  expect([1024 * 1023 + 511, 1024 * 1023 + 512].map(formatBytes)).toEqual(['1023 KB', '1 MB']);
});

test('counts of files read as a person would say them', () => {
  expect([0, 1, 3].map(filesCountText)).toEqual(['', '1 file', '3 files']);
  expect([1, 14].map(attachedFilesText)).toEqual(['1 attached file', '14 attached files']);
});

test('leading dots and white space go together, whatever order they come in', () => {
  expect([cleanFileName('. .x'), cleanFileName(' . . .hidden'), cleanFileName(' . .. . '), cleanFileName('.\u00A0.x')]).toEqual(['x', 'hidden', 'file', 'x']);
});

test('the name returned is well-formed text, the same one a database would keep', () => {
  expect(cleanFileName('x\ud800y.jpg')).toBe('x\uFFFDy.jpg');
  expect(cleanFileName('\udc00')).toBe('\uFFFD');
  const cut = cleanFileName(`${'a'.repeat(195)}${'\ud83d'}${'😀'.repeat(10)}.jpg`);
  expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(cut)).toBe(false);
  expect(Array.from(cut)).toHaveLength(200);
  expect(cut.endsWith('.jpg')).toBe(true);
});

test('the pattern of removed characters is written in escapes, never as the invisible characters themselves', async () => {
  const fs = 'node:fs';
  const { readFileSync } = await import(fs);
  const source: string = readFileSync(new URL('../src/files.ts', import.meta.url), 'utf8');
  expect(/[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u.test(source.replace(/\n/g, ''))).toBe(false);
});

test('a trial account holds 500 MB of files, and is told so in the words a person reads', () => {
  expect(TRIAL_FILE_QUOTA_BYTES).toBe(524_288_000);
  expect(STORAGE_FULL_TRIAL).toBe("This account's file storage is full. A trial account can hold up to 500 MB of files; add payment details to store more.");
});
