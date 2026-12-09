/** The rules for files attached to records and forms, called by the server and the web app alike. */

export const FILE_LIMITS = {
  maxFileBytes: 26_214_400,      // 25 MB, one file
  maxFilesPerField: 20,          // one field of one record
  maxNameLength: 200,            // characters of a cleaned name
  thumbMaxEdge: 400, thumbMaxBytes: 102_400,                                // a thumbnail: 400 px, 100 KB
  shrinkMaxEdge: 2400, shrinkOverBytes: 2_097_152, shrinkQuality: 0.85,     // a photo before upload
  pendingHours: 24,              // how long an uploaded file waits to be attached
  uploadsPerPerson: 3,           // in flight at once, on the server
  uploadsPerPage: 2,             // in flight at once, in the browser
} as const;

export type FileMark = 'photo' | 'pdf' | 'text' | 'sheet' | 'document';
export type FileKindId = 'jpeg' | 'png' | 'webp' | 'gif' | 'heic' | 'heif' | 'pdf' | 'text' | 'csv' | 'docx' | 'xlsx';
export interface FileKind { id: FileKindId; contentType: string; extensions: readonly string[]; mark: FileMark; inline: boolean }

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * The kinds that can be attached, with the content type each is served as and whether a browser may show it in the page.
 * A text kind's is the one for UTF-8; one in another encoding is stored as `textContentType` says.
 */
export const FILE_KINDS: readonly FileKind[] = [
  { id: 'jpeg', contentType: 'image/jpeg', extensions: ['jpg', 'jpeg'], mark: 'photo', inline: true },
  { id: 'png', contentType: 'image/png', extensions: ['png'], mark: 'photo', inline: true },
  { id: 'webp', contentType: 'image/webp', extensions: ['webp'], mark: 'photo', inline: true },
  { id: 'gif', contentType: 'image/gif', extensions: ['gif'], mark: 'photo', inline: true },
  { id: 'heic', contentType: 'image/heic', extensions: ['heic'], mark: 'photo', inline: true },
  { id: 'heif', contentType: 'image/heif', extensions: ['heif'], mark: 'photo', inline: true },
  { id: 'pdf', contentType: 'application/pdf', extensions: ['pdf'], mark: 'pdf', inline: true },
  { id: 'text', contentType: 'text/plain; charset=utf-8', extensions: ['txt'], mark: 'text', inline: false },
  { id: 'csv', contentType: 'text/csv; charset=utf-8', extensions: ['csv'], mark: 'sheet', inline: false },
  { id: 'docx', contentType: DOCX, extensions: ['docx'], mark: 'document', inline: false },
  { id: 'xlsx', contentType: XLSX, extensions: ['xlsx'], mark: 'sheet', inline: false },
];

export const FILE_MARKS: Record<FileMark, string> = { photo: 'Photo', pdf: 'PDF', text: 'Text', sheet: 'Sheet', document: 'Document' };

export function fileKind(id: FileKindId): FileKind {
  const kind = FILE_KINDS.find((k) => k.id === id);
  if (!kind) throw new Error(`Unknown file kind ${id}`);
  return kind;
}

/** Text and CSV: the kinds told by their name and held to a check of their whole content rather than by a signature. */
export const isTextKind = (kind: FileKind): boolean => kind.id === 'text' || kind.id === 'csv';

/**
 * What a text or CSV file's bytes were found to be: well-formed UTF-8, UTF-16 with its byte-order mark, or text in some
 * other encoding (a Windows code page, say) that the bytes do not name.
 */
export type TextEncoding = 'utf-8' | 'utf-16' | 'other';
const TEXT_ENCODINGS: readonly TextEncoding[] = ['utf-8', 'utf-16', 'other'];

/** The content type a text or CSV file is stored and served as: the charset its bytes show, and none when they show none. */
export function textContentType(kind: FileKind, encoding: TextEncoding): string {
  const type = kind.contentType.split(';')[0]!;
  return encoding === 'other' ? type : `${type}; charset=${encoding}`;
}

/** The kind whose content type is exactly this one, as it is stored (a text kind under any of its charsets); null for any other. */
export function fileKindOf(contentType: string): FileKind | null {
  return FILE_KINDS.find((k) => k.contentType === contentType
    || (isTextKind(k) && TEXT_ENCODINGS.some((e) => textContentType(k, e) === contentType))) ?? null;
}

/** The file picker's `accept`: each kind's type (without parameters) and its extensions. */
export const FILE_ACCEPT: string = FILE_KINDS
  .flatMap((k) => [k.contentType.split(';')[0], ...k.extensions.map((e) => `.${e}`)]).join(',');

/** What follows the last dot, in lower case; empty when there is no dot or the name starts or ends with it. */
export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot <= 0 || dot === name.length - 1 ? '' : name.slice(dot + 1).toLowerCase();
}

