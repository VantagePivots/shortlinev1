// A zip file read by its central directory, for a workbook: the directory is found by its end record, never by
// looking for local headers, and an entry's content is inflated a piece at a time as it is asked for, counted as it
// comes, and stopped at the caller's limit whatever the directory says its size is. Names in the zip are only ever
// compared with the names of the parts a workbook has; nothing is written to disk, so a name such as `../x` is
// harmless. Only what a workbook needs is read: entries stored or deflated, no ZIP64 records, no encryption, one disk.
import { Readable } from 'node:stream';
import { crc32, createInflateRaw } from 'node:zlib';
import { IMPORT_MESSAGES } from '@shortline/shared/import';
import { AppError } from '../errors.js';
import { type ReadPace, refuse, UNTIMED } from './cells.js';

const END = 0x06054b50;
const END_LENGTH = 22;
const ZIP64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const CENTRAL_LENGTH = 46;
const LOCAL = 0x04034b50;
const LOCAL_LENGTH = 30;
/** The end record is in the last bytes: its own 22 and a comment of at most 65,535. */
const END_SEARCH = END_LENGTH + 0xffff;
const MOST_ENTRIES = 10_000;
const STORED = 0;
const DEFLATED = 8;
/** Flag bits: 0 an encrypted entry, 6 strong encryption, 11 a name in UTF-8. */
const ENCRYPTED = 0x0001 | 0x0040;
const UTF8_NAME = 0x0800;
/** Compressed bytes are given to the inflater this many at a time, so what one piece can inflate to stays small. */
const PIECE = 4096;

interface Entry { name: string; flags: number; method: number; crc: number; packed: number; size: number; offset: number }

const unreadable = () => refuse(IMPORT_MESSAGES.unreadable);

function* pieces(data: Buffer): Generator<Buffer> {
  for (let at = 0; at < data.length; at += PIECE) yield data.subarray(at, at + PIECE);
}

/** A zip file held whole in memory, read by its directory. Only what a workbook needs: entries stored or deflated, no ZIP64 records, no encryption, one disk. */
export class ZipFile {
  private constructor(private readonly bytes: Buffer, private readonly entries: Map<string, Entry>, private readonly dataEnd: number) {}

  /** Reads the directory at the end of the bytes. Refuses (`IMPORT_MESSAGES.unreadable`) bytes with no directory, a directory that points outside them, ZIP64 markers and more than 10,000 entries. */
  static open(bytes: Buffer): ZipFile {
    // The end record: the last one whose comment runs exactly to the end of the bytes.
    let end = -1;
    for (let at = bytes.length - END_LENGTH; at >= Math.max(0, bytes.length - END_SEARCH); at -= 1) {
      if (bytes.readUInt32LE(at) === END && at + END_LENGTH + bytes.readUInt16LE(at + 20) === bytes.length) {
        end = at;
        break;
      }
    }
    if (end < 0) throw unreadable();
    const disk = bytes.readUInt16LE(end + 4);
    const dirDisk = bytes.readUInt16LE(end + 6);
    const here = bytes.readUInt16LE(end + 8);
    const count = bytes.readUInt16LE(end + 10);
    const dirSize = bytes.readUInt32LE(end + 12);
    const dirStart = bytes.readUInt32LE(end + 16);
    // Values a ZIP64 file puts here to say the real ones are elsewhere; and the ZIP64 locator just before.
    if (count === 0xffff || here === 0xffff || dirSize === 0xffffffff || dirStart === 0xffffffff) throw unreadable();
    if (end >= 20 && bytes.readUInt32LE(end - 20) === ZIP64_LOCATOR) throw unreadable();
    if (disk !== 0 || dirDisk !== 0 || here !== count || count > MOST_ENTRIES) throw unreadable();
    if (dirStart + dirSize > end) throw unreadable();

    const entries = new Map<string, Entry>();
    let at = dirStart;
    for (let i = 0; i < count; i += 1) {
      if (at + CENTRAL_LENGTH > dirStart + dirSize || bytes.readUInt32LE(at) !== CENTRAL) throw unreadable();
      const flags = bytes.readUInt16LE(at + 8);
      const nameLength = bytes.readUInt16LE(at + 28);
      const next = at + CENTRAL_LENGTH + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
      if (next > dirStart + dirSize) throw unreadable();
      const rawName = bytes.subarray(at + CENTRAL_LENGTH, at + CENTRAL_LENGTH + nameLength);
      const entry: Entry = {
        name: rawName.toString(flags & UTF8_NAME ? 'utf8' : 'latin1'),
        flags,
        method: bytes.readUInt16LE(at + 10),
        crc: bytes.readUInt32LE(at + 16),
        packed: bytes.readUInt32LE(at + 20),
        size: bytes.readUInt32LE(at + 24),
        offset: bytes.readUInt32LE(at + 42),
      };
      if (entry.packed === 0xffffffff || entry.size === 0xffffffff || entry.offset === 0xffffffff) throw unreadable();
      if (entry.offset + LOCAL_LENGTH > dirStart) throw unreadable();
      // Part names are matched ignoring case, as a package's names are; the same name twice is a damaged file.
      const key = entry.name.toLowerCase();
      if (entries.has(key)) throw unreadable();
      entries.set(key, entry);
      at = next;
    }
    return new ZipFile(bytes, entries, dirStart);
  }

