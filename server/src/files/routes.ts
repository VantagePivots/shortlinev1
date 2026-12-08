// The one way bytes come in: a file sent to an attachment field, streamed to the store as it arrives, capped, and kept
// as what its bytes show it to be. A refused, failed or cut-off upload leaves no row and no blob, so sending it again
// is always safe. And the one way they go out: a file and its thumbnail, streamed to those who may see its record, with
// headers that keep whatever was uploaded from running in the app's pages.
import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import multipart, { type Multipart } from '@fastify/multipart';
import type { AttachmentValue } from '@shortline/shared';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import {
  FILE_EMPTY, FILE_KIND_REFUSED, FILE_LIMITS, FILE_TOO_LARGE, FILE_UNREADABLE, NO_FILE_SENT, STORAGE_FULL, STORE_UNAVAILABLE, UPLOADS_BUSY,
  type FileKind, LONE_SURROGATE, cleanFileName, fileKind, fileKindOf, isTextKind, nameForKind, textContentType,
} from '@shortline/shared/files';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { authorize, isSeeingAs, seeingAsRefusal, type Decision } from '../access/authorize.js';
import { resolveTableContext } from '../access/context.js';
import type { Config } from '../config.js';
import type { Pool } from '../db.js';
import { AppError, TooLargeError } from '../errors.js';
import { notFound } from '../lib/common.js';
import { RecordStore, storeError } from '../records/store.js';
import { fileKey, thumbKey } from '../tenant/names.js';
import {
  abandonUpload, accountFileBytes, addPendingFile, claimUpload, ClaimGone, failureDetails, queueRemoval, removeBlobs, reportBlobNotRemoved,
  tableIdOfFile, type FilesLog,
} from './meta.js';
import type { FileRow } from './records.js';
import { SNIFF_BYTES, TextCheck, sniffKind } from './sniff.js';
import { FileMissing, FileTooLarge, type FileStore, type ReadFile, type StoredFile } from './store.js';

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

