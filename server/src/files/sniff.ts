import { fileExtension, fileKind, type FileKind, type FileKindId, type TextEncoding } from '@shortline/shared/files';

/** How many leading bytes `sniffKind` needs at most. */
export const SNIFF_BYTES = 16;

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx']);
const HEIF_BRANDS = new Set(['mif1', 'msf1', 'heim', 'heis', 'hevm', 'hevs']);

/** Whether the bytes at `at` are exactly these (a string's characters are single bytes). */
function has(head: Uint8Array, at: number, expected: readonly number[] | string): boolean {
  const want = typeof expected === 'string' ? Buffer.from(expected, 'latin1') : expected;
  if (head.length < at + want.length) return false;
  return want.every((b, i) => head[at + i] === b);
}

function ascii(head: Uint8Array, at: number, length: number): string {
  return Buffer.from(head.subarray(at, at + length)).toString('latin1');
}

/** The kind the bytes alone say; 'zip' for a container whose kind only the name can tell; null when they say nothing. */
function byBytes(head: Uint8Array): FileKindId | 'zip' | null {
  if (has(head, 0, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (has(head, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (has(head, 0, 'GIF87a') || has(head, 0, 'GIF89a')) return 'gif';
  if (has(head, 0, 'RIFF') && has(head, 8, 'WEBP')) return 'webp';
  if (has(head, 4, 'ftyp') && head.length >= 12) {
    const brand = ascii(head, 8, 4);
    if (HEIC_BRANDS.has(brand)) return 'heic';
    if (HEIF_BRANDS.has(brand)) return 'heif';
    return null;
  }
  if (has(head, 0, '%PDF-')) return 'pdf';
  if (has(head, 0, [0x50, 0x4b, 0x03, 0x04])) return 'zip';
  return null;
}

/**
 * The kind of a file from its first bytes and, for the kinds bytes alone cannot tell, its cleaned name's extension;
 * null when it is none of the kinds. The bytes decide: a name never turns a picture into text or text into a picture.
 * Any bytes that no signature claims are text for a `.txt` name and CSV for a `.csv` name; the caller then holds the
 * whole file to `TextCheck`, which also says what charset it is stored with. A zip is a Word or Excel file only when its name says so.
 */
export function sniffKind(head: Uint8Array, name: string): FileKind | null {
  const found = byBytes(head.subarray(0, SNIFF_BYTES));
  const ext = fileExtension(name);
  if (found === 'zip') {
    for (const id of ['docx', 'xlsx'] as const) if (fileKind(id).extensions.includes(ext)) return fileKind(id);
    return null;
  }
  if (found) return fileKind(found);
  for (const id of ['text', 'csv'] as const) if (fileKind(id).extensions.includes(ext)) return fileKind(id);
  return null;
}

/**
 * Fed a file's bytes in order, without holding them: whether they are text, and in what encoding. They are text when
 * they are well-formed UTF-8 (no overlong form, surrogate or code point above U+10FFFF) with no NUL, when they start
 * with a UTF-16 byte-order mark (`FF FE` or `FE FF`), or when they hold no NUL at all (text in an encoding the bytes do
 * not name, such as a Windows code page). A UTF-8 byte-order mark is an ordinary character and is kept.
 */
export class TextCheck {
  private readonly decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  /** The first two bytes, once seen. */
  private readonly start: number[] = [];
  private utf8 = true;
  private nul = false;
  private ok = true;
  private ended: boolean | null = null;

  /** False once the bytes cannot be text (a NUL, with no UTF-16 mark at the start); it stays false. */
  add(chunk: Uint8Array): boolean {
    if (!this.ok || this.ended !== null) return false;
    for (let i = 0; i < chunk.length && this.start.length < 2; i++) this.start.push(chunk[i]!);
    if (chunk.includes(0)) {
      this.nul = true;
      if (!this.mayBeMarked()) return this.fail();
    }
    if (this.utf8) {
      try {
        this.decoder.decode(chunk, { stream: true });
      } catch {
        this.utf8 = false;
      }
    }
    return true;
  }

  /** Whether the bytes, now that all are in, are text. */
  end(): boolean {
    if (this.ended !== null) return this.ended;
    if (this.utf8) {
      try {
        this.decoder.decode(new Uint8Array(0));
      } catch {
        // It stops in the middle of a character.
        this.utf8 = false;
      }
    }
    this.ended = this.ok && (!this.nul || this.marked());
    return this.ended;
  }

  /** What the text was found to be; asked after `end` says it is text. */
  encoding(): TextEncoding {
    if (this.utf8 && !this.nul) return 'utf-8';
    return this.marked() ? 'utf-16' : 'other';
  }

  /** The file starts with a UTF-16 byte-order mark. */
  private marked(): boolean {
    const [a, b] = this.start;
    return (a === 0xff && b === 0xfe) || (a === 0xfe && b === 0xff);
  }

  /** The bytes seen so far may still start with a UTF-16 byte-order mark. */
  private mayBeMarked(): boolean {
    if (this.start.length >= 2) return this.marked();
    return this.start.length === 0 || this.start[0] === 0xff || this.start[0] === 0xfe;
  }

  private fail(): false {
    this.ok = false;
    return false;
  }
}
