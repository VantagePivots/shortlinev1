// For the file tests: sample bytes, a stream that never ends, what a harness's files directory holds, and stored files.
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { Readable } from 'node:stream';
import { fileKey, thumbKey } from '../src/tenant/names.js';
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

export interface StoredOptions {
  accountId: string; tableId: string; fieldId: string; uploadedBy: string | null;
  recordId?: string;
  name?: string; bytes?: Uint8Array; contentType?: string; thumb?: Uint8Array;
  ageHours?: number;
}

const streamOf = (bytes: Uint8Array) => Readable.from([Buffer.from(bytes)], { objectMode: false });

/**
 * Puts a file's bytes in the harness's store and its row in core.files, as an upload (and, with `recordId`, a save that
 * attached it) would leave them. Returns its id.
 */
export async function storedFile(h: Harness, o: StoredOptions): Promise<string> {
  const id = randomUUID();
  const bytes = o.bytes ?? jpeg();
  const stored = await h.files.put(fileKey(o.accountId, id), streamOf(bytes), bytes.length);
  if (o.thumb) await h.files.put(thumbKey(o.accountId, id), streamOf(o.thumb), o.thumb.length);
  await h.pool.query(
    `insert into core.files (id, account_id, table_id, field_id, record_id, name, content_type, size_bytes, sha256, has_thumb,
                             uploaded_by, created_at, attached_at)
     values ($1, $2, $3, $4, $5::bigint, $6, $7, $8, $9, $10, $11, now() - make_interval(hours => $12::int),
             case when $5::bigint is null then null else now() end)`,
    [id, o.accountId, o.tableId, o.fieldId, o.recordId ?? null, o.name ?? 'ticket.jpg', o.contentType ?? 'image/jpeg',
      stored.size, stored.sha256, o.thumb !== undefined, o.uploadedBy, o.ageHours ?? 0],
  );
  return id;
}

export const fileIds = async (h: Harness): Promise<string[]> =>
  (await h.pool.query<{ id: string }>('select id from core.files order by id')).rows.map((r) => r.id);
export const queuedIds = async (h: Harness): Promise<string[]> =>
  (await h.pool.query<{ file_id: string }>('select file_id from core.file_removals order by file_id')).rows.map((r) => r.file_id);
