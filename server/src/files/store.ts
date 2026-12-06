// Where the bytes of attached files are kept. Callers hold a key made by fileKey or thumbKey and get a stream;
// no path ever leaves a driver, so a driver for an S3-compatible service can sit behind the same interface.
import { createHash, randomUUID } from 'node:crypto';
import { type FileHandle, mkdir, open, readdir, rename, rm, stat, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import { isFileKey } from '../tenant/names.js';

export interface StoredFile {
  size: number;
  /** 64 lower-case hex characters. */
  sha256: string;
}

/** Bytes being read back, and how many there are. */
export interface ReadFile {
  stream: Readable;
  size: number;
}

export class FileTooLarge extends Error {
  constructor() {
    super('file too large');
    this.name = 'FileTooLarge';
  }
}

export class FileMissing extends Error {
  constructor() {
    super('file missing');
    this.name = 'FileMissing';
  }
}

export interface FileStore {
  /** Stores the bytes under the key, replacing what was there. More than `maxBytes` is FileTooLarge. Whatever goes wrong, nothing new is left under the key. */
  put(key: string, bytes: Readable, maxBytes: number): Promise<StoredFile>;
  /**
   * The bytes stored under the key, and their size, from one look at what is there; FileMissing when nothing is (a
   * network driver has both from a single answer). The stream is of the bytes as they were when it was opened, whole,
   * even if the key is replaced or deleted while it is read. A read that fails after that is an 'error' event on the
   * stream, for the caller to handle; a caller that stops early destroys the stream.
   */
  get(key: string): Promise<ReadFile>;
  /**
   * Removes what is stored under the key; resolves when nothing was there. Settles within a bounded time (a driver's own
   * timeout, well under the database's statement timeout), rejecting rather than hanging, since the sweep holds its
   * batch's queue rows while it waits. A rejection means only "not known to be gone": the caller keeps the key queued, so
   * a delete that completes after it was given up on is harmless.
   */
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

const errCode = (err: unknown): unknown => (err as { code?: unknown } | null)?.code;
/** Nothing is stored there: the file is gone, or the account's folder was never made. */
const isAbsent = (err: unknown): boolean => errCode(err) === 'ENOENT' || errCode(err) === 'ENOTDIR';

// Accounts' files are for the server's own user only. A umask can only take bits away from these, never add them.
const PRIVATE_DIR = 0o700;
const PRIVATE_FILE = 0o600;

/**
 * Files in a directory: each under `<dir>/<key>`. A write goes to a new name in `<dir>/tmp` and is renamed into place
 * only once it is whole and flushed to disk, so a file under a key is never part-written. Folders and files the store
 * makes are private to the server's user; a root folder that already existed keeps the mode it has.
 */
export class DiskFileStore implements FileStore {
  private readonly tmp: string;

  private constructor(private readonly dir: string) {
    this.tmp = join(dir, 'tmp');
  }

  /** Makes the directory, proves it can be written, and clears what unfinished writes of an earlier run left. */
  static async open(dir: string): Promise<DiskFileStore> {
    const store = new DiskFileStore(resolve(dir));
    try {
      await mkdir(store.tmp, { recursive: true, mode: PRIVATE_DIR });
      for (const name of await readdir(store.tmp)) await rm(join(store.tmp, name), { recursive: true, force: true });
      const probe = join(store.tmp, `probe-${randomUUID()}`);
      const handle = await open(probe, 'wx', PRIVATE_FILE);
      try {
        await handle.writeFile('probe');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await unlink(probe);
    } catch (err) {
      throw new Error(`FILES_DIR ${dir} can't be used: ${err instanceof Error ? err.message : String(err)}`);
    }
    return store;
  }

  async put(key: string, bytes: Readable, maxBytes: number): Promise<StoredFile> {
    const target = this.pathOf(key);
    const temp = join(this.tmp, randomUUID());
    const hash = createHash('sha256');
    let size = 0;
    try {
      // Created private, so the file keeps that mode when it is renamed into place.
      const handle = await open(temp, 'wx', PRIVATE_FILE);
      try {
        // Leaving this loop early, by an error of the source, of the disk or of the cap, destroys the source: it is
        // not read any further.
        for await (const piece of bytes) {
          // Text would have to be encoded to be stored, and the bytes would no longer be the ones that were sent.
          if (!(piece instanceof Uint8Array)) throw new Error('a file must be read as bytes, not text');
          const chunk = Buffer.isBuffer(piece) ? piece : Buffer.from(piece.buffer, piece.byteOffset, piece.byteLength);
          size += chunk.length;
          if (size > maxBytes) throw new FileTooLarge();
          hash.update(chunk);
          await writeAll(handle, chunk);
        }
        await handle.sync();
      } finally {
        await handle.close();
      }
      await mkdir(dirname(target), { recursive: true, mode: PRIVATE_DIR });
      await rename(temp, target);
    } catch (err) {
      bytes.destroy();
      await rm(temp, { force: true });
      throw err;
    }
    await syncDir(dirname(target));
    return { size, sha256: hash.digest('hex') };
  }

  async get(key: string): Promise<ReadFile> {
    const path = this.pathOf(key);
    let handle: FileHandle;
    try {
      // The open handle keeps the bytes it found, whatever is renamed over the key afterwards.
      handle = await open(path, 'r');
    } catch (err) {
      if (isAbsent(err)) throw new FileMissing();
      throw err;
    }
    try {
      // The size is of the very file the handle holds. Anything but a plain file (a folder left in a key's place) is
      // nothing this store put there.
      const found = await handle.stat();
      if (!found.isFile()) throw new FileMissing();
      return { stream: handle.createReadStream(), size: found.size };
    } catch (err) {
      await handle.close();
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    const path = this.pathOf(key);
    try {
      await unlink(path);
    } catch (err) {
      if (!isAbsent(err)) throw err;
    }
  }

  async exists(key: string): Promise<boolean> {
    const path = this.pathOf(key);
    try {
      return (await stat(path)).isFile();
    } catch (err) {
      if (isAbsent(err)) return false;
      throw err;
    }
  }

  /** The only way from a key to a path. A key the server did not make never reaches the file system. */
  private pathOf(key: string): string {
    if (!isFileKey(key)) throw new Error('not a file key');
    return join(this.dir, key);
  }
}

async function writeAll(handle: FileHandle, chunk: Buffer): Promise<void> {
  for (let done = 0; done < chunk.length;) done += (await handle.write(chunk, done)).bytesWritten;
}

/**
 * Flushes a directory's entries, so a rename survives a power cut. The file is already whole and in place when this
 * runs, so a system that cannot flush a directory does not turn a finished write into a failed one.
 */
async function syncDir(dir: string): Promise<void> {
  try {
    const handle = await open(dir, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // The write is complete either way; only the extra guarantee against a power cut is missing.
  }
}
