import { fileExtension, fileKind, type FileKind, type FileKindId } from '@shortline/shared/files';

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
 * whole file to `TextCheck`. A zip is a Word or Excel file only when its name says so.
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
 * Fed a file's bytes in order: whether everything so far is UTF-8 text, that is, well-formed UTF-8 (no overlong form,
 * surrogate or code point above U+10FFFF) with no NUL. A byte-order mark is an ordinary character and is kept.
 */
export class TextCheck {
  private readonly decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  private ok = true;
  private ended: boolean | null = null;

  /** False once the bytes cannot be UTF-8 text; it stays false. A character split across calls is accepted when a later call completes it. */
  add(chunk: Uint8Array): boolean {
    if (!this.ok || this.ended !== null) return false;
    if (chunk.includes(0)) return this.fail();
    try {
      this.decoder.decode(chunk, { stream: true });
    } catch {
      return this.fail();
    }
    return true;
  }

  /** False when the bytes so far are not text or stop in the middle of a character. */
  end(): boolean {
    if (this.ended !== null) return this.ended;
    let result = this.ok;
    if (result) {
      try {
        this.decoder.decode(new Uint8Array(0));
      } catch {
        result = false;
      }
    }
    this.ended = result;
    return result;
  }

  private fail(): false {
    this.ok = false;
    return false;
  }
}