  has(name: string): boolean {
    return this.entries.has(name.toLowerCase());
  }

  /** Where an entry's packed bytes are, by its local header (whose name and extra field may differ in length from the directory's). */
  private dataOf(name: string): { entry: Entry; data: Buffer } {
    const entry = this.entries.get(name.toLowerCase());
    if (entry === undefined) throw unreadable();
    if (entry.flags & ENCRYPTED) throw unreadable();
    if (entry.method !== STORED && entry.method !== DEFLATED) throw unreadable();
    const { bytes } = this;
    if (bytes.readUInt32LE(entry.offset) !== LOCAL) throw unreadable();
    const start = entry.offset + LOCAL_LENGTH + bytes.readUInt16LE(entry.offset + 26) + bytes.readUInt16LE(entry.offset + 28);
    if (start + entry.packed > this.dataEnd) throw unreadable();
    return { entry, data: bytes.subarray(start, start + entry.packed) };
  }

  /**
   * The entry's content, inflated a piece at a time as it is asked for. More than `maxBytes` of content throws `over()`,
   * whatever size the directory claims; an entry that is encrypted or packed some other way, bytes that do not inflate,
   * and content whose checksum is not the directory's are `IMPORT_MESSAGES.unreadable`. The waits for each piece (a
   * turn given to other requests, the inflater's work) are taken through `pace`, so a reading timed by its own work
   * does not count them.
   */
  async *read(name: string, maxBytes: number, over: () => Error, pace: ReadPace = UNTIMED): AsyncGenerator<Buffer> {
    const { entry, data } = this.dataOf(name);
    let size = 0;
    let crc = 0;
    let tooMuch: Error | null = null;
    /** Counts a piece of content; past the limit, stops before anything is compared with the directory. */
    const count = (piece: Buffer) => {
      size += piece.length;
      if (size > maxBytes) {
        tooMuch = over();
        throw tooMuch;
      }
      crc = crc32(piece, crc);
    };
    if (entry.method === STORED) {
      for (const piece of pieces(data)) {
        count(piece);
        yield piece;
        // A stored entry is all in memory already: give the event loop a turn between pieces, as inflating does.
        await pace.away(() => new Promise<void>((resolve) => setImmediate(resolve)));
      }
    } else {
      const feed = Readable.from(pieces(data));
      const inflate = createInflateRaw();
      feed.pipe(inflate);
      const inflated = (inflate as AsyncIterable<Buffer>)[Symbol.asyncIterator]();
      try {
        for (;;) {
          const next = await pace.away(() => inflated.next());
          if (next.done === true) break;
          count(next.value);
          yield next.value;
        }
      } catch (err) {
        if (err === tooMuch || err instanceof AppError) throw err;   // past the limit, or a refusal of the pace's own
        throw unreadable();   // bytes that do not inflate
      } finally {
        feed.destroy();
        inflate.destroy();
      }
    }
    if (size !== entry.size || crc !== entry.crc) throw unreadable();
  }

  /** The whole entry as UTF-8 text (a byte-order mark dropped); bytes that are not UTF-8 are `unreadable`. */
  async text(name: string, maxBytes: number, over: () => Error): Promise<string> {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let text = '';
    try {
      for await (const piece of this.read(name, maxBytes, over)) text += decoder.decode(piece, { stream: true });
      return text + decoder.decode();
    } catch (err) {
      if (err instanceof TypeError) throw unreadable();
      throw err;
    }
  }
}
