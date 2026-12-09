// The one way an attachment's bytes come in: a file sent to an attachment field, read in by the upload receiver
// (receive.ts), checked against the account's quota first and recorded as a pending file of its field. A refused,
// failed or cut-off upload leaves no row and no blob, so sending it again is always safe. And the one way they go out: a
// file and its thumbnail, streamed to those who may see its record, with headers that keep whatever was uploaded from
// running in the app's pages.
import type { ReadGate } from '../records/readGate.js';
import type { ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import type { AttachmentValue } from '@shortline/shared';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import {
  FILE_EMPTY, FILE_KIND_REFUSED, FILE_LIMITS, FILE_TOO_LARGE, FILE_UNREADABLE, NO_FILE_SENT,
  type FileKind, LONE_SURROGATE, fileKind, fileKindOf,
} from '@shortline/shared/files';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { authorize, isSeeingAs, seeingAsRefusal, type Decision } from '../access/authorize.js';
import { resolveTableContext } from '../access/context.js';
import { requireOpen } from '../billing/gate.js';
import type { Config } from '../config.js';
import type { Pool } from '../db.js';
import { AppError } from '../errors.js';
import { notFound } from '../lib/common.js';
import { RecordStore, storeError } from '../records/store.js';
import { fileKey, thumbKey } from '../tenant/names.js';
import { fileQuotaOf, type FileQuota } from './quota.js';
import { accountFileBytes, addPendingFile, failureDetails, tableIdOfFile, type FilesLog } from './meta.js';
import { uploadReceiver, type ReceiveOptions, type UploadReceiver } from './receive.js';
import type { FileRow } from './records.js';
import { SNIFF_BYTES, sniffKind } from './sniff.js';
import { FileMissing, type FileStore, type ReadFile } from './store.js';

export { UPLOAD_DEADLINE_MS, UPLOAD_IDLE_MS } from './receive.js';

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
  /** The limit on one account's reads at once. */
  reads: ReadGate;
  /** UPLOAD_IDLE_MS unless given (tests give a short one). */
  uploadIdleMs?: number;
  /** UPLOAD_DEADLINE_MS unless given (tests give a short one). */
  uploadDeadlineMs?: number;
  /** What reads an upload's file in; made from the deps above when not given. */
  receiver?: UploadReceiver;
}

/** An attachment's file is any kind `sniffKind` names, answered in the attachment's own words. */
const ATTACHMENT: ReceiveOptions = {
  maxBytes: FILE_LIMITS.maxFileBytes,
  words: { noFile: NO_FILE_SENT, empty: FILE_EMPTY, tooLarge: FILE_TOO_LARGE, notText: FILE_KIND_REFUSED },
  kindOf: (head, name) => {
    const kind = sniffKind(head, name);
    if (!kind) throw new AppError('invalid', FILE_KIND_REFUSED);
    return kind;
  },
  thumb: true,
};

export function registerFileRoutes(app: FastifyInstance, deps: FileRouteDeps): void {
  const { pool, files, config } = deps;
  const log: FilesLog = app.log;
  const store = new RecordStore(pool, authorize, { log, reads: deps.reads });
  const receiver = deps.receiver ?? uploadReceiver({ pool, files, log, idleMs: deps.uploadIdleMs, deadlineMs: deps.uploadDeadlineMs });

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

  interface Place { accountId: string; userId: string; tableId: string; fieldId: string }

  /** Checks the quota, then reads, stores and records one upload, in that order. Nothing is stored before its claim is committed. */
  async function receive(req: FastifyRequest, place: Place): Promise<AttachmentValue> {
    const { accountId } = place;
    let used: number;
    let quota: FileQuota;
    try {
      used = await accountFileBytes(pool, accountId);
      quota = await fileQuotaOf(pool, accountId, config);
    } catch (err) {
      throw storeError(err, log, 'files');
    }
    if (used >= quota.bytes) throw new AppError('invalid', quota.words);
    const file = await receiver.receive(req, accountId, ATTACHMENT);
    try {
      const hasThumb = file.thumb !== null && await storeThumb(file.thumb, accountId, file.id);
      return await addPendingFile(pool, {
        id: file.id, accountId, tableId: place.tableId, fieldId: place.fieldId, uploadedBy: place.userId,
        name: file.name, contentType: file.contentType, size: file.size, sha256: file.sha256, hasThumb,
      }, quota.bytes, log, { claimed: true, full: quota.words });
    } catch (err) {
      await receiver.abandon(accountId, file.id, err);
      throw err;
    }
  }

  receiver.register(app, FILE_LIMITS.maxFileBytes, (scope) => {
    scope.post<{ Params: { tableId: string; fieldId: string } }>(
      '/api/tables/:tableId/fields/:fieldId/files', { preHandler: scope.requireUser }, async (req, reply) => {
        const { ctx, table } = await resolveTableContext(pool, req.me, req.params.tableId);
        requireOpen(ctx, 'add');
        // Seeing the app as a role, nothing is uploaded, whatever the role allows.
        if (isSeeingAs(ctx)) throw seeingAsRefusal();
        // A file is uploaded for a new record or for a change: either right lets the person upload to a field that
        // right lets them write. Without either they are refused before the file is read.
        const ways = [await authorize(ctx, 'add', table.id), await authorize(ctx, 'change', table.id)].filter((d) => d.allowed);
        if (ways.length === 0) throw new AppError('forbidden', ROLE_MESSAGES.cantChange);
        const field = table.fields.find((f) => f.id === req.params.fieldId);
        const writes = (d: Decision) => !!field && !d.hiddenFieldIds.has(field.id) && !d.readOnlyFieldIds.has(field.id);
        if (!field || field.type !== 'attachment' || !ways.some(writes)) throw notFound();
        const release = receiver.takeSlot(ctx.userId);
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
