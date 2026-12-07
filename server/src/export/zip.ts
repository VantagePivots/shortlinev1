// A zip file written as it goes, for a workbook: each entry deflated as its content comes, its checksum and sizes in a
// data descriptor after the data (so nothing is held back to be measured first), then the central directory. No ZIP64
// records: an entry or a file past 4 GB is refused, and a report's workbook is far smaller.
import type { Writable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import { crc32, createDeflateRaw } from 'node:zlib';

/** The most a size or an offset of a zip without ZIP64 records can be. */
const MOST = 0xffff_ffff;

/**
 * A stream written with back-pressure: a write that is not taken at once waits for `drain`, and a wait ends on the
 * stream's `error` or `close` too, rejecting with the stream's error, so a file that fails ends its writer rather than
 * leaving it waiting. The stream's `error` is listened for from the moment it is given, so no error of it goes unheard.
 */
export class Sink {
  private failure: Error | null = null;

  constructor(private readonly out: Writable) {
    out.on('error', (err: Error) => {
      this.failure ??= err;
    });
  }

  /** The stream's error, or one that says it closed, when it can no longer be written. */
  private refusal(): Error | null {
    if (this.failure) return this.failure;
    if (this.out.errored) return this.out.errored;
    if (this.out.destroyed || this.out.writableEnded) return new Error('The file was closed before it was written whole');
    return null;
  }

  async write(chunk: string | Buffer): Promise<void> {
    const refused = this.refusal();
    if (refused) throw refused;
    if (this.out.write(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk)) return;
    const out = this.out;
    await new Promise<void>((resolve, reject) => {
      const settle = (err: Error | null): void => {
        out.off('drain', onDrain);
        out.off('error', onError);
        out.off('close', onClose);
        if (err) reject(err);
        else resolve();
      };
      const onDrain = (): void => settle(null);
      const onError = (err: Error): void => settle(err);
      const onClose = (): void => settle(this.refusal() ?? new Error('The file was closed before it was written whole'));
      out.on('drain', onDrain);
      out.on('error', onError);
      out.on('close', onClose);
    });
  }

  /** Ends the stream and waits until it has finished, rejecting with its error when it failed. */
  async end(): Promise<void> {
    const refused = this.refusal();
    if (refused) throw refused;
    this.out.end();
    await finished(this.out, { readable: false });
    if (this.failure) throw this.failure;
  }
}

interface Entry { name: Buffer; offset: number; crc: number; packed: number; size: number }

const FLAGS = 0x0808;        // sizes follow the data; names are UTF-8
const DEFLATE = 8;
const VERSION = 20;
const DATE = 0x21;           // 1980-01-01; the time is 0

/** A zip written to `out`: `file` for each entry in turn, then `end`. */
export class ZipWriter {
  private readonly sink: Sink;
  private readonly entries: Entry[] = [];
  private offset = 0;

  constructor(out: Writable) {
    this.sink = new Sink(out);
  }

  private async put(bytes: Buffer): Promise<void> {
    this.offset += bytes.length;
    if (this.offset > MOST) throw new Error('A zip without ZIP64 records cannot be this large');
    await this.sink.write(bytes);
  }

  /** An entry named `name` whose content is each piece of `content` in turn, deflated as it comes. */
  async file(name: string, content: AsyncIterable<string | Buffer> | Iterable<string | Buffer>): Promise<void> {
    const entry: Entry = { name: Buffer.from(name, 'utf8'), offset: this.offset, crc: 0, packed: 0, size: 0 };
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(VERSION, 4);
    head.writeUInt16LE(FLAGS, 6);
    head.writeUInt16LE(DEFLATE, 8);
    head.writeUInt16LE(0, 10);
    head.writeUInt16LE(DATE, 12);
    // The checksum and both sizes are left zero here: the descriptor after the data gives them.
    head.writeUInt16LE(entry.name.length, 26);
    await this.put(Buffer.concat([head, entry.name]));

    async function* measured(): AsyncGenerator<Buffer> {
      for await (const piece of content) {
        const bytes = typeof piece === 'string' ? Buffer.from(piece, 'utf8') : piece;
        if (bytes.length === 0) continue;
        entry.crc = crc32(bytes, entry.crc);
        entry.size += bytes.length;
        if (entry.size > MOST) throw new Error('A zip without ZIP64 records cannot hold an entry this large');
        yield bytes;
      }
    }
    await pipeline(measured(), createDeflateRaw(), async (deflated: AsyncIterable<Buffer>) => {
      for await (const bytes of deflated) {
        entry.packed += bytes.length;
        await this.put(bytes);
      }
    });

    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(entry.crc, 4);
    descriptor.writeUInt32LE(entry.packed, 8);
    descriptor.writeUInt32LE(entry.size, 12);
    await this.put(descriptor);
    this.entries.push(entry);
  }

  /** The central directory, a record for each entry, and the end record; then `out` is ended and finished. */
  async end(): Promise<void> {
    const start = this.offset;
    for (const entry of this.entries) {
      const record = Buffer.alloc(46);
      record.writeUInt32LE(0x02014b50, 0);
      record.writeUInt16LE(VERSION, 4);
      record.writeUInt16LE(VERSION, 6);
      record.writeUInt16LE(FLAGS, 8);
      record.writeUInt16LE(DEFLATE, 10);
      record.writeUInt16LE(0, 12);
      record.writeUInt16LE(DATE, 14);
      record.writeUInt32LE(entry.crc, 16);
      record.writeUInt32LE(entry.packed, 20);
      record.writeUInt32LE(entry.size, 24);
      record.writeUInt16LE(entry.name.length, 28);
      // No extra field, comment, disk number or attributes.
      record.writeUInt32LE(entry.offset, 42);
      await this.put(Buffer.concat([record, entry.name]));
    }
    const close = Buffer.alloc(22);
    close.writeUInt32LE(0x06054b50, 0);
    close.writeUInt16LE(this.entries.length, 8);
    close.writeUInt16LE(this.entries.length, 10);
    close.writeUInt32LE(this.offset - start, 12);
    close.writeUInt32LE(start, 16);
    await this.put(close);
    await this.sink.end();
  }
}
