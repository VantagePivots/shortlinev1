// The one way a file's bytes come in, whatever they are sent for: read from a multipart body as they arrive, held to
// the sender's time limits, told apart by their first bytes, and streamed to the store under a claim committed before
// any byte is stored, capped as they are stored. A refused, failed or cut-off upload leaves no bytes and no claim, so
// sending it again is always safe. What the file is then recorded as, and who may send it, is the caller's.
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import multipart, { type Multipart } from '@fastify/multipart';
import { FILE_LIMITS, STORE_UNAVAILABLE, UPLOADS_BUSY, type FileKind, cleanFileName, isTextKind, nameForKind, textContentType } from '@shortline/shared/files';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from '../db.js';
import { AppError, TooLargeError } from '../errors.js';
import { fileKey } from '../tenant/names.js';
import { abandonUpload, ClaimGone, claimUpload, failureDetails, queueRemoval, removeBlobs, reportBlobNotRemoved, type FilesLog } from './meta.js';
import { SNIFF_BYTES, TextCheck } from './sniff.js';
import { FileTooLarge, type FileStore, type StoredFile } from './store.js';

/**
 * How long an upload may wait for the next bytes of its request before the request is ended. Only time spent waiting
 * on the sender counts, so a slow store or database never ends an upload, and a slow connection that keeps sending
 * never does either.
 */
export const UPLOAD_IDLE_MS = 60_000;

/**
 * How long an upload may take in all, from when its body starts to be read. The idle limit alone does not bound it: a
 * sender giving a byte inside every idle window would hold its temporary file, its claim and one of the person's
 * uploads without end. 25 MB in 30 minutes is about 14 KB/s, slower than any connection that can send a photo at all,
 * and 30 minutes is far below FILE_LIMITS.pendingHours, so an upload never outlives its claim.
 */
export const UPLOAD_DEADLINE_MS = 30 * 60_000;

/** How far past the cap the parser's own per-file limit is; far more than it ever reads ahead of the store. */
const PARSER_MARGIN_BYTES = 1024 * 1024;

/** A file read into the store: its new id, what it was taken as, and the thumbnail sent after it, when one was read. */
export interface Received { id: string; name: string; kind: FileKind; contentType: string; size: number; sha256: string; thumb: Buffer | null }

export interface ReceiveOptions {
  maxBytes: number;
  /** What is answered for no file part, a file of no bytes, a file over `maxBytes` (413), and text that turns out not to be text. */
  words: { noFile: string; empty: string; tooLarge: string; notText: string };
  /** The kind the file is taken as, from its first bytes and its cleaned name. What it throws is the refusal. */
  kindOf(head: Uint8Array, name: string): FileKind;
  /** Whether a thumbnail part after the file is read. */
  thumb: boolean;
}

export interface UploadReceiver {
  /** Counts one more upload of the person in, of whichever kind; the function returned counts it out. A fourth at once is `busy`, `UPLOADS_BUSY`. */
  takeSlot(userId: string): () => void;
  /** Registers `routes` in a scope of `app` that reads multipart bodies of one file up to `maxFileBytes` and nothing else, and closes the connection after an answer given before the body's end. */
  register(app: FastifyInstance, maxFileBytes: number, routes: (scope: FastifyInstance) => void): void;
  /**
   * Reads the request's file into the store under a new id: the idle and total time limits, the first bytes and the
   * kind, the claim committed before any byte is stored, the bytes capped at `maxBytes`, a text kind held to the text
   * check. Whatever is refused or fails leaves no bytes and no claim. On success the claim is still there: the caller
   * records the file and drops the claim (an attachment), or keeps the claim as the file's end (an import), and calls
   * `abandon` when it can do neither.
   */
  receive(req: FastifyRequest, accountId: string, opts: ReceiveOptions): Promise<Received>;
  /** Removes a received file that was not recorded: its bytes, then its claim (`abandonUpload`); when `err` is `ClaimGone`, whatever is stored under an id no claim leads to. */
  abandon(accountId: string, fileId: string, err?: unknown): Promise<void>;
}

type Words = ReceiveOptions['words'];

/** The request body stopped before it was whole: the connection dropped, the sender gave up, or it took too long. */
class CutOff extends Error {
  readonly statusCode = 400;
  constructor(readonly reason: unknown) {
    super('upload cut off');
    this.name = 'CutOff';
  }
}

/** A failure while reading the body, as the upload answers it: the parser's own size limit is the file being too large. */
function bodyFailed(err: unknown, words: Words): Error {
  if (err instanceof AppError || err instanceof CutOff) return err;
  if ((err as { statusCode?: unknown } | null)?.statusCode === 413) return new TooLargeError(words.tooLarge);
  return new CutOff(err);
}

