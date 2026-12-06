// For the file tests: sample bytes, a stream that never ends, and what a harness's files directory holds.
import { readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { Readable } from 'node:stream';
import type { Harness } from './harness.js';

/** `size` bytes that start with `head`; the rest are spaces unless `fill` says otherwise. */
export function bytesOf(head: readonly number[] | string, size: number, fill = 0x20): Uint8Array {
  const out = new Uint8Array(size).fill(fill);
  out.set(typeof head === 'string' ? Buffer.from(head, 'latin1') : head);
  return out;
}
export const jpeg = (size = 2048): Uint8Array => bytesOf([0xff, 0xd8, 0xff, 0xe0], size);
export const pdf = (size = 2048): Uint8Array => bytesOf('%PDF-1.7\n', size);

/** A stream that gives `piece` bytes every time it is read and never ends by itself. `pulled()` is how much was taken from it. */
export function endless(piece = 65_536): { stream: Readable; pulled(): number } {
  let pulled = 0;
  const stream = new Readable({
    read() {
      pulled += piece;
      this.push(Buffer.alloc(piece, 0x41));
    },
  });
  return { stream, pulled: () => pulled };
}

/** Every file under a directory, as paths from it, sorted. */
export async function filesIn(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name))).sort();
}

/** Every file in the harness's files directory, unfinished writes included. */
export const blobNames = (h: Harness): Promise<string[]> => filesIn(h.filesDir);