const NOT_PLAIN = /[^A-Za-z0-9._\- ]/gu;
/** Left as they are by encodeURIComponent, but not attr-chars in RFC 5987. */
const NOT_ATTR_CHAR = /['()*]/g;

/**
 * How a stored file is handed to the browser: `inline` for the kinds it shows (pictures and PDF), `attachment` (a
 * download) for every other kind and for a type that is no kind. The name is any text a person chose: the quoted
 * fallback keeps only letters, digits, `.`, `_`, `-` and spaces (each other character becomes `_`), so no quote,
 * backslash or line break can reach it; `filename*` carries the whole name as RFC 5987 UTF-8 percent-encoding.
 */
export function contentDisposition(kind: FileKind | null, name: string): string {
  const fallback = name.replace(NOT_PLAIN, '_');
  const encoded = encodeURIComponent(name.replace(LONE_SURROGATE, '\uFFFD'))
    .replace(NOT_ATTR_CHAR, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind?.inline ? 'inline' : 'attachment'}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/**
 * The content security policy a stored file is served under: nothing it holds may load or run anything, and it is
 * sandboxed, so even a page opened from it has no origin of its own.
 *
 * | Kind                         | Policy                                                     |
 * | ---------------------------- | ---------------------------------------------------------- |
 * | PDF                          | `default-src 'none'`                                       |
 * | every other kind, and none   | `sandbox; default-src 'none'; style-src 'unsafe-inline'`   |
 *
 * A PDF is the one kind not sandboxed, because a browser's PDF viewer draws nothing in a sandboxed document. Inline
 * styles are allowed so that a picture opened in a tab of its own keeps the browser's own layout (centred, scaled to
 * the window); the browser's image page sets them, a stored file cannot (no kind served inline holds markup), and
 * `sandbox` still blocks every script.
 */
export function contentSecurityPolicy(kind: FileKind | null): string {
  return kind?.id === 'pdf' ? "default-src 'none'" : "sandbox; default-src 'none'; style-src 'unsafe-inline'";
}

/**
 * Whether an If-None-Match header names this tag: `*`, or the tag in its list, weak or strong (the comparison
 * If-None-Match is defined with is the weak one). Splitting the list on commas is safe only because the tags this
 * server makes are hex digits, which never hold a comma.
 */
function namesTag(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(',').some((entry) => {
    const tag = entry.trim();
    return tag === '*' || (tag.startsWith('W/') ? tag.slice(2) : tag) === etag;
  });
}

/**
 * Waits until the stream has bytes to give, has ended with none, or has failed (the caller's own `error` listener says
 * which), or until the reader has gone. Whether the reader is still there. Leaves no listener behind.
 */
function firstRead(stream: Readable, response: ServerResponse): Promise<boolean> {
  if (response.destroyed) return Promise.resolve(false);
  return new Promise((resolve) => {
    const settle = (here: boolean) => (): void => {
      stream.off('readable', onReadable);
      stream.off('error', onReadable);
      response.off('close', onGone);
      resolve(here);
    };
    const onReadable = settle(true);
    const onGone = settle(false);
    stream.on('readable', onReadable);
    stream.on('error', onReadable);
    response.on('close', onGone);
  });
}

export interface FileRouteDeps {
  pool: Pool;
  files: FileStore;
  config: Config;
  /** UPLOAD_IDLE_MS unless given (tests give a short one). */
  uploadIdleMs?: number;
  /** UPLOAD_DEADLINE_MS unless given (tests give a short one). */
  uploadDeadlineMs?: number;
}

/** The request body stopped before it was whole: the connection dropped, the sender gave up, or it took too long. */
class CutOff extends Error {
  readonly statusCode = 400;
  constructor(readonly reason: unknown) {
    super('upload cut off');
    this.name = 'CutOff';
  }
}

/** A failure while reading the body, as the upload answers it: the parser's own size limit is the file being too large. */
function bodyFailed(err: unknown): Error {
  if (err instanceof AppError || err instanceof CutOff) return err;
  if ((err as { statusCode?: unknown } | null)?.statusCode === 413) return new TooLargeError(FILE_TOO_LARGE);
  return new CutOff(err);
}

const refused = (): AppError => new AppError('invalid', FILE_KIND_REFUSED);

/** Stops reading a part that is not wanted, or not wanted any further. */
function drop(part: Multipart): void {
  if (part.type === 'file' && !part.file.readableEnded) part.file.destroy();
}

/**
 * The file's bytes for the store: the head already read, then the rest as it arrives, each chunk held to the text check
 * when the kind has one. A check that fails stops the write.
 */
function fileSource(head: readonly Buffer[], next: () => Promise<IteratorResult<Buffer>>, check: TextCheck | null): Readable {
  const pass = (chunk: Buffer): Buffer => {
    if (check && !check.add(chunk)) throw refused();
    return chunk;
  };
  async function* bytes() {
    for (const chunk of head) yield pass(chunk);
    for (let n = await next(); !n.done; n = await next()) yield pass(n.value);
    if (check && !check.end()) throw refused();
  }
  return Readable.from(bytes(), { objectMode: false });
}

export function registerFileRoutes(app: FastifyInstance, deps: FileRouteDeps): void {
  const { pool, files, config } = deps;
  const idleMs = deps.uploadIdleMs ?? UPLOAD_IDLE_MS;
  const deadlineMs = deps.uploadDeadlineMs ?? UPLOAD_DEADLINE_MS;
  const log: FilesLog = app.log;
  const store = new RecordStore(pool, authorize, { log });
  /** Uploads inside the route, by person. */
  const inFlight = new Map<string, number>();

  /** Counts one more upload of the person; the function returned counts it out. */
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

  /** What a failed write of the file answers. Only a failure of the store itself is logged, with the system's code and message. */
  function storeFailure(err: unknown, fileId: string): unknown {
    if (err instanceof FileTooLarge) return new TooLargeError(FILE_TOO_LARGE);
    if (err instanceof AppError || err instanceof CutOff) return err;
    log.error(failureDetails(fileId, err), 'file not stored');
    return new AppError('busy', STORE_UNAVAILABLE);
  }

  /** Waits for the sender; when nothing comes for `idleMs`, the request is ended, which fails what was waiting. */
  function waitForSender(req: FastifyRequest) {
    return async <T>(waiting: Promise<T>): Promise<T> => {
      const timer = setTimeout(() => req.raw.destroy(), idleMs);
      try {
        return await waiting;
      } catch (err) {
        throw bodyFailed(err);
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

  /** Keeps the thumbnail only when it is a JPEG; anything wrong with it, or with storing it, means no thumbnail and nothing more. */
  async function storeThumb(bytes: Buffer, accountId: string, fileId: string): Promise<boolean> {
    if (sniffKind(bytes.subarray(0, SNIFF_BYTES), 'thumb.jpg')?.id !== 'jpeg') return false;
    try {
      await files.put(thumbKey(accountId, fileId), Readable.from([bytes], { objectMode: false }), FILE_LIMITS.thumbMaxBytes);
      return true;
    } catch {
      return false;
    }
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

  interface Place { accountId: string; userId: string; tableId: string; fieldId: string }

  /** Reads, checks, stores and records one upload, in that order. Nothing is stored before its claim is committed. */
  async function receive(req: FastifyRequest, place: Place): Promise<AttachmentValue> {
    const { accountId } = place;
    let used: number;
    try {
      used = await accountFileBytes(pool, accountId);
    } catch (err) {
      throw storeError(err, log, 'files');
    }
    if (used >= config.accountFileQuotaBytes) throw new AppError('invalid', STORAGE_FULL);
    if (!req.isMultipart()) throw new AppError('invalid', NO_FILE_SENT);

    // Past the deadline the request is ended just as a silent one is, which fails whatever was waiting on it. It ends
    // once the body is in: what the server does with it after that is not the sender's time.
    const deadline = setTimeout(() => req.raw.destroy(), deadlineMs);
    try {
      return await receiveBody(req, place, () => clearTimeout(deadline));
    } finally {
      clearTimeout(deadline);
    }
  }

  /** As `receive`, once the body may be read; `received` is called as soon as nothing more of it is waited for. */
  async function receiveBody(req: FastifyRequest, place: Place, received: () => void): Promise<AttachmentValue> {
    const { accountId } = place;
    const wait = waitForSender(req);
    const parts = req.parts();
    const first = await wait(parts.next());
    if (first.done || first.value.type !== 'file' || first.value.fieldname !== 'file') {
      if (!first.done) drop(first.value);
      throw new AppError('invalid', NO_FILE_SENT);
    }
    const part = first.value;
    // Should the parser's own limit be reached, it would read and throw away the rest of the body: stop at once instead.
    part.file.once('limit', () => part.file.destroy(new TooLargeError(FILE_TOO_LARGE)));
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
      if (headSize === 0) throw new AppError('invalid', FILE_EMPTY);
      const cleaned = cleanFileName(part.filename);
      const kind = sniffKind(Buffer.concat(head).subarray(0, SNIFF_BYTES), cleaned);
      if (!kind) throw refused();

      const id = randomUUID();
      await claimUpload(pool, accountId, id, log);
      try {
        let stored: StoredFile;
        const check = isTextKind(kind) ? new TextCheck() : null;
        try {
          const source = fileSource(head, nextChunk, check);
          stored = await files.put(fileKey(accountId, id), source, FILE_LIMITS.maxFileBytes);
        } catch (err) {
          throw storeFailure(err, id);
        }
        // Cut short by the parser's own limit, should the store not have counted.
        if (part.file.truncated) throw new TooLargeError(FILE_TOO_LARGE);
        const thumb = await receiveThumb(wait, parts);
        received();
        const hasThumb = thumb !== null && await storeThumb(thumb, accountId, id);
        return await addPendingFile(pool, {
          id, accountId, tableId: place.tableId, fieldId: place.fieldId, uploadedBy: place.userId,
          name: nameForKind(cleaned, kind), contentType: check ? textContentType(kind, check.encoding()) : kind.contentType, size: stored.size, sha256: stored.sha256, hasThumb,
        }, config.accountFileQuotaBytes, log, { claimed: true });
      } catch (err) {
        await abandonUpload(pool, files, accountId, id, log);
        // Refused because the claim was gone, or too near its due time to record. No row was recorded, and there may be
        // no claim left to lead a sweep to what this upload stored, so it is removed here.
        if (err instanceof ClaimGone) await removeUnclaimed(accountId, id);
        throw err;
      }
    } finally {
      drop(part);
    }
  }

  app.register(async (scope) => {
    // Only this scope reads multipart bodies. The store's own count is what refuses a file, at one byte over the cap.
    // The parser's per-file limit is only a backstop, set a margin above that: the parser reads ahead of the store, and
    // once at its limit it reads (and throws away) the rest of the body, which a refused upload must not do. A field
    // part is never more than a short note, and nothing past the thumbnail is wanted.
    await scope.register(multipart, {
      limits: { fileSize: FILE_LIMITS.maxFileBytes + PARSER_MARGIN_BYTES, fieldSize: 1024, parts: 3 },
    });
    // A body of any other type is not read at all: the route answers that no file was sent.
    scope.addContentTypeParser('*', (_req, _payload, done) => done(null, undefined));
    // An answer given before the body was read to its end closes the connection, so the rest is not received.
    scope.addHook('onSend', async (req, reply, payload) => {
      if (!req.raw.readableEnded) reply.header('connection', 'close');
      return payload;
    });

    scope.post<{ Params: { tableId: string; fieldId: string } }>(
      '/api/tables/:tableId/fields/:fieldId/files', { preHandler: scope.requireUser }, async (req, reply) => {
        const { ctx, table } = await resolveTableContext(pool, req.me, req.params.tableId);
        // Seeing the app as a role, nothing is uploaded, whatever the role allows.
        if (isSeeingAs(ctx)) throw seeingAsRefusal();
        // A file is uploaded for a new record or for a change: either right lets the person upload to a field that
        // right lets them write. Without either they are refused before the file is read.
        const ways = [await authorize(ctx, 'add', table.id), await authorize(ctx, 'change', table.id)].filter((d) => d.allowed);
        if (ways.length === 0) throw new AppError('forbidden', ROLE_MESSAGES.cantChange);
        const field = table.fields.find((f) => f.id === req.params.fieldId);
        const writes = (d: Decision) => !!field && !d.hiddenFieldIds.has(field.id) && !d.readOnlyFieldIds.has(field.id);
        if (!field || field.type !== 'attachment' || !ways.some(writes)) throw notFound();
        const release = takeSlot(ctx.userId);
        try {
          const value = await receive(req, { accountId: ctx.accountId, userId: ctx.userId, tableId: table.id, fieldId: field.id });
          return reply.status(201).send(value);
        } finally {
          release();
        }
      });
  });

  /**
   * The file the request names, when the signed-in person may read it. Another account's id, an id that names nothing
   * and one that is not a uuid end at the first statement; every refusal is the same `not_found`, except a person with
   * no access to the file's app, who is answered as the table's own routes answer them.
   */
  async function readable(req: FastifyRequest<{ Params: { fileId: string } }>): Promise<{ accountId: string; file: FileRow }> {
    let tableId: string | null;
    try {
      tableId = await tableIdOfFile(pool, req.me.accountId, req.params.fileId);
    } catch (err) {
      throw storeError(err, log, 'files');
    }
    if (tableId === null) throw notFound();
    const { ctx, table } = await resolveTableContext(pool, req.me, tableId);
    return { accountId: ctx.accountId, file: await store.readableFile(ctx, table, req.params.fileId) };
  }

  /**
   * Answers with the file or its thumbnail, streamed from the store as the client takes it. A tag the client already
   * holds is answered 304 without opening anything; a HEAD request opens the bytes only to know they are there. The
   * headers are set only once the bytes are open, so every refusal looks the same.
   */
  async function serve(req: FastifyRequest<{ Params: { fileId: string } }>, reply: FastifyReply, thumb: boolean) {
    const { accountId, file } = await readable(req);
    if (thumb && !file.hasThumb) throw notFound();
    const kind = thumb ? fileKind('jpeg') : fileKindOf(file.contentType);
    const etag = thumb ? `"${file.sha256}-thumb"` : `"${file.sha256}"`;
    const headers: Record<string, string> = {
      'content-type': thumb ? 'image/jpeg' : file.contentType,
      etag,
      'content-disposition': thumb ? 'inline' : contentDisposition(kind, file.name),
      'content-security-policy': contentSecurityPolicy(kind),
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=3600',
      'cross-origin-resource-policy': 'same-origin',
    };
    if (namesTag(req.headers['if-none-match'], etag)) return reply.status(304).headers(headers).send();

    let read: ReadFile;
    try {
      read = await files.get(thumb ? thumbKey(accountId, file.id) : fileKey(accountId, file.id));
    } catch (err) {
      if (!(err instanceof FileMissing)) throw unreadable(file.id, err);
      // A row is recorded only after its bytes are stored, so only a damaged files directory gets here.
      log.error({ fileId: file.id, reason: 'no blob' }, 'file blob missing');
      throw notFound();
    }
    const body = read.stream;
    // The thumbnail's size is recorded nowhere; the file's tag and length must be true of the bytes sent.
    if (!thumb && read.size !== file.size) {
      body.destroy();
      log.error({ fileId: file.id, reason: 'size differs' }, 'file blob damaged');
      throw notFound();
    }
    headers['content-length'] = String(read.size);
    if (req.method === 'HEAD') {
      body.destroy();
      return reply.headers(headers).send();
    }
    // A read that fails before the answer begins can still be answered plainly, with none of the file's headers. The
    // stream's error listener is there from now until it closes, so no error of it ever goes unheard.
    let begun = false;
    let failure: unknown = null;
    const onError = (err: Error): void => {
      if (!begun) {
        failure ??= err;
        return;
      }
      // Once the answer has begun, a failed read can only end it.
      logUnread(file.id, err);
      reply.raw.destroy();
    };
    body.on('error', onError);
    body.once('close', () => body.off('error', onError));
    if (!(await firstRead(body, reply.raw))) {
      // The reader went while the store was silent: nothing is left to answer.
      body.destroy();
      return reply.hijack();
    }
    if (failure !== null) {
      body.destroy();
      throw unreadable(file.id, failure);
    }
    // The head is written in the same step that checked for a failure, so from here a failure ends the answer rather
    // than replacing it. A reader that goes away destroys the stream, which closes the file.
    begun = true;
    reply.hijack();
    reply.raw.writeHead(200, headers);
    reply.raw.once('close', () => body.destroy());
    body.pipe(reply.raw);
    return reply;
  }

  function logUnread(fileId: string, err: unknown): void {
    log.error(failureDetails(fileId, err), 'file not read');
  }

  /** What a file that cannot be read answers, before anything of it was sent: logged, and `busy`. */
  function unreadable(fileId: string, err: unknown): AppError {
    logUnread(fileId, err);
    return new AppError('busy', FILE_UNREADABLE);
  }

  // HEAD is routed here rather than left to Fastify, which would read the whole file only to throw it away.
  app.route<{ Params: { fileId: string } }>({
    method: ['GET', 'HEAD'], url: '/api/files/:fileId', preHandler: app.requireUser, handler: (req, reply) => serve(req, reply, false),
  });
  app.route<{ Params: { fileId: string } }>({
    method: ['GET', 'HEAD'], url: '/api/files/:fileId/thumb', preHandler: app.requireUser, handler: (req, reply) => serve(req, reply, true),
  });
}