/** Stops reading a part that is not wanted, or not wanted any further. */
function drop(part: Multipart): void {
  if (part.type === 'file' && !part.file.readableEnded) part.file.destroy();
}

/**
 * The file's bytes for the store: the head already read, then the rest as it arrives, each chunk held to the text check
 * when the kind has one. A check that fails stops the write.
 */
function fileSource(head: readonly Buffer[], next: () => Promise<IteratorResult<Buffer>>, check: TextCheck | null, words: Words): Readable {
  const notText = (): AppError => new AppError('invalid', words.notText);
  const pass = (chunk: Buffer): Buffer => {
    if (check && !check.add(chunk)) throw notText();
    return chunk;
  };
  async function* bytes() {
    for (const chunk of head) yield pass(chunk);
    for (let n = await next(); !n.done; n = await next()) yield pass(n.value);
    if (check && !check.end()) throw notText();
  }
  return Readable.from(bytes(), { objectMode: false });
}

export function uploadReceiver(deps: { pool: Pool; files: FileStore; log: FilesLog; idleMs?: number; deadlineMs?: number }): UploadReceiver {
  const { pool, files, log } = deps;
  const idleMs = deps.idleMs ?? UPLOAD_IDLE_MS;
  const deadlineMs = deps.deadlineMs ?? UPLOAD_DEADLINE_MS;
  /** Uploads being received, by person, of every kind. */
  const inFlight = new Map<string, number>();

  function takeSlot(userId: string): () => void {
    const held = inFlight.get(userId) ?? 0;
    if (held >= FILE_LIMITS.uploadsPerPerson) throw new AppError('busy', UPLOADS_BUSY);
    inFlight.set(userId, held + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (inFlight.get(userId) ?? 1) - 1;
      if (left > 0) inFlight.set(userId, left);
      else inFlight.delete(userId);
    };
  }

  function register(app: FastifyInstance, maxFileBytes: number, routes: (scope: FastifyInstance) => void): void {
    app.register(async (scope) => {
      // Only this scope reads multipart bodies. The store's own count is what refuses a file, at one byte over the cap.
      // The parser's per-file limit is only a backstop, set a margin above that: the parser reads ahead of the store, and
      // once at its limit it reads (and throws away) the rest of the body, which a refused upload must not do. A field
      // part is never more than a short note, and nothing past the thumbnail is wanted.
      await scope.register(multipart, {
        limits: { fileSize: maxFileBytes + PARSER_MARGIN_BYTES, fieldSize: 1024, parts: 3 },
      });
      // A body of any other type is not read at all: the route answers that no file was sent.
      scope.addContentTypeParser('*', (_req, _payload, done) => done(null, undefined));
      // An answer given before the body was read to its end closes the connection, so the rest is not received.
      scope.addHook('onSend', async (req, reply, payload) => {
        if (!req.raw.readableEnded) reply.header('connection', 'close');
        return payload;
      });
      routes(scope);
    });
  }

  /** What a failed write of the file answers. Only a failure of the store itself is logged, with the system's code and message. */
  function storeFailure(err: unknown, fileId: string, words: Words): unknown {
    if (err instanceof FileTooLarge) return new TooLargeError(words.tooLarge);
    if (err instanceof AppError || err instanceof CutOff) return err;
    log.error(failureDetails(fileId, err), 'file not stored');
    return new AppError('busy', STORE_UNAVAILABLE);
  }

  /** Waits for the sender; when nothing comes for `idleMs`, the request is ended, which fails what was waiting. */
  function waitForSender(req: FastifyRequest, words: Words) {
    return async <T>(waiting: Promise<T>): Promise<T> => {
      const timer = setTimeout(() => req.raw.destroy(), idleMs);
      try {
        return await waiting;
      } catch (err) {
        throw bodyFailed(err, words);
      } finally {
        clearTimeout(timer);
      }
    };
  }

  /**
   * The thumbnail's bytes, when the part after the file is one within its limit; null when there is none or it is too
   * large, and then nothing more of the body is read. Only the body being cut off fails the upload.
   */
  async function receiveThumb(wait: ReturnType<typeof waitForSender>, parts: AsyncIterator<Multipart>): Promise<Buffer | null> {
    const next = await wait(parts.next());
    if (next.done) return null;
    const part = next.value;
    if (part.type !== 'file' || part.fieldname !== 'thumb') {
      drop(part);
      return null;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    const it = part.file[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
    try {
      for (let n = await wait(it.next()); !n.done; n = await wait(it.next())) {
        size += n.value.length;
        if (size > FILE_LIMITS.thumbMaxBytes) return null;
        chunks.push(n.value);
      }
    } finally {
      drop(part);
    }
    // The rest of the body is read only to its closing boundary: a body cut off there is still a cut-off upload.
    const after = await wait(parts.next());
    if (!after.done) drop(after.value);
    return Buffer.concat(chunks);
  }

  /** The body read to its closing boundary after the file, when no thumbnail is wanted: a part there is not read. */
  async function receiveEnd(wait: ReturnType<typeof waitForSender>, parts: AsyncIterator<Multipart>): Promise<null> {
    const after = await wait(parts.next());
    if (!after.done) drop(after.value);
    return null;
  }

  /**
   * Removes what a refused upload stored, when neither a row nor a claim leads a sweep to it. A blob that cannot be
   * removed is logged and put on the removal queue, due now, so the next sweep tries again.
   */
  async function removeUnclaimed(accountId: string, fileId: string): Promise<void> {
    const failed = await removeBlobs(files, accountId, fileId);
    if (failed === null) return;
    reportBlobNotRemoved(log, fileId, failed);
    await queueRemoval(pool, accountId, fileId, log);
  }

  async function abandon(accountId: string, fileId: string, err?: unknown): Promise<void> {
    await abandonUpload(pool, files, accountId, fileId, log);
    // Refused because the claim was gone, or too near its due time to record. No row was recorded, and there may be
    // no claim left to lead a sweep to what this upload stored, so it is removed here.
    if (err instanceof ClaimGone) await removeUnclaimed(accountId, fileId);
  }

  async function receive(req: FastifyRequest, accountId: string, opts: ReceiveOptions): Promise<Received> {
    if (!req.isMultipart()) throw new AppError('invalid', opts.words.noFile);
    // Past the deadline the request is ended just as a silent one is, which fails whatever was waiting on it. It ends
    // once the body is in: what the server does with it after that is not the sender's time.
    const deadline = setTimeout(() => req.raw.destroy(), deadlineMs);
    try {
      return await receiveBody(req, accountId, opts);
    } finally {
      clearTimeout(deadline);
    }
  }

  /** As `receive`, once the body may be read. Nothing is stored before its claim is committed. */
  async function receiveBody(req: FastifyRequest, accountId: string, opts: ReceiveOptions): Promise<Received> {
    const { words } = opts;
    const wait = waitForSender(req, words);
    const parts = req.parts();
    const first = await wait(parts.next());
    if (first.done || first.value.type !== 'file' || first.value.fieldname !== 'file') {
      if (!first.done) drop(first.value);
      throw new AppError('invalid', words.noFile);
    }
    const part = first.value;
    // Should the parser's own limit be reached, it would read and throw away the rest of the body: stop at once instead.
    part.file.once('limit', () => part.file.destroy(new TooLargeError(words.tooLarge)));
    try {
      const chunks = part.file[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
      const nextChunk = () => wait(chunks.next());
      // The kind is told from the first bytes, however the sender split them.
      const head: Buffer[] = [];
      let headSize = 0;
      while (headSize < SNIFF_BYTES) {
        const n = await nextChunk();
        if (n.done) break;
        head.push(n.value);
        headSize += n.value.length;
      }
      if (headSize === 0) throw new AppError('invalid', words.empty);
      const cleaned = cleanFileName(part.filename);
      const kind = opts.kindOf(Buffer.concat(head).subarray(0, SNIFF_BYTES), cleaned);

      const id = randomUUID();
      await claimUpload(pool, accountId, id, log);
      try {
        let stored: StoredFile;
        const check = isTextKind(kind) ? new TextCheck() : null;
        try {
          const source = fileSource(head, nextChunk, check, words);
          stored = await files.put(fileKey(accountId, id), source, opts.maxBytes);
        } catch (err) {
          throw storeFailure(err, id, words);
        }
        // Cut short by the parser's own limit, should the store not have counted.
        if (part.file.truncated) throw new TooLargeError(words.tooLarge);
        const thumb = opts.thumb ? await receiveThumb(wait, parts) : await receiveEnd(wait, parts);
        return {
          id, name: nameForKind(cleaned, kind), kind, contentType: check ? textContentType(kind, check.encoding()) : kind.contentType,
          size: stored.size, sha256: stored.sha256, thumb,
        };
      } catch (err) {
        await abandon(accountId, id, err);
        throw err;
      }
    } finally {
      drop(part);
    }
  }

  return { takeSlot, register, receive, abandon };
}
