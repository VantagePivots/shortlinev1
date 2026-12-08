// For the file tests: sample bytes, a stream that never ends, what a harness's files directory holds, stored files, and
// uploads as a browser or a slow connection sends them.
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { Readable } from 'node:stream';
import pg from 'pg';
import { vi } from 'vitest';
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

export interface UploadFile { name: string; bytes: Uint8Array; type?: string }

/** Sends one file, and a thumbnail when given, to a field's upload route as a browser's form would. */
export function upload(h: Harness, cookie: string, tableId: string, fieldId: string, file: UploadFile, thumb?: Uint8Array) {
  const form = new FormData();
  form.append('file', new File([new Uint8Array(file.bytes)], file.name, { type: file.type ?? 'application/octet-stream' }));
  if (thumb) form.append('thumb', new File([new Uint8Array(thumb)], 'thumb.jpg', { type: 'image/jpeg' }));
  return h.app.inject({ method: 'POST', url: `/api/tables/${tableId}/fields/${fieldId}/files`, headers: { cookie }, payload: form });
}

const BOUNDARY = 'shortline-test-boundary';

/**
 * A multipart upload made as it is read: one file part of `total` bytes that starts with `head`, 64 KB at a time. With
 * `hold`, nothing after the first piece is given until it resolves. `pulled()` is how many of the file's bytes were taken;
 * `started` is let go once the first of them is.
 */
export function streamedUpload(o: { name: string; head: Uint8Array; total: number; hold?: Promise<void> }) {
  let pulled = 0;
  const started = gate();
  async function* pieces() {
    yield Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${o.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`);
    for (let left = o.total, first = true; left > 0; first = false) {
      const piece = Buffer.alloc(Math.min(65_536, left), 0x20);
      if (first) Buffer.from(o.head).copy(piece);
      left -= piece.length;
      pulled += piece.length;
      started.release();
      yield piece;
      if (first && o.hold) await o.hold;
    }
    yield Buffer.from(`\r\n--${BOUNDARY}--\r\n`);
  }
  return {
    payload: Readable.from(pieces(), { objectMode: false }),
    headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}`, 'transfer-encoding': 'chunked' } as Record<string, string>,
    pulled: () => pulled,
    started: started.held,
  };
}

/** A promise the test resolves when it chooses. */
export function gate() {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  return { held, release: () => release() };
}

/** How many statements on this database are waiting for a lock another transaction holds. */
export const lockWaits = async (h: Harness): Promise<number> => (await h.pool.query<{ n: number }>(
  `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).rows[0]!.n;

/** A statement's text, however `query` was called. */
const textOf = (arg: unknown): string => (typeof arg === 'string' ? arg : String((arg as { text?: unknown })?.text));

/** A gate on statements, and how to put back the method it replaced: call `restore` in a `finally`. */
export interface StatementGate { held: Promise<void>; restore(): void }

/**
 * Let go once the `at`th statement that `which` picks has been sent on any connection. With `first`, that statement
 * is held until `first` has run (on another connection), then sent. `restore` puts `pg.Client.prototype.query` back.
 */
export function whenSent(which: RegExp, at = 1, first?: () => Promise<unknown>): StatementGate {
  const sent = gate();
  const query = pg.Client.prototype.query;
  let seen = 0;
  const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const send = () => (query as (...a: unknown[]) => unknown).apply(this, args);
    if (!which.test(textOf(args[0])) || ++seen !== at) return send();
    if (!first) {
      const result = send();
      sent.release();
      return result;
    }
    return first().then(() => {
      sent.release();
      return send();
    });
  } as typeof query);
  return { held: sent.held, restore: () => spy.mockRestore() };
}

/** Let go once a statement that `which` picks, sent through the pool's own `query`, has been answered. `restore` puts the pool's `query` back. */
export function whenAnswered(pool: pg.Pool, which: RegExp): StatementGate {
  const answered = gate();
  const query = pool.query.bind(pool) as (...a: unknown[]) => unknown;
  const spy = vi.spyOn(pool, 'query').mockImplementation(((...args: unknown[]) => {
    const result = query(...args);
    if (which.test(textOf(args[0])) && result instanceof Promise) void result.then(answered.release, () => undefined);
    return result;
  }) as never);
  return { held: answered.held, restore: () => spy.mockRestore() };
}

/**
 * Once a statement has been sent that must wait for a lock another transaction holds: asks until it is seen waiting,
 * with no limit of its own (the statement cannot get its lock until the test lets the holder go).
 */
export async function someoneWaits(h: Harness): Promise<void> {
  while ((await lockWaits(h)) < 1);
}

/** A record save refused with these field messages. */
export const refused = (p: Promise<unknown>, fields: Record<string, string>) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields });

/**
 * What the files tables and the store always agree on: every file row has its bytes (and its thumbnail, when it says it
 * has one), and every blob in the store, unfinished writes included, belongs to a row or waits on the removal queue.
 */
export async function expectFilesAgree(h: Harness): Promise<void> {
  const { rows } = await h.pool.query<{ id: string; account_id: string; has_thumb: boolean }>('select id, account_id, has_thumb from core.files');
  const queued = new Set(await queuedIds(h));
  const blobs = await blobNames(h);
  const owned = new Set(rows.flatMap((r) => [fileKey(r.account_id, r.id), thumbKey(r.account_id, r.id)]));
  const missing = rows.flatMap((r) => [fileKey(r.account_id, r.id), ...(r.has_thumb ? [thumbKey(r.account_id, r.id)] : [])])
    .filter((key) => !blobs.includes(key));
  const stray = blobs.filter((key) => !owned.has(key) && !queued.has(key.split('/')[1]!.replace(/\.thumb$/, '')));
  expect({ missing, stray }).toEqual({ missing: [], stray: [] });
}