/** Whether the name's extension is one a kind has: the browser's check before it sends a file. */
export function mayBeAttached(name: string): boolean {
  const ext = fileExtension(name);
  return ext !== '' && FILE_KINDS.some((k) => k.extensions.includes(ext));
}

const FALLBACK_NAME = 'file';
const REMOVED = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;
/** Half of a surrogate pair with no other half, which no encoding can carry; for `replace`, with U+FFFD. */
export const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const LEADING = /^[\s.]+/;
const LAST_EXTENSION = /\.[A-Za-z0-9]{1,10}$/;

/**
 * A file name as it is kept and shown: the part after the last `/` or `\`, without control or direction characters,
 * made well-formed (a lone surrogate becomes U+FFFD), leading dots and white space dropped, trailing white space trimmed, cut to 200 characters (counted as code points) with a last extension of 1 to
 * 10 letters or digits kept. `fallback` (`file` when not given) when nothing is left or the value is not text.
 */
export function cleanFileName(raw: unknown, fallback: string = FALLBACK_NAME): string {
  if (typeof raw !== 'string') return fallback;
  const base = raw.slice(Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\')) + 1);
  const name = base.replace(LONE_SURROGATE, '\uFFFD').replace(REMOVED, '').replace(LEADING, '').trim();
  const points = Array.from(name);
  if (points.length > FILE_LIMITS.maxNameLength) {
    const ext = LAST_EXTENSION.exec(name)?.[0] ?? '';
    const room = FILE_LIMITS.maxNameLength - Array.from(ext).length;
    return `${points.slice(0, room).join('').trimEnd()}${ext}`;
  }
  return name === '' ? fallback : name;
}

/**
 * A cleaned name as it is kept for a file of this kind: as it is when its extension is one of the kind's, otherwise with
 * the kind's first extension added, so the file never opens as something else once saved (`x.html` holding a JPEG is
 * kept as `x.html.jpg`). Within 200 characters: the part before the added extension is cut, never the extension.
 */
export function nameForKind(name: string, kind: FileKind): string {
  if (kind.extensions.includes(fileExtension(name))) return name;
  const ext = `.${kind.extensions[0]}`;
  const stem = Array.from(name).slice(0, FILE_LIMITS.maxNameLength - ext.length).join('').trimEnd();
  return `${stem}${ext}`;
}

/**
 * A size in plain units, 1024-based: bytes, then whole KB, then MB or GB with at most one decimal. A value that rounds
 * to 1024 of its unit is written in the next.
 */
export function formatBytes(bytes: number): string {
  const n = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (n < 1024) return `${n} ${n === 1 ? 'byte' : 'bytes'}`;
  const kb = Math.round(n / 1024);
  if (kb < 1024) return `${kb} KB`;
  const tenths = (value: number) => Math.round(value * 10) / 10;
  const mb = tenths(n / 1024 ** 2);
  if (mb < 1024) return `${mb} MB`;
  return `${tenths(n / 1024 ** 3)} GB`;
}

export const filesCountText = (n: number): string => (n <= 0 ? '' : `${n} ${n === 1 ? 'file' : 'files'}`);
export const attachedFilesText = (n: number): string => `${n} attached ${n === 1 ? 'file' : 'files'}`;

export const FILE_TOO_LARGE = 'That file is larger than 25 MB';
export const FILE_KIND_REFUSED = "That kind of file can't be attached";
export const FILE_EMPTY = 'That file is empty';
export const NO_FILE_SENT = 'Choose a file to attach';
export const STORAGE_FULL = "This account's file storage is full";

/** The most an account that has never paid may hold in files: 500 MB. */
export const TRIAL_FILE_QUOTA_BYTES = 500 * 1024 * 1024;
/** What a person is told when a trial account's files are at that limit. */
export const STORAGE_FULL_TRIAL = `${STORAGE_FULL}. A trial account can hold up to ${TRIAL_FILE_QUOTA_BYTES / (1024 * 1024)} MB of files; add payment details to store more.`;
export const UPLOADS_BUSY = 'Too many uploads at once. Try again in a moment.';
export const STORE_UNAVAILABLE = "Files can't be stored right now. Try again later.";
export const FILE_UNAVAILABLE = 'That file is no longer available. Add it again.';
export const FILE_UNREADABLE = "That file can't be opened right now. Try again later.";
export const TOO_MANY_FILES = 'A field can hold up to 20 files';
export const FILES_NOT_A_LIST = 'Give the files as a list';

/** What an attachment field cannot do, as the field's message says it. */
export const ATTACHMENT_CANT = {
  nameRecords: "An attachment field can't name records",
  beLookedUp: "An attachment field can't be shown by a lookup",
  beRolledUp: "An attachment field can't be totalled by a rollup",
  beHiddenOnForm: "An attachment field can't be hidden, kept or given a default",
} as const;

export const attachmentInFormula = (name: string): string => `"${name}" holds files, so a formula can't use it`;
